import { INGESTION_DATASETS } from "./db/store.js";

export function buildOpenApiV1Spec() {
  return {
    openapi: "3.1.0",
    info: {
      title: "ReconcileOps Public Open API",
      version: "1.0.0",
      description:
        "Authenticated customer-push canonical reconciliation API (AR, AP, PG, CR) with Idempotency-Key enforcement, cross-channel deduplication, and HMAC-SHA256 signed webhooks. Service credentials cannot approve financial proposals.",
    },
    servers: [
      { url: "http://localhost:4000", description: "Local Development Server" },
    ],
    components: {
      securitySchemes: {
        BearerServiceKey: {
          type: "http",
          scheme: "bearer",
          description: "Scoped high-entropy service API key (rk_test_* or rk_live_*)",
        },
      },
      schemas: {
        BatchIngestionRequest: {
          type: "object",
          required: ["schema_version", "source_namespace", "dataset", "records"],
          properties: {
            schema_version: { type: "string", example: "1.0" },
            source_namespace: { type: "string", example: "erp-main" },
            dataset: {
              type: "string",
              enum: [...INGESTION_DATASETS],
              description:
                "Canonical dataset identifier across AR, AP, PG, and CR domains.",
            },
            records: {
              type: "array",
              items: { type: "object" },
            },
          },
        },
        BatchAcceptedResponse: {
          type: "object",
          properties: {
            batch_id: { type: "string", example: "apibatch-8f21a90c" },
            status: {
              type: "string",
              enum: ["COMMITTED", "PARTIALLY_COMMITTED", "REJECTED"],
              example: "COMMITTED",
            },
            status_url: {
              type: "string",
              example: "/api/v1/ingestion/batches/apibatch-8f21a90c",
            },
            committed_count: { type: "integer", example: 1 },
            skipped_duplicates: { type: "integer", example: 0 },
            errors: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  index: { type: "integer" },
                  external_id: { type: "string" },
                  reason: { type: "string" },
                },
              },
              example: [],
            },
          },
        },
      },
    },
    security: [{ BearerServiceKey: [] }],
    paths: {
      "/api/v1/ingestion/batches": {
        post: {
          summary: "Submit canonical JSON ingestion batch (202 Accepted)",
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: true,
              schema: { type: "string" },
              description:
                "Unique operation key; replay returns existing batch, changed body returns 409",
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/BatchIngestionRequest" },
                examples: {
                  SALES_INVOICE: {
                    summary: "AR Sales Invoice",
                    value: {
                      schema_version: "1.0",
                      source_namespace: "erp-main",
                      dataset: "SALES_INVOICE",
                      records: [
                        {
                          external_id: "INV-2026-0101",
                          customer_key: "CUST-MAJU",
                          issue_date: "2026-03-01",
                          due_date: "2026-03-31",
                          currency: "IDR",
                          face_value: "15000000",
                        },
                      ],
                    },
                  },
                  DIRECT_BANK_CREDIT: {
                    summary: "AR Direct Bank Credit",
                    value: {
                      schema_version: "1.0",
                      source_namespace: "bca-corp",
                      dataset: "DIRECT_BANK_CREDIT",
                      records: [
                        {
                          external_id: "BCA-CR-20260305-01",
                          booking_date: "2026-03-05",
                          currency: "IDR",
                          amount: "15000000",
                          reference: "INV-2026-0101",
                          payer_name: "PT Maju Bersama",
                        },
                      ],
                    },
                  },
                  PURCHASE_ORDER: {
                    summary: "AP Purchase Order Line",
                    value: {
                      schema_version: "1.0",
                      source_namespace: "erp-main",
                      dataset: "PURCHASE_ORDER",
                      records: [
                        {
                          po_id: "PO-2026-001",
                          po_line_id: "po-line-001",
                          vendor_key: "VENDOR-KEMASAN",
                          item_key: "BOX-STD",
                          ordered_qty: 50,
                          unit: "dus",
                          unit_price: "200000",
                          currency: "IDR",
                          tax_basis: "EXCLUSIVE",
                        },
                      ],
                    },
                  },
                  GOODS_RECEIPT: {
                    summary: "AP Goods Receipt Line",
                    value: {
                      schema_version: "1.0",
                      source_namespace: "wms-main",
                      dataset: "GOODS_RECEIPT",
                      records: [
                        {
                          receipt_id: "GR-2026-001",
                          receipt_line_id: "gr-line-001",
                          po_line_id: "po-line-001",
                          accepted_qty: 50,
                          returned_qty: 5,
                          qty_basis: "GROSS",
                          unit: "dus",
                          approved: true,
                        },
                      ],
                    },
                  },
                  PURCHASE_INVOICE: {
                    summary: "AP Purchase Invoice Line",
                    value: {
                      schema_version: "1.0",
                      source_namespace: "erp-main",
                      dataset: "PURCHASE_INVOICE",
                      records: [
                        {
                          purchase_invoice_id: "PINV-2026-001",
                          purchase_invoice_line_id: "pinv-line-001",
                          vendor_key: "VENDOR-KEMASAN",
                          po_line_id: "po-line-001",
                          item_key: "BOX-STD",
                          billed_qty: 45,
                          unit: "dus",
                          billed_unit_price: "200000",
                          billed_amount: "9000000",
                          currency: "IDR",
                          tax_basis: "EXCLUSIVE",
                        },
                      ],
                    },
                  },
                  STORE_TRANSACTION: {
                    summary: "PG Store Transaction",
                    value: {
                      schema_version: "1.0",
                      source_namespace: "pos-main",
                      dataset: "STORE_TRANSACTION",
                      records: [
                        {
                          merchant_key: "MERCH-TOKO-01",
                          provider_key: "GW-DEMO",
                          order_id: "ORD-2026-001",
                          payment_id: "PAY-2026-001",
                          status: "CAPTURED",
                          gross_amount: "500000",
                          currency: "IDR",
                          capture_date: "2026-03-01",
                        },
                      ],
                    },
                  },
                  GATEWAY_SETTLEMENT_BATCH: {
                    summary: "PG Gateway Settlement Batch",
                    value: {
                      schema_version: "1.0",
                      source_namespace: "gw-demo",
                      dataset: "GATEWAY_SETTLEMENT_BATCH",
                      records: [
                        {
                          batch_ref: "SETTLE-2026-0301",
                          provider_key: "GW-DEMO",
                          merchant_key: "MERCH-TOKO-01",
                          payout_date: "2026-03-02",
                          gross_total: "500000",
                          fee_total: "7500",
                          net_payout: "492500",
                          currency: "IDR",
                          items: [
                            {
                              payment_id: "PAY-2026-001",
                              order_id: "ORD-2026-001",
                              gross_amount: "500000",
                              fee_amount: "7500",
                              net_amount: "492500",
                            },
                          ],
                        },
                      ],
                    },
                  },
                  PG_BANK_CREDIT: {
                    summary: "PG Bank Payout Credit",
                    value: {
                      schema_version: "1.0",
                      source_namespace: "bca-corp",
                      dataset: "PG_BANK_CREDIT",
                      records: [
                        {
                          external_id: "BCA-PG-20260302-01",
                          booking_date: "2026-03-02",
                          amount: "492500",
                          currency: "IDR",
                          reference: "PAYOUT-901",
                          payer_name: "PT Gateway Demo",
                        },
                      ],
                    },
                  },
                  CONTRACT_INVOICE_LINE: {
                    summary: "CR Contract Invoice Line",
                    value: {
                      schema_version: "1.0",
                      source_namespace: "erp-main",
                      dataset: "CONTRACT_INVOICE_LINE",
                      records: [
                        {
                          invoice_ref: "CR-INV-2026-001",
                          counterparty_key: "CUST-LOGISTIK",
                          item_key: "MONTHLY-SAAS",
                          service_date: "2026-03-15",
                          qty: 1,
                          billed_unit_price: "5000000",
                          billed_amount: "5000000",
                          currency: "IDR",
                          tax_basis: "EXCLUSIVE",
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
          responses: {
            "202": {
              description: "Batch accepted and processed",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/BatchAcceptedResponse" },
                  example: {
                    batch_id: "apibatch-8f21a90c",
                    status: "COMMITTED",
                    status_url: "/api/v1/ingestion/batches/apibatch-8f21a90c",
                    committed_count: 1,
                    skipped_duplicates: 0,
                    errors: [],
                  },
                },
              },
            },
            "401": { description: "Invalid or revoked API key" },
            "409": { description: "Idempotency-Key reused with different payload hash" },
            "422": { description: "Invalid schema or record validation failure" },
          },
        },
      },
      "/api/v1/ingestion/batches/{id}": {
        get: {
          summary: "Poll batch ingestion status and row errors",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Batch status summary" } },
        },
      },
      "/api/v1/results": {
        get: {
          summary: "Read scoped reconciliation results (explicit PROPOSED vs APPROVED)",
          responses: { "200": { description: "Scoped AR, AP, PG, CR summary as_of timestamp" } },
        },
      },
      "/api/v1/invoices/{id}/balance": {
        get: {
          summary: "Read approved cash, non-cash adjustment, and outstanding balance",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Authoritative invoice balance" } },
        },
      },
      "/api/v1/cases": {
        get: {
          summary: "List scoped exception cases (redacted; no raw artifacts)",
          responses: { "200": { description: "Exception list" } },
        },
      },
    },
  };
}
