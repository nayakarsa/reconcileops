import { randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface S3StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

export interface StoredObjectMeta {
  bucket: string;
  key: string;
  contentType: string;
  sizeBytes: number;
  etag?: string;
}

export class StorageError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "StorageError";
  }
}

export interface ObjectStorageService {
  readonly bucket: string;
  isEnabled(): boolean;
  uploadObject(params: {
    environment: "PRODUCTION" | "SANDBOX";
    tenantId: string;
    category: string;
    fileName: string;
    buffer: Buffer;
    contentType: string;
    sha256Hash: string;
  }): Promise<StoredObjectMeta>;
  deleteObject?(key: string): Promise<void>;
  getPresignedDownloadUrl(key: string, expiresInSeconds?: number): Promise<string>;
  checkHealth(timeoutMs?: number): Promise<boolean>;
}

const KEY_NAMESPACE_PREFIX = "reconcileops/";
const FORBIDDEN_BUCKETS = new Set(["shiftrack"]);
const DEFAULT_UPLOAD_TIMEOUT_MS = 10_000;
const DEFAULT_HEALTH_TIMEOUT_MS = 3_000;

const LOCALHOST_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function validateS3Endpoint(
  endpoint: string,
  nodeEnv: string | undefined = process.env.NODE_ENV
): string {
  const trimmed = endpoint.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid S3_ENDPOINT URL: "${endpoint}"`);
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported S3_ENDPOINT protocol: ${parsed.protocol}`);
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalhost = LOCALHOST_HOSTNAMES.has(host);
  if (nodeEnv === "production" && parsed.protocol !== "https:" && !isLocalhost) {
    throw new Error(
      `S3_ENDPOINT must use https:// in production for non-localhost host (${parsed.hostname}).`
    );
  }

  return trimmed;
}

function sanitizePathSegment(input: string, fallback: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/\.{2,}/g, "-")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 80);
  return cleaned || fallback;
}

export function assertIsolatedReconcileOpsBucket(bucket: string): string {
  const normalized = bucket.trim().toLowerCase();
  if (!normalized) {
    throw new Error("S3_BUCKET must not be empty when S3_ENDPOINT is configured");
  }
  if (
    FORBIDDEN_BUCKETS.has(normalized) ||
    normalized.startsWith("shiftrack-") ||
    normalized.startsWith("shiftrack_")
  ) {
    throw new Error(
      `Refusing to use bucket "${bucket}": ReconcileOps storage must remain strictly isolated from Shiftrack buckets.`
    );
  }
  return bucket.trim();
}

export function buildIsolatedObjectKey(params: {
  environment: "PRODUCTION" | "SANDBOX";
  tenantId: string;
  category: string;
  fileName: string;
  sha256Hash: string;
  uniqueId?: string;
}): string {
  const envPart = params.environment === "SANDBOX" ? "sandbox" : "production";
  const tenantPart = sanitizePathSegment(params.tenantId, "default-tenant");
  const categoryPart = sanitizePathSegment(params.category, "document");
  const safeFile = sanitizePathSegment(params.fileName, "artifact.bin");
  const hashPrefix = sanitizePathSegment(params.sha256Hash.slice(0, 16), "00000000");
  const uid = sanitizePathSegment(params.uniqueId ?? randomUUID(), randomUUID());
  return `${KEY_NAMESPACE_PREFIX}${envPart}/${tenantPart}/${categoryPart}/${hashPrefix}-${uid}-${safeFile}`;
}

export class S3ObjectStorage implements ObjectStorageService {
  private readonly client: S3Client | null;
  public readonly bucket: string;

