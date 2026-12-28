import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const environmentEnum = pgEnum("environment", ["SANDBOX", "PRODUCTION"]);
export const invoiceTypeEnum = pgEnum("invoice_type", ["SALES", "PURCHASE"]);
export const taxBasisEnum = pgEnum("tax_basis", ["EXCLUSIVE", "INCLUSIVE", "EXEMPT"]);
export const invoiceBalanceStatusEnum = pgEnum("invoice_balance_status", [
  "OPEN",
  "PARTIAL",
  "SETTLED",
]);
export const bankCreditUsageClassEnum = pgEnum("bank_credit_usage_class", [
  "UNCLASSIFIED",
  "DIRECT",
  "GATEWAY",
]);
export const allocationEntryKindEnum = pgEnum("allocation_entry_kind", [
  "ALLOCATION",
  "REVERSAL",
]);
export const adjustmentCategoryEnum = pgEnum("adjustment_category", [
  "PPH23",
  "BANK_FEE",
  "CREDIT_NOTE",
  "OTHER",
]);
export const qtyBasisEnum = pgEnum("qty_basis", ["GROSS", "NET"]);
export const apEligibilityStatusEnum = pgEnum("ap_eligibility_status", [
  "HOLD",
  "INSUFFICIENT_EVIDENCE",
  "UNSUPPORTED",
  "ELIGIBLE",
]);
export const proposalTypeEnum = pgEnum("proposal_type", [
  "AR_ALLOCATION",
  "AR_ADJUSTMENT",
  "AR_REVERSAL",
  "AP_ELIGIBILITY",
  "CASE_RESOLUTION",
]);
export const proposalStatusEnum = pgEnum("proposal_status", [
  "PROPOSED_DRAFT",
  "SUBMITTED",
  "APPROVED",
  "REJECTED",
  "STALE",
]);
export const approvalDecisionEnum = pgEnum("approval_decision", [
  "APPROVED",
  "REJECTED",
]);
export const caseStatusEnum = pgEnum("case_status", [
  "OPEN",
  "IN_REVIEW",
  "RESOLUTION_SUBMITTED",
  "RESOLVED",
  "REOPENED",
]);
export const batchStatusEnum = pgEnum("batch_status", [
  "COMMITTED",
  "PARTIALLY_COMMITTED",
  "REJECTED",
]);

