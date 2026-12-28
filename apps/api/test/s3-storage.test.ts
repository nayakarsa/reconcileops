import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildServer } from "../src/server.js";
import { createDefaultStore } from "../src/db/store.js";
import {
  S3ObjectStorage,
  StorageError,
  assertIsolatedReconcileOpsBucket,
  buildIsolatedObjectKey,
  validateS3Endpoint,
  type ObjectStorageService,
  type StoredObjectMeta,
} from "../src/storage/s3.js";
import type { PostgresPersistenceBridge } from "../src/db/persistence.js";

const MINIMAL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("S3 Object Storage Isolation & Artifact Endpoints", () => {
  it("[S3 #1] refuses Shiftrack buckets and enforces isolated reconcileops/ key prefix", async () => {
    assert.throws(
      () => assertIsolatedReconcileOpsBucket("shiftrack"),
      /strictly isolated from Shiftrack/i
    );
    assert.throws(
      () => assertIsolatedReconcileOpsBucket("shiftrack-prod"),
      /strictly isolated from Shiftrack/i
    );
    assert.equal(assertIsolatedReconcileOpsBucket("reconcileops"), "reconcileops");

    const key1 = buildIsolatedObjectKey({
      environment: "PRODUCTION",
      tenantId: "tenant-prod-01",
      category: "VENDOR_INVOICE",
      fileName: "../../Invoice..01.pdf",
      sha256Hash: "abcdef1234567890fedcba",
    });
    const key2 = buildIsolatedObjectKey({
      environment: "PRODUCTION",
      tenantId: "tenant-prod-01",
      category: "VENDOR_INVOICE",
      fileName: "../../Invoice..01.pdf",
      sha256Hash: "abcdef1234567890fedcba",
    });
    assert.ok(!key1.includes(".."), `Key must not contain '..': ${key1}`);
    assert.notEqual(key1, key2, "Each upload must receive a unique UUID-scoped S3 key");
    assert.match(
      key1,
      /^reconcileops\/production\/tenant-prod-01\/vendor_invoice\/abcdef1234567890-[a-f0-9-]+-invoice-01\.pdf$/
    );

    // Production S3_ENDPOINT must be https:// except localhost
    assert.throws(
      () => validateS3Endpoint("http://143.20.199.94:9005", "production"),
      /must use https:\/\//i
    );
    assert.equal(
      validateS3Endpoint("http://localhost:9005", "production"),
      "http://localhost:9005"
    );
    assert.equal(
      validateS3Endpoint("https://s3.reconcileops.id", "production"),
      "https://s3.reconcileops.id"
    );

    const storage = new S3ObjectStorage({
      endpoint: "http://127.0.0.1:9005",
      region: "us-east-1",
      bucket: "reconcileops",
      accessKeyId: "dummy-ak",
      secretAccessKey: "dummy-sk",
      forcePathStyle: true,
    });
    await assert.rejects(
      () => storage.getPresignedDownloadUrl("shiftrack/secret.pdf"),
      /outside ReconcileOps namespace/i
    );
  });

  it("[S3 #2] uploads proof file to isolated S3 storage and generates presigned download URL", async () => {
    const uploaded: Array<{ key: string; contentType: string; sizeBytes: number }> = [];
    const mockStorage: ObjectStorageService = {
      bucket: "reconcileops",
      isEnabled: () => true,
      async uploadObject(params): Promise<StoredObjectMeta> {
        const key = buildIsolatedObjectKey(params);
        uploaded.push({
          key,
          contentType: params.contentType,
          sizeBytes: params.buffer.length,
        });
        return {
          bucket: "reconcileops",
          key,
          contentType: params.contentType,
          sizeBytes: params.buffer.length,
          etag: "mock-etag-1",
        };
      },
      async getPresignedDownloadUrl(key: string) {
        return `http://127.0.0.1:9005/reconcileops/${key}?X-Amz-Signature=mock`;
      },
      async checkHealth() {
        return true;
      },
    };

    const store = createDefaultStore();
    const app = await buildServer({
      store,
      objectStorage: mockStorage,
      allowDemoAuth: true,
    });

    try {
      // 1. Upload valid PNG proof artifact
      const uploadRes = await app.inject({
        method: "POST",
        url: "/internal/v1/artifacts/proof",
        headers: { "x-demo-user": "analyst-1" },
        payload: {
          fileName: "bukti-pph23-004.png",
          fileBase64: MINIMAL_PNG_BASE64,
          note: "Bukti Potong PPh 23",
        },
      });
      assert.equal(uploadRes.statusCode, 201);
      const artifact = uploadRes.json().artifact;
      assert.equal(artifact.documentKind, "PROOF");
      assert.equal(artifact.storageBucket, "reconcileops");
      assert.match(
        artifact.storageKey,
        /^reconcileops\/production\/tenant-prod-01\/proof\/[a-f0-9]{16}-[a-f0-9-]+-bukti-pph23-004\.png$/
      );
      assert.equal(uploaded.length, 1);
      assert.equal(uploaded[0].contentType, "image/png");

      // 2. Get presigned download URL and verify audit log records who + which artifact
      const dlRes = await app.inject({
        method: "GET",
        url: `/internal/v1/artifacts/${artifact.id}/download-url`,
        headers: { "x-demo-user": "analyst-1" },
      });
      assert.equal(dlRes.statusCode, 200);
      assert.equal(dlRes.json().bucket, "reconcileops");
      assert.match(dlRes.json().url, /X-Amz-Signature=mock/);

      const auditRes = await app.inject({
        method: "GET",
        url: "/internal/v1/audit",
        headers: { "x-demo-user": "analyst-1" },
      });
      assert.equal(auditRes.statusCode, 200);
      const dlAudit = (auditRes.json().events as Array<{
        action: string;
        actorId: string;
        entityId: string;
      }>).find(
        (e) =>
          e.action === "ARTIFACT_DOWNLOAD_URL_CREATED" &&
          e.entityId === artifact.id
      );
      assert.ok(dlAudit, "Expected ARTIFACT_DOWNLOAD_URL_CREATED audit entry");
      assert.equal(dlAudit.actorId, "analyst-1");

      // 3. Spoofed non-image/non-PDF proof upload is rejected (422) and NOT uploaded to S3
      const badRes = await app.inject({
        method: "POST",
        url: "/internal/v1/artifacts/proof",
        headers: { "x-demo-user": "analyst-1" },
        payload: {
          fileName: "evil.exe",
          fileBase64: Buffer.from("MZ-fake-binary").toString("base64"),
        },
      });
      assert.equal(badRes.statusCode, 422);
      assert.equal(uploaded.length, 1);
    } finally {
      await app.close();
    }
  });

  it("[S3 #3] S3 upload failure returns 503 STORAGE_UNAVAILABLE BEFORE calling Gemini (0 Gemini calls, no artifact)", async () => {
    let geminiCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      geminiCalls += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const failingStorage: ObjectStorageService = {
      bucket: "reconcileops",
      isEnabled: () => true,
      async uploadObject() {
        throw new StorageError(
          503,
          "STORAGE_UNAVAILABLE",
          "Penyimpanan objek (S3) gagal atau timeout."
        );
      },
      async getPresignedDownloadUrl() {
        throw new StorageError(503, "STORAGE_UNAVAILABLE", "S3 unavailable");
      },
      async checkHealth() {
        return false;
      },
    };

    const store = createDefaultStore();
    const initialArtifacts = store.getWorkspace("PRODUCTION").artifacts.length;
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "dummy-local-test-token";

    const app = await buildServer({
      store,
      objectStorage: failingStorage,
      allowDemoAuth: true,
    });

    try {
      const res = await app.inject({
        method: "POST",
        url: "/internal/v1/ingestion/ai/extract",
        headers: { "x-demo-user": "analyst-1" },
        payload: {
          documentKind: "VENDOR_INVOICE",
          fileName: "scan.png",
          rawText: "",
          fileBase64: MINIMAL_PNG_BASE64,
          mimeType: "image/png",
        },
      });
      assert.equal(res.statusCode, 503);
      assert.equal(res.json().error, "STORAGE_UNAVAILABLE");
      assert.equal(geminiCalls, 0, "Gemini must NOT be called if S3 upload fails");
      assert.equal(
        store.getWorkspace("PRODUCTION").artifacts.length,
        initialArtifacts
      );
    } finally {
      globalThis.fetch = origFetch;
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
      await app.close();
    }
  });

  it("[S3 #4] /health/ready includes storage status even when database persistence is active", async () => {
    const mockPersistence = {
      async checkHealth() {
        return true;
      },
      async persistAllAtomically() {},
    } as unknown as PostgresPersistenceBridge;

    const mockStorage: ObjectStorageService = {
      bucket: "reconcileops",
      isEnabled: () => true,
      async uploadObject(): Promise<StoredObjectMeta> {
        throw new Error("not used");
      },
      async getPresignedDownloadUrl() {
        return "";
      },
      async checkHealth() {
        return true;
      },
    };

    const app = await buildServer({
      persistence: mockPersistence,
      objectStorage: mockStorage,
      allowDemoAuth: true,
    });
    try {
      const res = await app.inject({ method: "GET", url: "/health/ready" });
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().database, "ok");
      assert.equal(res.json().storage, "ok");
    } finally {
      await app.close();
    }
  });

  it("[S3 #5] duplicate file upload failing with Gemini 429 deletes ONLY the failed upload's object; original artifact download stays 200", async () => {
    const bucketObjects = new Map<string, Buffer>();
    const mockStorage: ObjectStorageService = {
      bucket: "reconcileops",
      isEnabled: () => true,
      async uploadObject(params): Promise<StoredObjectMeta> {
        const key = buildIsolatedObjectKey(params);
        bucketObjects.set(key, params.buffer);
        return {
          bucket: "reconcileops",
          key,
          contentType: params.contentType,
          sizeBytes: params.buffer.length,
          etag: "etag-unique",
        };
      },
      async deleteObject(key: string) {
        bucketObjects.delete(key);
      },
      async getPresignedDownloadUrl(key: string) {
        if (!bucketObjects.has(key)) {
          throw new StorageError(404, "NOT_FOUND", `Object missing in S3: ${key}`);
        }
        return `http://127.0.0.1:9005/reconcileops/${key}?X-Amz-Signature=ok`;
      },
      async checkHealth() {
        return true;
      },
    };

    let callIdx = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        fields: {
                          invoiceNumber: "INV-DUP-S3",
                          poRef: "PO-2026-001",
                          vendorName: "PT Vendor",
                          billedQty: 1,
                          unitPriceIdr: "100000",
                          discountIdr: null,
                          taxIdr: null,
                          taxPercent: null,
                          shippingIdr: null,
                          totalAmountIdr: "100000",
                          invoiceDate: "2026-12-27",
                          lineItems: null,
                        },
                        evidence: [{ field: "invoiceNumber", page: 1, quote: "INV-DUP-S3" }],
                        unknownFields: ["discountIdr", "taxIdr", "taxPercent", "shippingIdr", "lineItems"],
                        suspiciousInstructions: [],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("RESOURCE_EXHAUSTED", { status: 429 });
    }) as typeof fetch;

    const prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "dummy-local-test-token";

    const app = await buildServer({
      objectStorage: mockStorage,
      allowDemoAuth: true,
    });

    try {
      // 1. First upload succeeds (200)
      const res1 = await app.inject({
        method: "POST",
        url: "/internal/v1/ingestion/ai/extract",
        headers: { "x-demo-user": "analyst-1" },
        payload: {
          documentKind: "VENDOR_INVOICE",
          fileName: "same-invoice.png",
          rawText: "",
          fileBase64: MINIMAL_PNG_BASE64,
          mimeType: "image/png",
        },
      });
      assert.equal(res1.statusCode, 200);
      const artifact1 = res1.json().artifact;
      assert.ok(bucketObjects.has(artifact1.storageKey));

      // 2. Second upload of the EXACT same file hits Gemini 429 -> cleanup deletes ONLY upload #2's key
      const res2 = await app.inject({
        method: "POST",
        url: "/internal/v1/ingestion/ai/extract",
        headers: { "x-demo-user": "analyst-1" },
        payload: {
          documentKind: "VENDOR_INVOICE",
          fileName: "same-invoice.png",
          rawText: "",
          fileBase64: MINIMAL_PNG_BASE64,
          mimeType: "image/png",
        },
      });
      assert.equal(res2.statusCode, 429);
      assert.equal(bucketObjects.size, 1, "Failed upload object must be cleaned up while original remains");
      assert.ok(
        bucketObjects.has(artifact1.storageKey),
        "Original artifact's S3 object must NOT be deleted"
      );

      // 3. Downloading artifact #1 still returns 200
      const dl1 = await app.inject({
        method: "GET",
        url: `/internal/v1/artifacts/${artifact1.id}/download-url`,
        headers: { "x-demo-user": "analyst-1" },
      });
      assert.equal(dl1.statusCode, 200);
      assert.equal(dl1.json().key, artifact1.storageKey);
    } finally {
      globalThis.fetch = origFetch;
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
      await app.close();
    }
  });
});