  constructor(
    config?: S3StorageConfig | null,
    nodeEnv: string | undefined = process.env.NODE_ENV
  ) {
    if (!config) {
      this.client = null;
      this.bucket = "";
      return;
    }
    const validatedEndpoint = validateS3Endpoint(config.endpoint, nodeEnv);
    this.bucket = assertIsolatedReconcileOpsBucket(config.bucket);
    this.client = new S3Client({
      endpoint: validatedEndpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  isEnabled(): boolean {
    return this.client !== null;
  }

  async uploadObject(params: {
    environment: "PRODUCTION" | "SANDBOX";
    tenantId: string;
    category: string;
    fileName: string;
    buffer: Buffer;
    contentType: string;
    sha256Hash: string;
  }): Promise<StoredObjectMeta> {
    if (!this.client) {
      throw new StorageError(
        503,
        "STORAGE_UNAVAILABLE",
        "Penyimpanan objek (S3) belum dikonfigurasi."
      );
    }
    const key = buildIsolatedObjectKey(params);
    try {
      const res = await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: params.buffer,
          ContentType: params.contentType,
          Metadata: {
            "reconcileops-env": params.environment.toLowerCase(),
            "reconcileops-tenant": params.tenantId,
            "reconcileops-sha256": params.sha256Hash,
          },
        }),
        { abortSignal: AbortSignal.timeout(DEFAULT_UPLOAD_TIMEOUT_MS) }
      );

      return {
        bucket: this.bucket,
        key,
        contentType: params.contentType,
        sizeBytes: params.buffer.length,
        etag: res.ETag?.replace(/"/g, ""),
      };
    } catch {
      throw new StorageError(
        503,
        "STORAGE_UNAVAILABLE",
        "Penyimpanan objek (S3) gagal atau timeout saat mengunggah file. Silakan coba lagi."
      );
    }
  }

  async deleteObject(key: string): Promise<void> {
    if (!this.client || !key.startsWith(KEY_NAMESPACE_PREFIX) || key.includes("..")) {
      return;
    }
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
        { abortSignal: AbortSignal.timeout(DEFAULT_HEALTH_TIMEOUT_MS) }
      );
    } catch {
      // Best-effort cleanup
    }
  }

  async getPresignedDownloadUrl(
    key: string,
    expiresInSeconds = 300
  ): Promise<string> {
    if (!this.client) {
      throw new StorageError(
        503,
        "STORAGE_UNAVAILABLE",
        "Penyimpanan objek (S3) belum dikonfigurasi."
      );
    }
    if (!key.startsWith(KEY_NAMESPACE_PREFIX) || key.includes("..")) {
      throw new Error(
        `Refusing to presign key outside ReconcileOps namespace: ${key}`
      );
    }
    const clampedExpiry = Math.max(60, Math.min(3600, Math.floor(expiresInSeconds)));
    try {
      return await getSignedUrl(
        this.client,
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
        { expiresIn: clampedExpiry }
      );
    } catch {
      throw new StorageError(
        503,
        "STORAGE_UNAVAILABLE",
        "Gagal membuat tautan unduhan S3. Silakan coba lagi."
      );
    }
  }

  async checkHealth(timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS): Promise<boolean> {
    if (!this.client) return true;
    try {
      await this.client.send(
        new HeadBucketCommand({ Bucket: this.bucket }),
        { abortSignal: AbortSignal.timeout(timeoutMs) }
      );
      return true;
    } catch {
      return false;
    }
  }
}

export function createObjectStorageFromEnv(
  env: NodeJS.ProcessEnv = process.env
): S3ObjectStorage {
  const endpoint = env.S3_ENDPOINT?.trim();
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim();

  if (!endpoint || !accessKeyId || !secretAccessKey) {
    return new S3ObjectStorage(null, env.NODE_ENV);
  }

  const validatedEndpoint = validateS3Endpoint(endpoint, env.NODE_ENV);
  const bucket = assertIsolatedReconcileOpsBucket(
    env.S3_BUCKET?.trim() || "reconcileops"
  );
  const region = env.S3_REGION?.trim() || "us-east-1";
  const forcePathStyle =
    (env.S3_FORCE_PATH_STYLE ?? "true").trim().toLowerCase() !== "false";

  return new S3ObjectStorage(
    {
      endpoint: validatedEndpoint,
      region,
      bucket,
      accessKeyId,
      secretAccessKey,
      forcePathStyle,
    },
    env.NODE_ENV
  );
}