export const tenants = pgTable("tenants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  environment: environmentEnum("environment").notNull().default("PRODUCTION"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const tenantPolicies = pgTable("tenant_policies", {
  tenantId: text("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  enabledDomains: jsonb("enabled_domains").$type<string[]>().notNull(),
  amountToleranceIdr: text("amount_tolerance_idr").notNull().default("0"),
  roundingPolicy: text("rounding_policy").notNull().default("QUARANTINE_FRACTIONAL"),
  apiBatchMode: text("api_batch_mode").notNull().default("QUARANTINE_INVALID"),
  pph23SuggestionEnabled: boolean("pph23_suggestion_enabled").notNull().default(true),
  bankFeeMinIdr: text("bank_fee_min_idr").notNull().default("2500"),
  bankFeeMaxIdr: text("bank_fee_max_idr").notNull().default("35000"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invoices = pgTable(
  "invoices",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    canonicalIdentityKey: text("canonical_identity_key").notNull(),
    type: invoiceTypeEnum("type").notNull(),
    counterpartyKey: text("counterparty_key").notNull(),
    issueDate: text("issue_date").notNull(),
    dueDate: text("due_date").notNull(),
    currency: text("currency").notNull().default("IDR"),
    faceValue: text("face_value").notNull(),
    appliedCash: text("applied_cash").notNull().default("0"),
    appliedNonCash: text("applied_non_cash").notNull().default("0"),
    outstanding: text("outstanding").notNull(),
    status: invoiceBalanceStatusEnum("status").notNull().default("OPEN"),
    taxBasis: taxBasisEnum("tax_basis").notNull().default("EXCLUSIVE"),
    supersedesInvoiceId: text("supersedes_invoice_id"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("invoices_tenant_canonical_idx").on(
      table.tenantId,
      table.canonicalIdentityKey
    ),
  ]
);

export const bankCredits = pgTable(
  "bank_credits",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    canonicalIdentityKey: text("canonical_identity_key").notNull(),
    sourceNamespace: text("source_namespace").notNull(),
    bookingDate: text("booking_date").notNull(),
    amount: text("amount").notNull(),
    currency: text("currency").notNull().default("IDR"),
    reference: text("reference").notNull(),
    payerName: text("payer_name").notNull(),
    usageClass: bankCreditUsageClassEnum("usage_class")
      .notNull()
      .default("UNCLASSIFIED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("bank_credits_tenant_canonical_idx").on(
      table.tenantId,
      table.canonicalIdentityKey
    ),
  ]
);

export const paymentEvents = pgTable("payment_events", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  bankCreditId: text("bank_credit_id").references(() => bankCredits.id, {
    onDelete: "set null",
  }),
  externalId: text("external_id").notNull(),
  customerKey: text("customer_key"),
  bookingDate: text("booking_date").notNull(),
  currency: text("currency").notNull().default("IDR"),
  totalAmount: text("total_amount").notNull(),
  unappliedAmount: text("unapplied_amount").notNull(),
  reference: text("reference").notNull(),
  payerName: text("payer_name").notNull(),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const allocationEntries = pgTable("allocation_entries", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  paymentEventId: text("payment_event_id")
    .notNull()
    .references(() => paymentEvents.id, { onDelete: "restrict" }),
  invoiceId: text("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "restrict" }),
  amount: text("amount").notNull(),
  entryKind: allocationEntryKindEnum("entry_kind").notNull().default("ALLOCATION"),
  reversesAllocationId: text("reverses_allocation_id"),
  proposalId: text("proposal_id").notNull(),
  approvedBy: text("approved_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const adjustmentEntries = pgTable("adjustment_entries", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  invoiceId: text("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "restrict" }),
  category: adjustmentCategoryEnum("category").notNull(),
  amount: text("amount").notNull(),
  proofArtifactId: text("proof_artifact_id"),
  note: text("note"),
  proposalId: text("proposal_id").notNull(),
  approvedBy: text("approved_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const purchaseOrders = pgTable("purchase_orders", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  poRef: text("po_ref").notNull(),
  vendorKey: text("vendor_key").notNull(),
  currency: text("currency").notNull().default("IDR"),
  taxBasis: taxBasisEnum("tax_basis").notNull().default("EXCLUSIVE"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const poLines = pgTable("po_lines", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  purchaseOrderId: text("purchase_order_id")
    .notNull()
    .references(() => purchaseOrders.id, { onDelete: "cascade" }),
  poRef: text("po_ref").notNull(),
  vendorKey: text("vendor_key").notNull(),
  itemKey: text("item_key").notNull(),
  orderedQty: integer("ordered_qty").notNull(),
  unit: text("unit").notNull(),
  unitPrice: text("unit_price").notNull(),
  currency: text("currency").notNull().default("IDR"),
  taxBasis: taxBasisEnum("tax_basis").notNull().default("EXCLUSIVE"),
});

export const goodsReceipts = pgTable("goods_receipts", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  receiptRef: text("receipt_ref").notNull(),
  poRef: text("po_ref").notNull(),
  approved: boolean("approved").notNull().default(false),
  approvedBy: text("approved_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const grLines = pgTable("gr_lines", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  goodsReceiptId: text("goods_receipt_id")
    .notNull()
    .references(() => goodsReceipts.id, { onDelete: "cascade" }),
  receiptRef: text("receipt_ref").notNull(),
  poLineId: text("po_line_id")
    .notNull()
    .references(() => poLines.id, { onDelete: "restrict" }),
  acceptedQty: integer("accepted_qty").notNull(),
  returnedQty: integer("returned_qty").notNull().default(0),
  qtyBasis: qtyBasisEnum("qty_basis").notNull().default("GROSS"),
  unit: text("unit").notNull(),
  approved: boolean("approved").notNull().default(false),
});

export const apEligibilityEntries = pgTable("ap_eligibility_entries", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  purchaseInvoiceId: text("purchase_invoice_id").notNull(),
  purchaseInvoiceLineId: text("purchase_invoice_line_id").notNull(),
  poLineId: text("po_line_id")
    .notNull()
    .references(() => poLines.id, { onDelete: "restrict" }),
  status: apEligibilityStatusEnum("status").notNull(),
  reasonCode: text("reason_code"),
  eligibleQty: integer("eligible_qty").notNull(),
  eligibleAmount: text("eligible_amount").notNull(),
  billedAmount: text("billed_amount").notNull(),
  excessAmount: text("excess_amount").notNull().default("0"),
  proposalId: text("proposal_id").notNull(),
  approvedBy: text("approved_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const proposals = pgTable("proposals", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  type: proposalTypeEnum("type").notNull(),
  status: proposalStatusEnum("status").notNull().default("SUBMITTED"),
  proposerId: text("proposer_id").notNull(),
  proposerName: text("proposer_name").notNull(),
  targetEntityId: text("target_entity_id").notNull(),
  expectedVersion: integer("expected_version").notNull(),
  payloadJson: jsonb("payload_json").$type<Record<string, unknown>>().notNull(),
  rationale: text("rationale").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const approvals = pgTable(
  "approvals",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    proposalId: text("proposal_id")
      .notNull()
      .references(() => proposals.id, { onDelete: "restrict" }),
    proposerId: text("proposer_id").notNull(),
    reviewerId: text("reviewer_id").notNull(),
    reviewerName: text("reviewer_name").notNull(),
    decision: approvalDecisionEnum("decision").notNull(),
    comment: text("comment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "approvals_reviewer_differs_from_proposer",
      sql`${table.reviewerId} <> ${table.proposerId}`
    ),
  ]
);

export const cases = pgTable("cases", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  domain: text("domain").notNull(),
  status: caseStatusEnum("status").notNull().default("OPEN"),
  reasonCode: text("reason_code").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  relatedEntityId: text("related_entity_id").notNull(),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const caseEvents = pgTable("case_events", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  caseId: text("case_id")
    .notNull()
    .references(() => cases.id, { onDelete: "cascade" }),
  actorId: text("actor_id").notNull(),
  actorName: text("actor_name").notNull(),
  eventType: text("event_type").notNull(),
  note: text("note").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const artifacts = pgTable("artifacts", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  documentKind: text("document_kind").notNull(),
  fileName: text("file_name").notNull(),
  sha256Hash: text("sha256_hash").notNull(),
  extractorMode: text("extractor_mode").notNull(),
  extractedPayloadJson: jsonb("extracted_payload_json")
    .$type<Record<string, unknown>>()
    .notNull(),
  evidenceJson: jsonb("evidence_json")
    .$type<Array<{ field: string; page: number; quote: string }>>()
    .notNull(),
  promptInjectionDetected: boolean("prompt_injection_detected")
    .notNull()
    .default(false),
  uploadedBy: text("uploaded_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const ingestionBatches = pgTable("ingestion_batches", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  sourceNamespace: text("source_namespace").notNull(),
  channel: text("channel").notNull(),
  preset: text("preset").notNull(),
  batchMode: text("batch_mode").notNull(),
  status: batchStatusEnum("status").notNull(),
  totalRows: integer("total_rows").notNull(),
  committedRows: integer("committed_rows").notNull(),
  duplicateRows: integer("duplicate_rows").notNull().default(0),
  errorRows: integer("error_rows").notNull().default(0),
  errorsJson: jsonb("errors_json")
    .$type<Array<{ rowNumber: number; field: string; reason: string }>>()
    .notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const auditEvents = pgTable("audit_events", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  environment: environmentEnum("environment").notNull(),
  actorId: text("actor_id").notNull(),
  actorName: text("actor_name").notNull(),
  actorRoles: jsonb("actor_roles").$type<string[]>().notNull(),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  detailsJson: jsonb("details_json").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const outboxEvents = pgTable("outbox_events", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  aggregateId: text("aggregate_id").notNull(),
  payloadJson: jsonb("payload_json").$type<Record<string, unknown>>().notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
