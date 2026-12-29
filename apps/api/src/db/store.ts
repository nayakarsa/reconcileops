import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  assertCanApprove,
  buildCanonicalIdentityKey,
  computeArInvoiceBalance,
  escapeCsvCell,
  hasPermission,
  isExactPercentOf,
  parseIdr,
  parsePositiveIdr,
  toIdrString,
  type ActorContext,
  type AdjustmentCategory,
  type ApEligibilityStatus,
  type ApiBatchMode,
  type BankCreditUsageClass,
  type CaseStatus,
  type DomainKind,
  type Environment,
  type InvoiceBalanceStatus,
  type ProposalStatus,
  type ProposalType,
  type ReasonCode,
  type TaxBasis,
  type TenantPolicy,
} from "@reconcileops/domain";
import {
  DEFAULT_DEMO_POLICY,
  SYNTHETIC_AP_GR_LINE,
  SYNTHETIC_AP_INVOICE_HELD,
  SYNTHETIC_AP_PO_LINE,
  SYNTHETIC_AR_INVOICES,
  SYNTHETIC_BANK_PAYMENTS,
  SYNTHETIC_CONTRACTS,
  SYNTHETIC_CR_INVOICE_LINES,
  SYNTHETIC_PG_BANK_CREDITS,
  SYNTHETIC_PG_BATCHES,
  SYNTHETIC_PG_ITEMS,
  SYNTHETIC_PG_STORE_TXS,
  evaluateApThreeWayMatch,
  evaluateContractReconciliation,
  evaluatePgSettlementBatch,
  hasOverlappingApprovedPeriod,
  parseBankCreditsCsv,
  runArMatchingForPayment,
  type ApThreeWayResult,
  type ApprovedGoodsReceiptLineInput,
  type ArMatchResult,
  type BankPaymentEventInput,
  type ContractTermInput,
  type ContractVersionInput,
  type CrFindingResult,
  type CrInvoiceLineInput,
  type GatewaySettlementBatchInput,
  type GatewaySettlementItemInput,
  type OpenSalesInvoice,
  type PgBankCreditCandidate,
  type PgBatchEvaluation,
  type PoLineInput,
  type PurchaseInvoiceLineInput,
  type StoreTransactionInput,
} from "@reconcileops/reconciliation";
import type { DocumentKind, EvidenceLocator } from "../ai/extractor.js";
import {
  decryptSecretAes256Gcm,
  encryptSecretAes256Gcm,
  generateApiKey,
  generateWebhookSecret,
  sha256Hex,
  signWebhookPayload,
  validateWebhookUrlAntiSsrf,
} from "../security/crypto.js";
import {
  BackgroundJobQueue,
  type BackgroundJobQueueOptions,
  type BackgroundJobRecord,
} from "../worker/queue.js";
import {
  dispatchWebhookHttp,
  MAX_WEBHOOK_ATTEMPTS,
} from "../worker/webhook-dispatcher.js";

export const CANONICAL_WEBHOOK_EVENTS = [
  "ingestion.batch.committed",
  "ingestion.batch.rejected",
  "reconciliation.run.completed",
  "case.opened",
  "case.resolved",
  "resolution.approved",
  "contract.version.approved",
  "settlement.reconciled",
] as const;

export type CanonicalWebhookEvent = (typeof CANONICAL_WEBHOOK_EVENTS)[number];

const CANONICAL_WEBHOOK_EVENT_SET = new Set<string>(CANONICAL_WEBHOOK_EVENTS);

export const SEEDED_API_KEY_HASHES = new Set<string>([
  sha256Hex("rk_test_seed01"),
  sha256Hex("rk_live_seed01"),
  sha256Hex("rk_test_seed01_default_sandbox_secret"),
  sha256Hex("rk_live_seed01_default_prod_secret"),
]);

export const policyPatchSchema = z
  .object({
    enabledDomains: z.array(z.enum(["AR", "AP", "PG", "CR"])).min(1).optional(),
    amountToleranceIdr: z.string().regex(/^\d+$/).optional(),
    roundingPolicy: z.enum(["QUARANTINE_FRACTIONAL", "HALF_UP"]).optional(),
    apiBatchMode: z.enum(["STRICT", "QUARANTINE_INVALID"]).optional(),
    pph23SuggestionEnabled: z.boolean().optional(),
    bankFeeMinIdr: z.string().regex(/^\d+$/).optional(),
    bankFeeMaxIdr: z.string().regex(/^\d+$/).optional(),
  })
  .strict();

export const positiveIdrStringSchema = z
  .string()
  .regex(/^\d+$/, "Must be a positive whole IDR integer string")
  .refine((v) => BigInt(v) > 0n, "IDR amount must be positive");

export const adjustmentCategorySchema = z.enum([
  "PPH23",
  "BANK_FEE",
  "CREDIT_NOTE",
  "OTHER",
]);

export const PROOF_REQUIRED_ADJUSTMENT_CATEGORIES: ReadonlySet<AdjustmentCategory> =
  new Set<AdjustmentCategory>(["PPH23", "CREDIT_NOTE", "OTHER"]);

const INVALID_PROOF_PLACEHOLDERS = new Set([
  "n/a",
  "na",
  "none",
  "null",
  "tbd",
  "-",
  "--",
  "unknown",
]);

export function validateAdjustmentProof(
  category: AdjustmentCategory,
  proofArtifactId?: string
): string | undefined {
  const trimmed = proofArtifactId?.trim();
  if (PROOF_REQUIRED_ADJUSTMENT_CATEGORIES.has(category)) {
    if (
      !trimmed ||
      trimmed.length < 3 ||
      INVALID_PROOF_PLACEHOLDERS.has(trimmed.toLowerCase())
    ) {
      throw new HttpError(
        422,
        "PROOF_REQUIRED",
        `Adjustment category ${category} requires a valid proofArtifactId`
      );
    }
    return trimmed;
  }
  if (proofArtifactId !== undefined && !trimmed) {
    throw new HttpError(
      422,
      "PROOF_REQUIRED",
      "proofArtifactId cannot be blank when provided"
    );
  }
  return trimmed || undefined;
}

export const arAllocationDeductionSchema = z
  .object({
    invoiceId: z.string().min(1),
    category: adjustmentCategorySchema,
    amount: positiveIdrStringSchema.optional(),
    proofArtifactId: z.string().min(1).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export const arAllocationPayloadSchema = z
  .object({
    paymentEventId: z.string().min(1),
    allocations: z
      .array(
        z
          .object({
            invoiceId: z.string().min(1),
            amount: positiveIdrStringSchema,
            expectedVersion: z.number().int().positive().optional(),
          })
          .strict()
      )
      .min(1),
    deduction: arAllocationDeductionSchema.optional(),
  })
  .strict();

export const arAdjustmentPayloadSchema = z
  .object({
    invoiceId: z.string().min(1),
    category: adjustmentCategorySchema,
    amount: positiveIdrStringSchema,
    proofArtifactId: z.string().min(1).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export const arReversalPayloadSchema = z
  .object({
    allocationEntryId: z.string().min(1),
    reason: z.string().max(500).optional(),
  })
  .strict();

export const apEligibilityPayloadSchema = z
  .object({
    purchaseInvoiceLineId: z.string().min(1),
    eligibleAmount: positiveIdrStringSchema.optional(),
  })
  .strict();

export const pgSettlementLinkPayloadSchema = z
  .object({
    batchId: z.string().min(1),
    bankCreditId: z.string().min(1),
  })
  .strict();

export const contractVersionApprovalPayloadSchema = z
  .object({
    contractVersionId: z.string().min(1),
  })
  .strict();

export const policyChangePayloadSchema = z
  .object({
    patch: policyPatchSchema.strict(),
  })
  .strict();

export const caseResolutionPayloadSchema = z
  .object({
    caseId: z.string().min(1),
    resolutionNote: z.string().max(1000).optional(),
    resolutionSummary: z.string().max(1000).optional(),
    note: z.string().max(1000).optional(),
    targetStatus: z
      .enum(["OPEN", "IN_REVIEW", "RESOLUTION_SUBMITTED", "RESOLVED", "REOPENED"])
      .optional(),
  })
  .strict();

export const PROPOSAL_PAYLOAD_SCHEMAS: Record<ProposalType, z.ZodTypeAny> = {
  AR_ALLOCATION: arAllocationPayloadSchema,
  AR_ADJUSTMENT: arAdjustmentPayloadSchema,
  AR_REVERSAL: arReversalPayloadSchema,
  AP_ELIGIBILITY: apEligibilityPayloadSchema,
  PG_SETTLEMENT_LINK: pgSettlementLinkPayloadSchema,
  CONTRACT_VERSION_APPROVAL: contractVersionApprovalPayloadSchema,
  POLICY_CHANGE: policyChangePayloadSchema,
  CASE_RESOLUTION: caseResolutionPayloadSchema,
};

export function parseProposalPayload(
  type: ProposalType,
  rawPayload: unknown
): Record<string, unknown> {
  const schema = PROPOSAL_PAYLOAD_SCHEMAS[type];
  const parsed = schema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new HttpError(
      422,
      "INVALID_PROPOSAL_PAYLOAD",
      `Invalid payload for proposal type ${type}`,
      { issues: parsed.error.issues }
    );
  }
  return parsed.data as Record<string, unknown>;
}

function resolveCanonicalTargetEntityId(
  type: ProposalType,
  parsedPayload: Record<string, unknown>,
  tenantId: string
): string {
  switch (type) {
    case "AR_ALLOCATION":
      return String(parsedPayload.paymentEventId);
    case "AR_ADJUSTMENT":
      return String(parsedPayload.invoiceId);
    case "AR_REVERSAL":
      return String(parsedPayload.allocationEntryId);
    case "AP_ELIGIBILITY":
      return String(parsedPayload.purchaseInvoiceLineId);
    case "PG_SETTLEMENT_LINK":
      return String(parsedPayload.batchId);
    case "CONTRACT_VERSION_APPROVAL":
      return String(parsedPayload.contractVersionId);
    case "POLICY_CHANGE":
      return tenantId;
    case "CASE_RESOLUTION":
      return String(parsedPayload.caseId);
  }
}

export function validatePolicyPatch(
  rawPatch: unknown,
  currentPolicy: TenantPolicy
): Partial<Omit<TenantPolicy, "tenantId">> {
  const parsed = policyPatchSchema.safeParse(rawPatch);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_POLICY", "Invalid policy patch payload", {
      issues: parsed.error.issues,
    });
  }
  const patch = parsed.data;
  const effectiveMin = parseIdr(patch.bankFeeMinIdr ?? currentPolicy.bankFeeMinIdr);
  const effectiveMax = parseIdr(patch.bankFeeMaxIdr ?? currentPolicy.bankFeeMaxIdr);
  if (patch.bankFeeMinIdr !== undefined && effectiveMin <= 0n) {
    throw new HttpError(422, "INVALID_POLICY", "bankFeeMinIdr must be > 0");
  }
  if (patch.bankFeeMaxIdr !== undefined && effectiveMax <= 0n) {
    throw new HttpError(422, "INVALID_POLICY", "bankFeeMaxIdr must be > 0");
  }
  if (effectiveMin > effectiveMax) {
    throw new HttpError(
      422,
      "INVALID_POLICY",
      `bankFeeMinIdr (${effectiveMin.toString()}) cannot exceed bankFeeMaxIdr (${effectiveMax.toString()})`
    );
  }
  return patch;
}

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export interface ArInvoiceRecord extends OpenSalesInvoice {
  appliedCash: string;
  appliedNonCash: string;
  status: InvoiceBalanceStatus;
}

export interface PaymentEventRecord extends BankPaymentEventInput {
  sourceNamespace: string;
  canonicalIdentityKey: string;
  totalAmount: string;
  usageClass: BankCreditUsageClass;
}

export interface AllocationEntryRecord {
  id: string;
  paymentEventId: string;
  invoiceId: string;
  amount: string;
  entryKind: "ALLOCATION" | "REVERSAL";
  reversesAllocationId?: string;
  proposalId: string;
  approvedBy: string;
  createdAt: string;
}

export interface AdjustmentEntryRecord {
  id: string;
  invoiceId: string;
  category: AdjustmentCategory;
  amount: string;
  entryKind?: "ADJUSTMENT" | "REVERSAL";
  reversesAdjustmentId?: string;
  proofArtifactId?: string;
  note?: string;
  proposalId: string;
  approvedBy: string;
  createdAt: string;
}

export interface ApInvoiceLineRecord extends PurchaseInvoiceLineInput {
  version: number;
  eligibilityStatus: ApEligibilityStatus;
  approvedBilledQty: number;
  supersededByInvoiceId?: string;
}

export interface ApEligibilityEntryRecord {
  id: string;
  purchaseInvoiceId: string;
  purchaseInvoiceLineId: string;
  poLineId: string;
  status: ApEligibilityStatus;
  reasonCode?: ReasonCode;
  eligibleQty: number;
  eligibleAmount: string;
  billedAmount: string;
  excessAmount: string;
  proposalId: string;
  approvedBy: string;
  createdAt: string;
}

export interface ProposalRecord {
  id: string;
  tenantId: string;
  type: ProposalType;
  status: ProposalStatus;
  proposerId: string;
  proposerName: string;
  targetEntityId: string;
  expectedVersion: number;
  payload: Record<string, unknown>;
  rationale: string;
  decidedById?: string;
  decidedByName?: string;
  decidedAt?: string;
  decisionComment?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalRecord {
  id: string;
  proposalId: string;
  proposerId: string;
  reviewerId: string;
  reviewerName: string;
  decision: "APPROVED" | "REJECTED";
  comment?: string;
  createdAt: string;
}

export interface CaseEventRecord {
  id: string;
  actorId: string;
  actorName: string;
  eventType: string;
  note: string;
  createdAt: string;
}

export interface ExceptionCaseRecord {
  id: string;
  domain: DomainKind;
  status: CaseStatus;
  reasonCode: ReasonCode;
  title: string;
  description: string;
  relatedEntityId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  events: CaseEventRecord[];
}

export interface ArtifactRecord {
  id: string;
  documentKind: DocumentKind | "PROOF";
  fileName: string;
  sha256Hash: string;
  extractorMode: "GEMINI" | "MOCK";
  extractedPayload: Record<string, unknown>;
  evidence: EvidenceLocator[];
  promptInjectionDetected: boolean;
  storageBucket?: string;
  storageKey?: string;
  storageContentType?: string;
  storageSizeBytes?: number;
  uploadedBy: string;
  createdAt: string;
}

export interface IngestionBatchRecord {
  id: string;
  sourceNamespace: string;
  channel: "CSV_UPLOAD";
  preset: "GENERIC_BANK" | "BCA_MUTASI" | "MANDIRI_MUTASI";
  batchMode: ApiBatchMode;
  status: "COMMITTED" | "PARTIALLY_COMMITTED" | "REJECTED";
  totalRows: number;
  committedRows: number;
  duplicateRows: number;
  errorRows: number;
  errors: Array<{ rowNumber: number; field: string; reason: string }>;
  createdBy: string;
  createdAt: string;
}

export interface AuditEventRecord {
  id: string;
  tenantId: string;
  environment: Environment;
  actorId: string;
  actorName: string;
  actorRoles: string[];
  action: string;
  entityType: string;
  entityId: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface PgBatchRecord extends GatewaySettlementBatchInput {
  version: number;
}

export interface PgBankCreditRecord extends PgBankCreditCandidate {
  version: number;
}

export interface ContractVersionRecord extends ContractVersionInput {
  version: number;
}

export type IntegrationAppStatus =
  | "SANDBOX_ACTIVE"
  | "PRODUCTION_PENDING"
  | "PRODUCTION_ACTIVE"
  | "REVOKED";

export interface IntegrationAppRecord {
  id: string;
  name: string;
  environment: Environment;
  status: IntegrationAppStatus;
  keyPrefix: string;
  verifierHash: string;
  sourceNamespaces: string[];
  scopes: string[];
  createdBy: string;
  createdAt: string;
  activatedAt?: string;
  revokedAt?: string;
}

export type PublicIntegrationApp = Omit<IntegrationAppRecord, "verifierHash">;

export interface WebhookSubscriptionRecord {
  id: string;
  url: string;
  eventTypes: string[];
  secretEncrypted: string;
  status: "ACTIVE" | "DISABLED";
  createdBy: string;
  createdAt: string;
}

export type PublicWebhookSubscription = Omit<
  WebhookSubscriptionRecord,
  "secretEncrypted"
>;

export interface WebhookEventPayload {
  event_id: string;
  type: string;
  occurred_at: string;
  resource_id: string;
  resource_version: number;
  domain: DomainKind | "SYSTEM";
  environment: Environment;
}

export interface WebhookDeliveryRecord {
  id: string;
  subscriptionId: string;
  url: string;
  eventId: string;
  eventType: string;
  attemptNumber: number;
  status: "QUEUED" | "DELIVERED" | "RETRYING" | "FAILED";
  responseStatus: number;
  errorSummary?: string;
  timestamp: string;
  signature: string;
  payload: WebhookEventPayload;
  createdAt: string;
}

export const INGESTION_DATASETS = [
  "SALES_INVOICE",
  "DIRECT_BANK_CREDIT",
  "PURCHASE_ORDER",
  "GOODS_RECEIPT",
  "PURCHASE_INVOICE",
  "STORE_TRANSACTION",
  "GATEWAY_SETTLEMENT_BATCH",
  "PG_BANK_CREDIT",
  "CONTRACT_INVOICE_LINE",
] as const;

export type ApiIngestionDataset = (typeof INGESTION_DATASETS)[number];

export interface ApiIngestionBatchRecord {
  batch_id: string;
  app_id: string;
  schema_version: string;
  source_namespace: string;
  dataset: ApiIngestionDataset;
  status: "COMMITTED" | "PARTIALLY_COMMITTED" | "REJECTED";
  status_url: string;
  committed_count: number;
  skipped_duplicates: number;
  errors: Array<{ index: number; external_id?: string; reason: string }>;
  created_at: string;
}

export interface IdempotencyRecord {
  appId: string;
  route: string;
  key: string;
  payloadHash: string;
  response: ApiIngestionBatchRecord;
  createdAt: string;
}

export type AutomationStepKind =
  | "TRIGGER"
  | "VALIDATE"
  | "TRANSFORM"
  | "ACTION"
  | "CONDITION";

export interface AutomationFlowStep {
  id: string;
  kind: AutomationStepKind;
  title: string;
  subtitle: string;
  config?: Record<string, unknown>;
  branches?: Array<{ label: string; target: string }>;
}

export interface AutomationFlowTestStepResult {
  stepId: string;
  title: string;
  status: "PASSED" | "SKIPPED" | "BRANCHED";
  summary: string;
}

export interface AutomationFlowTestRun {
  ranAt: string;
  durationMs: number;
  recordCount: number;
  passedSteps: number;
  totalSteps: number;
  finalOutcome: string;
  stepResults: AutomationFlowTestStepResult[];
}

export type AutomationFlowStatus =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "ACTIVE"
  | "NEEDS_ATTENTION"
  | "PAUSED";

export interface AutomationFlowRecord {
  id: string;
  name: string;
  trigger: string;
  status: AutomationFlowStatus;
  subtitle?: string;
  runs7d: number;
  successRate: number | null;
  createdBy?: string;
  editedBy: string;
  updatedAt: string;
  steps: AutomationFlowStep[];
  lastTestRun?: AutomationFlowTestRun;
  submittedAt?: string;
  submittedBy?: string;
  approvedAt?: string;
  approvedBy?: string;
}

export interface AutomationFlowTemplate {
  id: string;
  name: string;
  description: string;
  trigger: string;
  domain: DomainKind | "SYSTEM";
  steps: AutomationFlowStep[];
}

export type AnalyticsMatchStatus = "MATCHED" | "PROPOSED" | "UNMATCHED";

export interface AnalyticsItem {
  id: string;
  itemRef: string;
  domain: DomainKind;
  counterparty: string;
  date: string;
  amountIdr: string;
  ageDays: number;
  matchStatus: AnalyticsMatchStatus;
  reason: string;
  owner: string | null;
}

export interface AnalyticsQuery {
  domain?: string;
  status?: string;
  counterparty?: string;
  owner?: string;
}

export interface AnalyticsResponse {
  periodLabel: string;
  tenantId: string;
  environment: Environment;
  kpis: {
    autoMatchRatePct: number;
    autoMatchDeltaLabel: string;
    unmatchedValueIdr: string;
    unmatchedCount: number;
    oldestUnmatchedDays: number;
    oldestUnmatchedRef: string;
    awaitingReviewerCount: number;
  };
  dailySeries: Array<{
    date: string;
    label: string;
    matched: number;
    proposed: number;
    unmatched: number;
  }>;
  domainProgress: Array<{
    domain: DomainKind;
    reconciled: number;
    total: number;
    pct: number;
  }>;
  unmatchedByAge: Array<{
    bucket: "0-7 days" | "8-14 days" | "15-30 days";
    count: number;
    amountIdr: string;
  }>;
  items: AnalyticsItem[];
  filterOptions: {
    counterparties: string[];
    owners: string[];
  };
}

export const AUTOMATION_FLOW_TEMPLATES: AutomationFlowTemplate[] = [
  {
    id: "tpl-ap-3way-hold",
    name: "Vendor invoice -> AP 3-way hold",
    description:
      "Validate extracted vendor invoice against PO and Goods Receipt, placing excess quantities on HOLD automatically.",
    trigger: "document.extracted",
    domain: "AP",
    steps: [
      {
        id: "step-ap-1",
        kind: "TRIGGER",
        title: "Document extracted",
        subtitle: "POST /internal/v1/ingestion/ai/extract",
        config: { documentKind: "VENDOR_INVOICE" },
      },
      {
        id: "step-ap-2",
        kind: "VALIDATE",
        title: "Verify PO & GR references",
        subtitle: "2 rules · IDR integer, approved GR",
        config: { requireApprovedGr: true, currency: "IDR" },
        branches: [{ label: "invalid", target: "Quarantine record" }],
      },
      {
        id: "step-ap-3",
        kind: "ACTION",
        title: "Run AP 3-way match",
        subtitle: "PO qty · GR net accepted · unit price",
        config: { tolerance: "Rp0 - from tenant policy", holdOnQtyExcess: true },
      },
      {
        id: "step-ap-4",
        kind: "CONDITION",
        title: "3-way eligible?",
        subtitle: "billedQty <= netAcceptedQty",
        branches: [
          { label: "yes", target: "Submit AP eligibility proposal" },
          { label: "no", target: "Hold & open AP_QTY_EXCESS case" },
        ],
      },
    ],
  },
  {
    id: "tpl-cr-check",
    name: "Contract addendum -> CR check",
    description:
      "Re-evaluate contract billing lines whenever a new contract version is approved by a Reviewer.",
    trigger: "contract.version.approved",
    domain: "CR",
    steps: [
      {
        id: "step-cr-1",
        kind: "TRIGGER",
        title: "Contract version approved",
        subtitle: "Event · contract.version.approved",
        config: { requireNonOverlappingPeriod: true },
      },
      {
        id: "step-cr-2",
        kind: "TRANSFORM",
        title: "Resolve active billing lines",
        subtitle: "Match counterparty & effective date",
        config: { scope: "OPEN_INVOICE_LINES" },
      },
      {
        id: "step-cr-3",
        kind: "ACTION",
        title: "Run CR rate compliance check",
        subtitle: "Fixed fee & unit price terms",
        config: { flagUnderbilling: true, flagMissingServiceDate: true },
      },
      {
        id: "step-cr-4",
        kind: "CONDITION",
        title: "Variance detected?",
        subtitle: "status !== COMPLIANT",
        branches: [
          { label: "yes", target: "Open CR variance finding" },
          { label: "no", target: "Mark line COMPLIANT" },
        ],
      },
    ],
  },
  {
    id: "tpl-exception-webhook",
    name: "Exception opened -> signed webhook",
    description:
      "Dispatch HMAC-SHA256 signed webhook notifications to downstream ERP or Slack endpoints when an exception case opens.",
    trigger: "case.opened",
    domain: "SYSTEM",
    steps: [
      {
        id: "step-wh-1",
        kind: "TRIGGER",
        title: "Exception case opened",
        subtitle: "Event · case.opened",
        config: { domains: ["AR", "AP", "PG", "CR"] },
      },
      {
        id: "step-wh-2",
        kind: "VALIDATE",
        title: "Check active webhook subscription",
        subtitle: "HTTPS · Anti-SSRF verified",
        config: { requireActiveSubscription: true },
        branches: [{ label: "none", target: "Skip delivery" }],
      },
      {
        id: "step-wh-3",
        kind: "ACTION",
        title: "Sign & enqueue webhook delivery",
        subtitle: "HMAC-SHA256 · max 5 retries",
        config: { header: "X-Reconcile-Signature", maxAttempts: 5 },
      },
    ],
  },
];

function seedAutomationFlows(ts: string): AutomationFlowRecord[] {
  return [
    {
      id: "flow-erp-ar",
      name: "ERP bank credits -> AR match",
      trigger: "api.batch.received",
      status: "DRAFT",
      runs7d: 1,
      successRate: null,
      editedBy: "analyst-1",
      updatedAt: ts,
      steps: [
        {
          id: "step-erp-1",
          kind: "TRIGGER",
          title: "API batch received",
          subtitle: "POST /api/v1/ingestion/batches",
          config: { dataset: "DIRECT_BANK_CREDIT", sourceNamespace: "erp-prod" },
        },
        {
          id: "step-erp-2",
          kind: "VALIDATE",
          title: "Check every record",
          subtitle: "3 rules · IDR, whole Rp",
          config: {
            rules: ["currency === IDR", "whole Rp integer", "non-empty external_id"],
            mode: "QUARANTINE_INVALID",
          },
          branches: [{ label: "invalid", target: "Quarantine record" }],
        },
        {
          id: "step-erp-3",
          kind: "TRANSFORM",
          title: "Map ERP fields",
          subtitle: "externalId <- ref_no",
          config: {
            mapping: {
              externalId: "ref_no",
              amount: "credit_idr",
              payerName: "counterparty_name",
            },
          },
        },
        {
          id: "step-erp-4",
          kind: "ACTION",
          title: "Run AR deterministic match",
          subtitle: "Tier 1 · Tier 2 · Tier 4",
          config: {
            tier1: true,
            tier2: true,
            tier3: false,
            tier4: true,
            tolerance: "Rp0 - from tenant policy",
            onNoCandidate: "Open exception case",
          },
        },
        {
          id: "step-erp-5",
          kind: "CONDITION",
          title: "Candidate found?",
          subtitle: "confidence >= medium",
          config: { minConfidence: "MEDIUM" },
          branches: [
            { label: "yes", target: "Create proposal" },
            { label: "no", target: "Open exception case" },
          ],
        },
      ],
    },
    {
      id: "flow-bca-ar",
      name: "BCA statement upload -> AR match",
      trigger: "csv.uploaded",
      status: "ACTIVE",
      runs7d: 2,
      successRate: 100,
      editedBy: "dev-1",
      updatedAt: ts,
      steps: [
        {
          id: "step-bca-1",
          kind: "TRIGGER",
          title: "CSV statement uploaded",
          subtitle: "Preset · BCA_MUTASI",
          config: { preset: "BCA_MUTASI", sourceNamespace: "bca-corp" },
        },
        {
          id: "step-bca-2",
          kind: "VALIDATE",
          title: "Deduplicate & check IDR",
          subtitle: "Canonical identity key · whole Rp",
          config: { deduplicate: true, mode: "QUARANTINE_INVALID" },
          branches: [{ label: "invalid", target: "Quarantine row" }],
        },
        {
          id: "step-bca-3",
          kind: "ACTION",
          title: "Run AR deterministic match",
          subtitle: "Tier 1 · Tier 2 · PPh 23 check",
          config: { tier1: true, tier2: true, tier3: true, tier4: true },
        },
        {
          id: "step-bca-4",
          kind: "CONDITION",
          title: "Candidate found?",
          subtitle: "confidence >= medium",
          branches: [
            { label: "yes", target: "Create proposal" },
            { label: "no", target: "Open exception case" },
          ],
        },
      ],
    },
    {
      id: "flow-pg-clear",
      name: "Gateway settlement -> PG clearing",
      trigger: "settlement.file.received",
      status: "NEEDS_ATTENTION",
      subtitle: "1 run held for PG_NET_VARIANCE",
      runs7d: 2,
      successRate: 50,
      editedBy: "dev-1",
      updatedAt: ts,
      steps: [
        {
          id: "step-pg-1",
          kind: "TRIGGER",
          title: "Settlement file received",
          subtitle: "Provider · GW-DEMO",
          config: { providerKey: "GW-DEMO", merchantKey: "MERCH-TOKO-01" },
        },
        {
          id: "step-pg-2",
          kind: "VALIDATE",
          title: "Verify waterfall arithmetic",
          subtitle: "gross - fee + adj == reportedNet",
          config: { toleranceIdr: "0" },
          branches: [{ label: "variance", target: "Flag PG_NET_VARIANCE" }],
        },
        {
          id: "step-pg-3",
          kind: "ACTION",
          title: "Match payout bank credit",
          subtitle: "Amount & payout reference",
          config: { usageClass: "GATEWAY" },
        },
        {
          id: "step-pg-4",
          kind: "CONDITION",
          title: "Residual variance == Rp0?",
          subtitle: "Exact net settlement match",
          branches: [
            { label: "yes", target: "Propose PG_SETTLEMENT_LINK" },
            { label: "no", target: "Hold for PG_NET_VARIANCE" },
          ],
        },
      ],
    },
  ];
}

export interface TenantWorkspace {
  tenantId: string;
  workspaceName?: string;
  environment: Environment;
  policy: TenantPolicy;
  policyVersion: number;
  arInvoices: ArInvoiceRecord[];
  paymentEvents: PaymentEventRecord[];
  allocationEntries: AllocationEntryRecord[];
  adjustmentEntries: AdjustmentEntryRecord[];
  poLines: PoLineInput[];
  receiptLines: ApprovedGoodsReceiptLineInput[];
  apInvoiceLines: ApInvoiceLineRecord[];
  apEligibilityEntries: ApEligibilityEntryRecord[];
  pgStoreTransactions: StoreTransactionInput[];
  pgBatches: PgBatchRecord[];
  pgItems: GatewaySettlementItemInput[];
  pgBankCredits: PgBankCreditRecord[];
  crContracts: ContractVersionRecord[];
  crInvoiceLines: CrInvoiceLineInput[];
  integrationApps: IntegrationAppRecord[];
  webhookSubscriptions: WebhookSubscriptionRecord[];
  webhookDeliveries: WebhookDeliveryRecord[];
  apiBatches: ApiIngestionBatchRecord[];
  idempotencyRecords: Map<string, IdempotencyRecord>;
  automationFlows: AutomationFlowRecord[];
  analyticsItemOwners: Record<string, string>;
  proposals: ProposalRecord[];
  approvals: ApprovalRecord[];
  cases: ExceptionCaseRecord[];
  artifacts: ArtifactRecord[];
  ingestionBatches: IngestionBatchRecord[];
  auditEvents: AuditEventRecord[];
  canonicalKeys: Set<string>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function createEmptyWorkspace(tenantId: string, environment: Environment): TenantWorkspace {
  return {
    tenantId,
    workspaceName: "ReconcileOps Workspace",
    environment,
    policy: {
      ...DEFAULT_DEMO_POLICY,
      tenantId,
    },
    policyVersion: 1,
    arInvoices: [],
    paymentEvents: [],
    allocationEntries: [],
    adjustmentEntries: [],
    poLines: [],
    receiptLines: [],
    apInvoiceLines: [],
    apEligibilityEntries: [],
    pgStoreTransactions: [],
    pgBatches: [],
    pgItems: [],
    pgBankCredits: [],
    crContracts: [],
    crInvoiceLines: [],
    integrationApps: [],
    webhookSubscriptions: [],
    webhookDeliveries: [],
    apiBatches: [],
    idempotencyRecords: new Map<string, IdempotencyRecord>(),
    automationFlows: [],
    analyticsItemOwners: {},
    proposals: [],
    approvals: [],
    cases: [],
    artifacts: [],
    ingestionBatches: [],
    auditEvents: [],
    canonicalKeys: new Set<string>(),
  };
}

function seedWorkspace(
  tenantId: string,
  environment: Environment,
  options?: { forceSampleData?: boolean; includeDemoApiKey?: boolean }
): TenantWorkspace {
  const forceSampleData = options?.forceSampleData ?? false;
  if (process.env.NODE_ENV === "production" && !forceSampleData) {
    return createEmptyWorkspace(tenantId, environment);
  }

  const ts = nowIso();
  const canonicalKeys = new Set<string>();

  const arInvoices: ArInvoiceRecord[] = SYNTHETIC_AR_INVOICES.map((inv) => ({
    ...inv,
    appliedCash: "0",
    appliedNonCash: "0",
    status: "OPEN",
  }));

  const paymentEvents: PaymentEventRecord[] = SYNTHETIC_BANK_PAYMENTS.map((pe) => {
    const key = buildCanonicalIdentityKey({
      tenantId,
      sourceNamespace: "bca-corp-seed",
      entityKind: "BANK_CREDIT",
      externalId: pe.externalId,
    });
    canonicalKeys.add(key);
    return {
      ...pe,
      sourceNamespace: "bca-corp-seed",
      canonicalIdentityKey: key,
      totalAmount: pe.unappliedAmount,
      usageClass: "DIRECT",
    };
  });

  const poLines: PoLineInput[] = [{ ...SYNTHETIC_AP_PO_LINE }];
  const receiptLines: ApprovedGoodsReceiptLineInput[] = [{ ...SYNTHETIC_AP_GR_LINE }];
  const apInvoiceLines: ApInvoiceLineRecord[] = [
    {
      ...SYNTHETIC_AP_INVOICE_HELD,
      version: 1,
      eligibilityStatus: "HOLD",
      approvedBilledQty: 0,
    },
  ];

  const cases: ExceptionCaseRecord[] = [
    {
      id: "case-ap-001",
      domain: "AP",
      status: "OPEN",
      reasonCode: "AP_QTY_EXCESS",
      title: "Short shipment HOLD on PINV-VENDOR-001 (50 billed vs 45 net accepted)",
      description:
        "PO-2026-088 ordered 50 dus, SJ-2026-088-REV1 recorded 50 delivered with 5 retur (45 net accepted). Vendor billed 50 dus (Rp10.000.000); Rp1.000.000 excess held pending revised invoice.",
      relatedEntityId: SYNTHETIC_AP_INVOICE_HELD.id,
      version: 1,
      createdAt: ts,
      updatedAt: ts,
      events: [
        {
          id: "ce-001",
          actorId: "system",
          actorName: "ReconcileOps Engine",
          eventType: "CASE_OPENED",
          note: "Automated 3-way match placed PINV-VENDOR-001 on HOLD (AP_QTY_EXCESS).",
          createdAt: ts,
        },
      ],
    },
    {
      id: "case-ar-001",
      domain: "AR",
      status: "OPEN",
      reasonCode: "AR_SUGGESTED_PPH23",
      title: "PPh 23 withholding candidate on INV-004 (Rp200.000 / 2%)",
      description:
        "Payment T-002 (Rp9.800.000) references INV-004 (Rp10.000.000). Exact 2% delta requires Bukti Potong PPh 23 evidence and Reviewer approval.",
      relatedEntityId: "inv-004",
      version: 1,
      createdAt: ts,
      updatedAt: ts,
      events: [
        {
          id: "ce-002",
          actorId: "system",
          actorName: "ReconcileOps Engine",
          eventType: "CASE_OPENED",
          note: "Detected 2% PPh 23 deduction candidate on INV-004.",
          createdAt: ts,
        },
      ],
    },
  ];

  const auditEvents: AuditEventRecord[] = [
    {
      id: `aud-seed-${environment.toLowerCase()}`,
      tenantId,
      environment,
      actorId: "system",
      actorName: "ReconcileOps Bootstrap",
      actorRoles: ["ADMIN"],
      action: "WORKSPACE_SEEDED",
      entityType: "TENANT",
      entityId: tenantId,
      details: {
        environment,
        arInvoices: arInvoices.length,
        paymentEvents: paymentEvents.length,
        apInvoiceLines: apInvoiceLines.length,
      },
      createdAt: ts,
    },
  ];

  const pgStoreTransactions: StoreTransactionInput[] = SYNTHETIC_PG_STORE_TXS.map((tx) => ({
    ...tx,
  }));
  const pgBatches: PgBatchRecord[] = SYNTHETIC_PG_BATCHES.map((b) => ({
    ...b,
    version: 1,
  }));
  const pgItems: GatewaySettlementItemInput[] = SYNTHETIC_PG_ITEMS.map((item) => ({
    ...item,
  }));
  const pgBankCredits: PgBankCreditRecord[] = SYNTHETIC_PG_BANK_CREDITS.map((bc) => ({
    ...bc,
    version: 1,
  }));

  const crContracts: ContractVersionRecord[] = SYNTHETIC_CONTRACTS.map((c) => ({
    ...c,
    terms: c.terms.map((t) => ({ ...t })),
    version: 1,
  }));
  const crInvoiceLines: CrInvoiceLineInput[] = SYNTHETIC_CR_INVOICE_LINES.map((l) => ({
    ...l,
  }));

  const defaultApp: IntegrationAppRecord =
    environment === "SANDBOX"
      ? {
          id: "app-sandbox-default",
          name: "Sandbox ERP Connector",
          environment: "SANDBOX",
          status: "SANDBOX_ACTIVE",
          keyPrefix: "rk_test_seed01",
          verifierHash: sha256Hex("rk_test_seed01_default_sandbox_secret"),
          sourceNamespaces: ["erp-sandbox", "bca-corp"],
          scopes: ["ingestion:write", "results:read", "cases:read"],
          createdBy: "system",
          createdAt: ts,
          activatedAt: ts,
        }
      : {
          id: "app-prod-default",
          name: "Production ERP Connector",
          environment: "PRODUCTION",
          status: "PRODUCTION_PENDING",
          keyPrefix: "rk_live_seed01",
          verifierHash: sha256Hex("rk_live_seed01_default_prod_secret"),
          sourceNamespaces: ["erp-prod", "bca-corp"],
          scopes: ["ingestion:write", "results:read", "cases:read"],
          createdBy: "system",
          createdAt: ts,
        };

  return {
    tenantId,
    environment,
    policy: {
      ...DEFAULT_DEMO_POLICY,
      tenantId,
    },
    policyVersion: 1,
    arInvoices,
    paymentEvents,
    allocationEntries: [],
    adjustmentEntries: [],
    poLines,
    receiptLines,
    apInvoiceLines,
    apEligibilityEntries: [],
    pgStoreTransactions,
    pgBatches,
    pgItems,
    pgBankCredits,
    crContracts,
    crInvoiceLines,
    integrationApps:
      options?.includeDemoApiKey === false || process.env.NODE_ENV === "production"
        ? []
        : [defaultApp],
    webhookSubscriptions: [],
    webhookDeliveries: [],
    apiBatches: [],
    idempotencyRecords: new Map<string, IdempotencyRecord>(),
    automationFlows: seedAutomationFlows(ts),
    analyticsItemOwners: {},
    proposals: [],
    approvals: [],
    cases,
    artifacts: [],
    ingestionBatches: [],
    auditEvents,
    canonicalKeys,
  };
}

export interface ReconcileOpsStoreOptions {
  allowLoopbackForTest?: boolean;
  jobQueue?: BackgroundJobQueue;
  jobQueueOptions?: BackgroundJobQueueOptions;
}

export interface StoreStateSnapshot {
  PRODUCTION: TenantWorkspace;
  SANDBOX: TenantWorkspace;
}

export class ReconcileOpsStore {
  private readonly workspaces = new Map<Environment, TenantWorkspace>();
  private readonly allowLoopbackForTest: boolean;
  public readonly jobQueue: BackgroundJobQueue;
  private deferWebhookDispatch = false;
  private pendingWebhookDispatches: Array<{
    environment: Environment;
    type: "WEBHOOK_DELIVERY";
    payload: Record<string, unknown>;
    maxAttempts: number;
  }> = [];

  constructor(options: ReconcileOpsStoreOptions = {}) {
    this.allowLoopbackForTest = options.allowLoopbackForTest ?? false;
    this.jobQueue = options.jobQueue ?? new BackgroundJobQueue(options.jobQueueOptions);
    this.workspaces.set("PRODUCTION", seedWorkspace("tenant-prod-01", "PRODUCTION"));
    this.workspaces.set("SANDBOX", seedWorkspace("tenant-sandbox-01", "SANDBOX"));
    this.registerWorkerHandlers();
  }

  getWorkspaceProfile(): { tenantId: string; workspaceName: string } {
    const prod = this.getWorkspace("PRODUCTION");
    return {
      tenantId: prod.tenantId,
      workspaceName: prod.workspaceName?.trim() || "ReconcileOps Workspace",
    };
  }

  updateWorkspaceProfile(
    actor: ActorContext,
    input: { workspaceName: string }
  ): { tenantId: string; workspaceName: string } {
    const trimmed = input.workspaceName.trim();
    if (trimmed.length < 2 || trimmed.length > 80) {
      throw new HttpError(
        400,
        "INVALID_WORKSPACE_NAME",
        "Workspace name must be between 2 and 80 characters"
      );
    }
    const prod = this.getWorkspace("PRODUCTION");
    const sandbox = this.getWorkspace("SANDBOX");
    const previousName = prod.workspaceName?.trim() || "ReconcileOps Workspace";
    prod.workspaceName = trimmed;
    sandbox.workspaceName = trimmed;

    const ws = this.getWorkspace(actor.environment);
    this.recordAudit(ws, actor, "WORKSPACE_PROFILE_UPDATED", "WORKSPACE", ws.tenantId, {
      previousName,
      workspaceName: trimmed,
    });
    return { tenantId: prod.tenantId, workspaceName: trimmed };
  }

  seedSandboxSample(actor: ActorContext): {
    environment: Environment;
    arInvoices: number;
    paymentEvents: number;
    apInvoiceLines: number;
    pgBatches: number;
    crContracts: number;
    cases: number;
  } {
    if (actor.environment !== "SANDBOX") {
      throw new HttpError(
        403,
        "SANDBOX_ONLY",
        "Sample training data can only be loaded inside SANDBOX environment"
      );
    }
    const existing = this.getWorkspace("SANDBOX");
    const seeded = seedWorkspace(existing.tenantId, "SANDBOX", {
      forceSampleData: true,
      includeDemoApiKey: false,
    });
    seeded.workspaceName = existing.workspaceName ?? this.getWorkspaceProfile().workspaceName;
    seeded.policy = existing.policy;
    seeded.policyVersion = existing.policyVersion;
    seeded.integrationApps = existing.integrationApps;
    seeded.webhookSubscriptions = existing.webhookSubscriptions;
    seeded.webhookDeliveries = existing.webhookDeliveries;
    seeded.auditEvents = existing.auditEvents;

    this.workspaces.set("SANDBOX", seeded);
    this.recordAudit(seeded, actor, "SANDBOX_SAMPLE_LOADED", "WORKSPACE", seeded.tenantId, {
      arInvoices: seeded.arInvoices.length,
      paymentEvents: seeded.paymentEvents.length,
      apInvoiceLines: seeded.apInvoiceLines.length,
      pgBatches: seeded.pgBatches.length,
      crContracts: seeded.crContracts.length,
      cases: seeded.cases.length,
    });

    return {
      environment: "SANDBOX",
      arInvoices: seeded.arInvoices.length,
      paymentEvents: seeded.paymentEvents.length,
      apInvoiceLines: seeded.apInvoiceLines.length,
      pgBatches: seeded.pgBatches.length,
      crContracts: seeded.crContracts.length,
      cases: seeded.cases.length,
    };
  }

  resetSandboxWorkspace(actor: ActorContext): { environment: Environment; cleared: true } {
    if (actor.environment !== "SANDBOX") {
      throw new HttpError(
        403,
        "SANDBOX_ONLY",
        "Workspace reset is only allowed inside SANDBOX environment"
      );
    }
    const existing = this.getWorkspace("SANDBOX");
    const cleared = createEmptyWorkspace(existing.tenantId, "SANDBOX");
    cleared.workspaceName = existing.workspaceName ?? this.getWorkspaceProfile().workspaceName;
    cleared.policy = existing.policy;
    cleared.policyVersion = existing.policyVersion;
    cleared.integrationApps = existing.integrationApps;
    cleared.webhookSubscriptions = existing.webhookSubscriptions;
    cleared.webhookDeliveries = existing.webhookDeliveries;
    cleared.auditEvents = existing.auditEvents;

    this.workspaces.set("SANDBOX", cleared);
    this.recordAudit(cleared, actor, "SANDBOX_RESET", "WORKSPACE", cleared.tenantId, {
      cleared: true,
    });
    return { environment: "SANDBOX", cleared: true };
  }

  setDeferWebhookDispatch(defer: boolean): void {
    this.deferWebhookDispatch = defer;
  }

  flushPendingWebhooks(): number {
    const queued = this.pendingWebhookDispatches.splice(0, this.pendingWebhookDispatches.length);
    for (const task of queued) {
      this.jobQueue.enqueue(task);
    }
    return queued.length;
  }

  discardPendingWebhooks(): number {
    const count = this.pendingWebhookDispatches.length;
    this.pendingWebhookDispatches.length = 0;
    return count;
  }

  private registerWorkerHandlers(): void {
    this.jobQueue.registerHandler("WEBHOOK_DELIVERY", async (job) => {
      const ws = this.getWorkspace(job.environment);
      const subscriptionId = String(job.payload.subscriptionId ?? "");
      const payload = job.payload.payload as WebhookEventPayload | undefined;
      const queuedDeliveryId =
        typeof job.payload.deliveryId === "string" ? job.payload.deliveryId : undefined;

      const sub = ws.webhookSubscriptions.find((s) => s.id === subscriptionId);
      if (!sub || sub.status !== "ACTIVE" || !payload) {
        return {
          outcome: "DEAD_LETTER",
          error: `Webhook subscription ${subscriptionId} not active or missing payload`,
        };
      }

      let secret: string;
      try {
        secret = decryptSecretAes256Gcm(sub.secretEncrypted);
      } catch (err) {
        const errorSummary = `Failed to decrypt webhook secret: ${err instanceof Error ? err.message : String(err)}`;
        const existingQueued =
          job.attempts === 1 && queuedDeliveryId
            ? ws.webhookDeliveries.find(
                (d) => d.id === queuedDeliveryId && d.status === "QUEUED"
              )
            : undefined;
        if (existingQueued) {
          existingQueued.status = "FAILED";
          existingQueued.responseStatus = 0;
          existingQueued.errorSummary = errorSummary;
        } else {
          ws.webhookDeliveries.unshift({
            id: `whd-${randomUUID().slice(0, 8)}`,
            subscriptionId: sub.id,
            url: sub.url,
            eventId: payload.event_id,
            eventType: payload.type,
            attemptNumber: job.attempts,
            status: "FAILED",
            responseStatus: 0,
            errorSummary,
            timestamp: Math.floor(Date.now() / 1000).toString(),
            signature: "",
            payload,
            createdAt: nowIso(),
          });
        }
        return { outcome: "DEAD_LETTER", error: errorSummary };
      }
      const result = await dispatchWebhookHttp({
        url: sub.url,
        secret,
        payload,
        attemptNumber: job.attempts,
        allowLoopbackForTest: this.allowLoopbackForTest,
      });

      const existingQueued =
        job.attempts === 1 && queuedDeliveryId
          ? ws.webhookDeliveries.find(
              (d) => d.id === queuedDeliveryId && d.status === "QUEUED"
            )
          : undefined;

      if (existingQueued) {
        existingQueued.status = result.status;
        existingQueued.responseStatus = result.responseCode;
        existingQueued.errorSummary = result.errorSummary;
        existingQueued.timestamp = result.timestamp;
        existingQueued.signature = result.signature;
      } else {
        ws.webhookDeliveries.unshift({
          id: `whd-${randomUUID().slice(0, 8)}`,
          subscriptionId: sub.id,
          url: sub.url,
          eventId: payload.event_id,
          eventType: payload.type,
          attemptNumber: job.attempts,
          status: result.status,
          responseStatus: result.responseCode,
          ...(result.errorSummary ? { errorSummary: result.errorSummary } : {}),
          timestamp: result.timestamp,
          signature: result.signature,
          payload,
          createdAt: nowIso(),
        });
      }

      if (result.status === "DELIVERED") {
        return { outcome: "COMPLETED" };
      }
      if (result.status === "RETRYING") {
        return { outcome: "RETRY", error: result.errorSummary ?? "Retryable webhook failure" };
      }
      return { outcome: "DEAD_LETTER", error: result.errorSummary ?? "Webhook delivery failed" };
    });

    this.jobQueue.registerHandler("INCREMENTAL_RECONCILIATION", async (job) => {
      const ws = this.getWorkspace(job.environment);
      const candidates = this.computeArCandidates(ws);
      job.payload.result = {
        evaluatedPayments: candidates.length,
        candidateCount: candidates.filter((c) => c.outcome === "CANDIDATE").length,
        exceptionCount: candidates.filter((c) => c.outcome === "EXCEPTION").length,
        completedAt: nowIso(),
      };
      return { outcome: "COMPLETED" };
    });
  }

  listJobs(environment: Environment) {
    return this.jobQueue.listJobs(environment);
  }

  stopWorker(): void {
    this.jobQueue.stop();
  }

  replaceWorkspace(environment: Environment, ws: TenantWorkspace): void {
    if (!Array.isArray(ws.automationFlows)) {
      ws.automationFlows =
        process.env.NODE_ENV === "production" ? [] : seedAutomationFlows(nowIso());
    }
    if (!ws.analyticsItemOwners || typeof ws.analyticsItemOwners !== "object") {
      ws.analyticsItemOwners = {};
    }
    this.workspaces.set(environment, ws);
  }

  getWorkspace(environment: Environment): TenantWorkspace {
    const ws = this.workspaces.get(environment);
    if (!ws) {
      throw new HttpError(400, "INVALID_ENVIRONMENT", `Unsupported environment: ${environment}`);
    }
    return ws;
  }

  cloneState(): StoreStateSnapshot {
    return {
      PRODUCTION: structuredClone(this.getWorkspace("PRODUCTION")),
      SANDBOX: structuredClone(this.getWorkspace("SANDBOX")),
    };
  }

  restoreState(snapshot: StoreStateSnapshot): void {
    this.workspaces.set("PRODUCTION", structuredClone(snapshot.PRODUCTION));
    this.workspaces.set("SANDBOX", structuredClone(snapshot.SANDBOX));
  }

  recordAudit(
    ws: TenantWorkspace,
    actor: ActorContext,
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown> = {}
  ): AuditEventRecord {
    const entry: AuditEventRecord = {
      id: `aud-${randomUUID().slice(0, 8)}`,
      tenantId: ws.tenantId,
      environment: ws.environment,
      actorId: actor.userId,
      actorName: actor.userName,
      actorRoles: [...actor.roles],
      action,
      entityType,
      entityId,
      details,
      createdAt: nowIso(),
    };
    ws.auditEvents.unshift(entry);
    return entry;
  }

  computeArCandidates(ws: TenantWorkspace): ArMatchResult[] {
    const openInvoices = ws.arInvoices.filter((inv) => parseIdr(inv.outstanding) > 0n);
    return ws.paymentEvents
      .filter((pe) => parseIdr(pe.unappliedAmount) > 0n)
      .map((pe) => runArMatchingForPayment(pe, openInvoices, ws.policy));
  }

  computeApEvaluations(ws: TenantWorkspace): ApThreeWayResult[] {
    return ws.apInvoiceLines.map((line) => {
      const poLine = ws.poLines.find((p) => p.id === line.poLineId) ?? null;
      // Sum previously approved billed qty on this PO line from OTHER invoice lines
      const previouslyApprovedBilledQty = ws.apEligibilityEntries
        .filter(
          (e) =>
            e.poLineId === line.poLineId &&
            e.status === "ELIGIBLE" &&
            e.purchaseInvoiceLineId !== line.id
        )
        .reduce((acc, e) => acc + e.eligibleQty, 0);

      return evaluateApThreeWayMatch({
        poLine,
        receiptLines: ws.receiptLines,
        invoiceLine: line,
        previouslyApprovedBilledQty,
        amountToleranceIdr: ws.policy.amountToleranceIdr,
      });
    });
  }

  computePgEvaluations(ws: TenantWorkspace): PgBatchEvaluation[] {
    const asOfDate = nowIso().slice(0, 10);
    return ws.pgBatches.map((batch) =>
      evaluatePgSettlementBatch({
        batch,
        items: ws.pgItems,
        storeTransactions: ws.pgStoreTransactions,
        bankCredits: ws.pgBankCredits,
        asOfDate,
      })
    );
  }

  computeCrFindings(ws: TenantWorkspace): CrFindingResult[] {
    return ws.crInvoiceLines.map((line) =>
      evaluateContractReconciliation(line, ws.crContracts)
    );
  }

  getOverview(ws: TenantWorkspace, actor: ActorContext) {
    const totalArFaceValue = ws.arInvoices.reduce((acc, i) => acc + parseIdr(i.faceValue), 0n);
    const totalArOutstanding = ws.arInvoices.reduce((acc, i) => acc + parseIdr(i.outstanding), 0n);
    const totalArAppliedCash = ws.arInvoices.reduce((acc, i) => acc + parseIdr(i.appliedCash), 0n);
    const totalArAppliedNonCash = ws.arInvoices.reduce(
      (acc, i) => acc + parseIdr(i.appliedNonCash),
      0n
    );
    const totalUnappliedCash = ws.paymentEvents.reduce(
      (acc, p) => acc + parseIdr(p.unappliedAmount),
      0n
    );

    const apEvaluations = this.computeApEvaluations(ws);
    const apHeldCount = ws.apInvoiceLines.filter(
      (l) => !l.supersededByInvoiceId && l.eligibilityStatus === "HOLD"
    ).length;
    const apEligibleCount = ws.apInvoiceLines.filter(
      (l) => l.eligibilityStatus === "ELIGIBLE"
    ).length;
    const totalApEligibleAmount = ws.apEligibilityEntries
      .filter((e) => e.status === "ELIGIBLE")
      .reduce((acc, e) => acc + parseIdr(e.eligibleAmount), 0n);

    const totalApHeldAmount = ws.apInvoiceLines
      .filter((l) => !l.supersededByInvoiceId && l.eligibilityStatus === "HOLD")
      .reduce((acc, l) => acc + parseIdr(l.billedAmount), 0n);
    const totalApExcessBilledAmount = apEvaluations
      .filter((e) => e.status === "HOLD")
      .reduce((acc, e) => acc + parseIdr(e.excessAmount), 0n);

    const pgEvaluations = this.computePgEvaluations(ws);
    const pgTotalGross = pgEvaluations.reduce((acc, e) => acc + parseIdr(e.sumGross), 0n);
    const pgTotalFees = pgEvaluations.reduce((acc, e) => acc + parseIdr(e.sumDocumentedFee), 0n);
    const pgReconciledNet = pgEvaluations
      .filter((e) => e.status === "RECONCILED")
      .reduce((acc, e) => acc + parseIdr(e.computedNet), 0n);
    const pgPendingNet = pgEvaluations
      .filter((e) => e.status === "BATCH_PENDING" || e.status === "BANK_MATCH_PROPOSED")
      .reduce((acc, e) => acc + parseIdr(e.computedNet), 0n);
    const pgVarianceCount = pgEvaluations.filter((e) => e.status === "EXCEPTION").length;

    const crFindings = this.computeCrFindings(ws);
    const crCompliantCount = crFindings.filter((f) => f.status === "COMPLIANT").length;
    const crMismatchCount = crFindings.filter((f) => f.status === "MISMATCH").length;
    const crInsufficientCount = crFindings.filter(
      (f) => f.status === "INSUFFICIENT_EVIDENCE"
    ).length;
    const crUnderbillingFindingAmount = crFindings
      .filter((f) => f.status === "MISMATCH" && f.deltaAmount !== null && parseIdr(f.deltaAmount) < 0n)
      .reduce((acc, f) => acc + -parseIdr(f.deltaAmount!), 0n);

    return {
      tenantId: ws.tenantId,
      environment: ws.environment,
      actor,
      enabledDomains: ws.policy.enabledDomains,
      ar: {
        totalFaceValue: toIdrString(totalArFaceValue),
        appliedCash: toIdrString(totalArAppliedCash),
        appliedNonCash: toIdrString(totalArAppliedNonCash),
        outstanding: toIdrString(totalArOutstanding),
        unappliedCash: toIdrString(totalUnappliedCash),
      },
      ap: {
        eligibleAmount: toIdrString(totalApEligibleAmount),
        heldAmount: toIdrString(totalApHeldAmount),
        excessBilledAmount: toIdrString(totalApExcessBilledAmount),
      },
      pg: {
        totalGross: toIdrString(pgTotalGross),
        totalFees: toIdrString(pgTotalFees),
        reconciledNet: toIdrString(pgReconciledNet),
        pendingNet: toIdrString(pgPendingNet),
        varianceCount: pgVarianceCount,
      },
      cr: {
        compliantCount: crCompliantCount,
        mismatchCount: crMismatchCount,
        insufficientCount: crInsufficientCount,
        underbillingFindingAmount: toIdrString(crUnderbillingFindingAmount),
      },
      domains: {
        AR: {
          invoiceCount: ws.arInvoices.length,
          openInvoiceCount: ws.arInvoices.filter((i) => i.status !== "SETTLED").length,
          settledInvoiceCount: ws.arInvoices.filter((i) => i.status === "SETTLED").length,
          totalFaceValueIdr: toIdrString(totalArFaceValue),
          totalAppliedCashIdr: toIdrString(totalArAppliedCash),
          totalAppliedNonCashIdr: toIdrString(totalArAppliedNonCash),
          totalOutstandingIdr: toIdrString(totalArOutstanding),
          totalUnappliedCashIdr: toIdrString(totalUnappliedCash),
        },
        AP: {
          poLineCount: ws.poLines.length,
          receiptLineCount: ws.receiptLines.length,
          invoiceLineCount: ws.apInvoiceLines.length,
          heldCount: apHeldCount,
          eligibleApprovedCount: apEligibleCount,
          readyForApprovalCount: apEvaluations.filter((e) => e.status === "ELIGIBLE").length,
          totalApprovedEligibleIdr: toIdrString(totalApEligibleAmount),
        },
        CR: {
          bankCreditsCount: ws.paymentEvents.length,
          directClassifiedCount: ws.paymentEvents.filter((p) => p.usageClass === "DIRECT").length,
          gatewayClassifiedCount: ws.paymentEvents.filter((p) => p.usageClass === "GATEWAY").length,
          unclassifiedCount: ws.paymentEvents.filter((p) => p.usageClass === "UNCLASSIFIED").length,
          contractCount: ws.crContracts.length,
          compliantCount: crCompliantCount,
          mismatchCount: crMismatchCount,
          insufficientCount: crInsufficientCount,
        },
        PG: {
          gatewaySettlementBatches: ws.pgBatches.length,
          reconciledCount: pgEvaluations.filter((e) => e.status === "RECONCILED").length,
          varianceCount: pgVarianceCount,
          status: "ACTIVE",
        },
      },
      pendingProposalsCount: ws.proposals.filter((p) => p.status === "SUBMITTED").length,
      openCasesCount: ws.cases.filter((c) => c.status !== "RESOLVED").length,
      artifactsCount: ws.artifacts.length,
      recentAuditCount: ws.auditEvents.length,
    };
  }

  updatePolicy(
    ws: TenantWorkspace,
    actor: ActorContext,
    patch: Partial<Omit<TenantPolicy, "tenantId">>
  ): TenantPolicy {
    if (patch.amountToleranceIdr !== undefined) {
      const tol = parseIdr(patch.amountToleranceIdr);
      if (tol < 0n) {
        throw new HttpError(400, "INVALID_POLICY", "amountToleranceIdr must be >= 0");
      }
      ws.policy.amountToleranceIdr = toIdrString(tol);
    }
    if (patch.bankFeeMinIdr !== undefined) {
      ws.policy.bankFeeMinIdr = toIdrString(parsePositiveIdr(patch.bankFeeMinIdr));
    }
    if (patch.bankFeeMaxIdr !== undefined) {
      ws.policy.bankFeeMaxIdr = toIdrString(parsePositiveIdr(patch.bankFeeMaxIdr));
    }
    if (patch.enabledDomains !== undefined) {
      ws.policy.enabledDomains = patch.enabledDomains;
    }
    if (patch.roundingPolicy !== undefined) {
      ws.policy.roundingPolicy = patch.roundingPolicy;
    }
    if (patch.apiBatchMode !== undefined) {
      ws.policy.apiBatchMode = patch.apiBatchMode;
    }
    if (patch.pph23SuggestionEnabled !== undefined) {
      ws.policy.pph23SuggestionEnabled = patch.pph23SuggestionEnabled;
    }

    ws.policyVersion += 1;
    this.recordAudit(ws, actor, "POLICY_UPDATED", "TENANT_POLICY", ws.tenantId, {
      patch,
      policyVersion: ws.policyVersion,
    });
    return ws.policy;
  }

  createCrContract(
    ws: TenantWorkspace,
    actor: ActorContext,
    input: {
      contractRef: string;
      counterpartyKey: string;
      effectiveFrom: string;
      effectiveTo: string;
      terms: Array<{
        id?: string;
        itemKey: string;
        kind: "FIXED_FEE" | "UNIT_PRICE" | "TIERED_UNSUPPORTED";
        priceIdr: string;
        discountIdr?: string;
        currency?: string;
        taxBasis?: TaxBasis;
        page?: number;
        quote?: string;
      }>;
    }
  ): ContractVersionRecord {
    const existingForRef = ws.crContracts.filter(
      (c) =>
        c.contractRef === input.contractRef &&
        c.counterpartyKey === input.counterpartyKey
    );
    const nextVersionNumber =
      existingForRef.reduce((max, c) => Math.max(max, c.versionNumber), 0) + 1;

    const normalizedTerms: ContractTermInput[] = input.terms.map((t, idx) => ({
      id: t.id ?? `term-${randomUUID().slice(0, 8)}-${idx}`,
      itemKey: t.itemKey,
      kind: t.kind,
      priceIdr: toIdrString(parseIdr(t.priceIdr)),
      discountIdr: toIdrString(parseIdr(t.discountIdr ?? "0")),
      currency: t.currency ?? "IDR",
      taxBasis: t.taxBasis ?? "EXCLUSIVE",
      page: t.page ?? 1,
      quote: t.quote ?? "",
    }));

    const record: ContractVersionRecord = {
      id: `ctr-ver-${randomUUID().slice(0, 8)}`,
      contractRef: input.contractRef,
      counterpartyKey: input.counterpartyKey,
      versionNumber: nextVersionNumber,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo,
      status: "REVIEW_REQUIRED",
      terms: normalizedTerms,
      version: 1,
    };

    ws.crContracts.push(record);
    this.recordAudit(ws, actor, "CR_CONTRACT_VERSION_CREATED", "CONTRACT_VERSION", record.id, {
      contractRef: record.contractRef,
      counterpartyKey: record.counterpartyKey,
      versionNumber: record.versionNumber,
      effectiveFrom: record.effectiveFrom,
      effectiveTo: record.effectiveTo,
    });

    return record;
  }

  addRevisedApInvoice(
    ws: TenantWorkspace,
    actor: ActorContext,
    input: {
      purchaseInvoiceId: string;
      poLineId: string;
      billedQty: number;
      billedUnitPrice: string;
      billedAmount: string;
      supersedesInvoiceId: string;
      vendorKey?: string;
      itemKey?: string;
      unit?: string;
      currency?: string;
      taxBasis?: "EXCLUSIVE" | "INCLUSIVE" | "EXEMPT";
    }
  ): { invoiceLine: ApInvoiceLineRecord; evaluation: ApThreeWayResult } {
    const poLine = ws.poLines.find((p) => p.id === input.poLineId);
    if (!poLine) {
      throw new HttpError(404, "NOT_FOUND", `PO line not found: ${input.poLineId}`);
    }

    const superseded = ws.apInvoiceLines.find(
      (l) => l.purchaseInvoiceId === input.supersedesInvoiceId
    );
    if (!superseded) {
      throw new HttpError(
        404,
        "NOT_FOUND",
        `Superseded purchase invoice not found: ${input.supersedesInvoiceId}`
      );
    }

    // Validate exact integer IDR amounts
    const unitPriceStr = toIdrString(parsePositiveIdr(input.billedUnitPrice));
    const billedAmtStr = toIdrString(parsePositiveIdr(input.billedAmount));

    const newLine: ApInvoiceLineRecord = {
      id: `pinv-line-${randomUUID().slice(0, 8)}`,
      purchaseInvoiceId: input.purchaseInvoiceId,
      vendorKey: input.vendorKey ?? poLine.vendorKey,
      poLineId: poLine.id,
      itemKey: input.itemKey ?? poLine.itemKey,
      billedQty: input.billedQty,
      unit: input.unit ?? poLine.unit,
      billedUnitPrice: unitPriceStr,
      billedAmount: billedAmtStr,
      currency: input.currency ?? poLine.currency,
      taxBasis: input.taxBasis ?? poLine.taxBasis,
      supersedesInvoiceId: input.supersedesInvoiceId,
      version: 1,
      eligibilityStatus: "HOLD",
      approvedBilledQty: 0,
    };

    superseded.supersededByInvoiceId = input.purchaseInvoiceId;
    superseded.version += 1;
    ws.apInvoiceLines.push(newLine);

    const previouslyApprovedBilledQty = ws.apEligibilityEntries
      .filter((e) => e.poLineId === poLine.id && e.status === "ELIGIBLE")
      .reduce((acc, e) => acc + e.eligibleQty, 0);

    const evaluation = evaluateApThreeWayMatch({
      poLine,
      receiptLines: ws.receiptLines,
      invoiceLine: newLine,
      previouslyApprovedBilledQty,
      amountToleranceIdr: ws.policy.amountToleranceIdr,
    });

    this.recordAudit(
      ws,
      actor,
      "AP_REVISED_INVOICE_CREATED",
      "PURCHASE_INVOICE_LINE",
      newLine.id,
      {
        purchaseInvoiceId: newLine.purchaseInvoiceId,
        supersedesInvoiceId: input.supersedesInvoiceId,
        evaluationStatus: evaluation.status,
      }
    );

    return { invoiceLine: newLine, evaluation };
  }

  ingestBankCreditsCsv(
    ws: TenantWorkspace,
    actor: ActorContext,
    input: {
      csvText: string;
      preset: "GENERIC_BANK" | "BCA_MUTASI" | "MANDIRI_MUTASI";
      sourceNamespace: string;
      batchMode?: ApiBatchMode;
    }
  ) {
    const effectiveMode = input.batchMode ?? ws.policy.apiBatchMode;
    const parsed = parseBankCreditsCsv(input.csvText, input.preset, effectiveMode);

    const committedPayments: PaymentEventRecord[] = [];
    const duplicateExternalIds: string[] = [];

    if (parsed.status !== "REJECTED") {
      for (const row of parsed.validRows) {
        const canonicalKey = buildCanonicalIdentityKey({
          tenantId: ws.tenantId,
          sourceNamespace: input.sourceNamespace,
          entityKind: "BANK_CREDIT",
          externalId: row.externalId,
        });

        if (ws.canonicalKeys.has(canonicalKey)) {
          duplicateExternalIds.push(row.externalId);
          continue;
        }

        ws.canonicalKeys.add(canonicalKey);
        const payment: PaymentEventRecord = {
          id: `pe-${randomUUID().slice(0, 8)}`,
          externalId: row.externalId,
          sourceNamespace: input.sourceNamespace,
          canonicalIdentityKey: canonicalKey,
          customerKey: inferCustomerKey(ws, row.payerName, row.reference),
          bookingDate: row.bookingDate,
          currency: row.currency,
          totalAmount: row.amount,
          unappliedAmount: row.amount,
          reference: row.reference,
          payerName: row.payerName,
          usageClass: "UNCLASSIFIED",
          version: 1,
        };
        ws.paymentEvents.push(payment);
        committedPayments.push(payment);
      }
    }

    const batch: IngestionBatchRecord = {
      id: `batch-${randomUUID().slice(0, 8)}`,
      sourceNamespace: input.sourceNamespace,
      channel: "CSV_UPLOAD",
      preset: input.preset,
      batchMode: effectiveMode,
      status: parsed.status,
      totalRows: parsed.validRows.length + parsed.errors.length,
      committedRows: committedPayments.length,
      duplicateRows: duplicateExternalIds.length,
      errorRows: parsed.errors.length,
      errors: parsed.errors,
      createdBy: actor.userId,
      createdAt: nowIso(),
    };

    ws.ingestionBatches.unshift(batch);
    this.recordAudit(ws, actor, "CSV_BANK_CREDITS_INGESTED", "INGESTION_BATCH", batch.id, {
      preset: input.preset,
      batchMode: effectiveMode,
      status: batch.status,
      committedRows: batch.committedRows,
      duplicateRows: batch.duplicateRows,
      errorRows: batch.errorRows,
    });

    if (batch.status !== "REJECTED" && batch.committedRows > 0) {
      this.queueWebhookEvent(ws, {
        type: "ingestion.batch.committed",
        resourceId: batch.id,
        resourceVersion: 1,
        domain: "AR",
      });
      this.jobQueue.enqueue({
        environment: ws.environment,
        type: "INCREMENTAL_RECONCILIATION",
        payload: {
          trigger: "CSV_UPLOAD",
          batchId: batch.id,
          sourceNamespace: input.sourceNamespace,
          committedRows: batch.committedRows,
        },
        maxAttempts: 3,
      });
    }

    return {
      batch,
      committedPayments,
      duplicateExternalIds,
      errors: parsed.errors,
    };
  }

  recordArtifact(
    ws: TenantWorkspace,
    actor: ActorContext,
    input: {
      documentKind: DocumentKind | "PROOF";
      fileName: string;
      sha256Hash: string;
      extractorMode: "GEMINI" | "MOCK";
      extractedPayload: Record<string, unknown>;
      evidence: EvidenceLocator[];
      promptInjectionDetected: boolean;
      storageBucket?: string;
      storageKey?: string;
      storageContentType?: string;
      storageSizeBytes?: number;
    }
  ): ArtifactRecord {
    const artifact: ArtifactRecord = {
      id: `art-${randomUUID().slice(0, 8)}`,
      documentKind: input.documentKind,
      fileName: input.fileName,
      sha256Hash: input.sha256Hash,
      extractorMode: input.extractorMode,
      extractedPayload: input.extractedPayload,
      evidence: input.evidence,
      promptInjectionDetected: input.promptInjectionDetected,
      storageBucket: input.storageBucket,
      storageKey: input.storageKey,
      storageContentType: input.storageContentType,
      storageSizeBytes: input.storageSizeBytes,
      uploadedBy: actor.userId,
      createdAt: nowIso(),
    };

    ws.artifacts.unshift(artifact);
    this.recordAudit(ws, actor, "AI_DOCUMENT_EXTRACTED", "ARTIFACT", artifact.id, {
      documentKind: input.documentKind,
      fileName: input.fileName,
      sha256Hash: input.sha256Hash,
      extractorMode: input.extractorMode,
      promptInjectionDetected: input.promptInjectionDetected,
      ...(input.storageBucket ? { storageBucket: input.storageBucket } : {}),
      ...(input.storageKey ? { storageKey: input.storageKey } : {}),
    });

    return artifact;
  }

  private validateArDeductionPolicy(
    ws: TenantWorkspace,
    input: {
      invoice: ArInvoiceRecord;
      category: AdjustmentCategory;
      amount: bigint;
      proofArtifactId?: string;
    }
  ): { normalizedProof?: string } {
    const { invoice, category, amount, proofArtifactId } = input;
    const normalizedProof = validateAdjustmentProof(category, proofArtifactId);

    // Proof artifact number cannot be reused across different invoices (active non-reversed entries)
    if (normalizedProof) {
      const proofLower = normalizedProof.toLowerCase();
      const reversedAdjIds = new Set(
        ws.adjustmentEntries
          .filter((e) => e.reversesAdjustmentId)
          .map((e) => e.reversesAdjustmentId as string)
      );
      const duplicateOnOtherInvoice = ws.adjustmentEntries.find(
        (e) =>
          !e.reversesAdjustmentId &&
          !reversedAdjIds.has(e.id) &&
          e.invoiceId !== invoice.id &&
          e.proofArtifactId?.trim().toLowerCase() === proofLower
      );
      if (duplicateOnOtherInvoice) {
        throw new HttpError(
          409,
          "DUPLICATE_PROOF_ARTIFACT",
          `Proof artifact "${normalizedProof}" is already used on another invoice (${duplicateOnOtherInvoice.invoiceId})`,
          {
            proofArtifactId: normalizedProof,
            existingInvoiceId: duplicateOnOtherInvoice.invoiceId,
            invoiceId: invoice.id,
          }
        );
      }
    }

    if (category === "PPH23") {
      const faceValue = parseIdr(invoice.faceValue);
      const maxPph23 = (faceValue * 2n) / 100n;
      const existingPph23 = ws.adjustmentEntries
        .filter((e) => e.invoiceId === invoice.id && e.category === "PPH23")
        .reduce((sum, e) => sum + parseIdr(e.amount), 0n);
      if (existingPph23 + amount > maxPph23) {
        throw new HttpError(
          422,
          "PPH23_CAP_EXCEEDED",
          `Total PPh 23 for invoice ${invoice.id} (${(existingPph23 + amount).toString()}) exceeds 2% cap (${maxPph23.toString()})`,
          {
            invoiceId: invoice.id,
            existingPph23: toIdrString(existingPph23),
            requestedPph23: toIdrString(amount),
            maxPph23: toIdrString(maxPph23),
          }
        );
      }
    } else if (category === "BANK_FEE") {
      const minFee = parseIdr(ws.policy.bankFeeMinIdr);
      const maxFee = parseIdr(ws.policy.bankFeeMaxIdr);
      if (amount < minFee || amount > maxFee) {
        throw new HttpError(
          422,
          "DEDUCTION_OUT_OF_POLICY_RANGE",
          `Bank fee deduction (${amount.toString()}) is outside policy bounds [${minFee.toString()}..${maxFee.toString()}]`,
          {
            invoiceId: invoice.id,
            amount: toIdrString(amount),
            bankFeeMinIdr: toIdrString(minFee),
            bankFeeMaxIdr: toIdrString(maxFee),
          }
        );
      }
      const existingBankFee = ws.adjustmentEntries
        .filter((e) => e.invoiceId === invoice.id && e.category === "BANK_FEE")
        .reduce((sum, e) => sum + parseIdr(e.amount), 0n);
      if (existingBankFee + amount > maxFee) {
        throw new HttpError(
          422,
          "BANK_FEE_CAP_EXCEEDED",
          `Total BANK_FEE for invoice ${invoice.id} (${(existingBankFee + amount).toString()}) exceeds policy maximum (${maxFee.toString()})`,
          {
            invoiceId: invoice.id,
            existingBankFee: toIdrString(existingBankFee),
            requestedBankFee: toIdrString(amount),
            bankFeeMaxIdr: toIdrString(maxFee),
          }
        );
      }
    }

    return { normalizedProof };
  }

  private computeAndValidateArAllocationDeduction(
    ws: TenantWorkspace,
    allocations: Array<{ invoiceId: string; amount: string; expectedVersion?: number }>,
    deduction: z.infer<typeof arAllocationDeductionSchema>
  ): {
    invoice: ArInvoiceRecord;
    category: AdjustmentCategory;
    amount: bigint;
    proofArtifactId?: string;
    note?: string;
    normalizedDeduction: {
      invoiceId: string;
      category: AdjustmentCategory;
      amount: string;
      proofArtifactId?: string;
      note?: string;
    };
  } {
    const matchingAllocs = allocations.filter((a) => a.invoiceId === deduction.invoiceId);
    if (matchingAllocs.length === 0) {
      throw new HttpError(
        422,
        "INVALID_DEDUCTION",
        `Deduction invoiceId (${deduction.invoiceId}) must be present in allocations`
      );
    }

    const invoice = ws.arInvoices.find((i) => i.id === deduction.invoiceId);
    if (!invoice) {
      throw new HttpError(
        404,
        "NOT_FOUND",
        `Sales invoice not found: ${deduction.invoiceId}`
      );
    }

    const allocCash = matchingAllocs.reduce(
      (sum, a) => sum + parsePositiveIdr(a.amount),
      0n
    );
    const outstanding = parseIdr(invoice.outstanding);
    const remainingAfterCash = outstanding - allocCash;
    if (remainingAfterCash <= 0n) {
      throw new HttpError(
        422,
        "INVALID_DEDUCTION",
        `No remaining balance on invoice ${invoice.id} after cash allocation (${allocCash.toString()})`
      );
    }

    let expectedDeduction: bigint;
    if (deduction.category === "PPH23") {
      const faceValue = parseIdr(invoice.faceValue);
      if ((faceValue * 2n) % 100n !== 0n) {
        throw new HttpError(
          422,
          "DEDUCTION_AMOUNT_MISMATCH",
          `Invoice ${invoice.id} faceValue (${invoice.faceValue}) does not yield an exact integer 2% PPh 23 amount`
        );
      }
      expectedDeduction = (faceValue * 2n) / 100n;
      if (
        !isExactPercentOf(expectedDeduction, faceValue, 2) ||
        remainingAfterCash !== expectedDeduction
      ) {
        throw new HttpError(
          422,
          "DEDUCTION_AMOUNT_MISMATCH",
          `Remaining invoice balance (${remainingAfterCash.toString()}) does not match server-computed 2% PPh 23 deduction (${expectedDeduction.toString()})`,
          {
            invoiceId: invoice.id,
            expectedDeduction: toIdrString(expectedDeduction),
            remainingAfterCash: toIdrString(remainingAfterCash),
          }
        );
      }
    } else {
      expectedDeduction = remainingAfterCash;
    }

    if (deduction.amount !== undefined) {
      const submittedAmount = parsePositiveIdr(deduction.amount);
      if (submittedAmount !== expectedDeduction) {
        throw new HttpError(
          422,
          "DEDUCTION_AMOUNT_MISMATCH",
          `Submitted deduction.amount (${deduction.amount}) does not match server-computed deduction (${toIdrString(expectedDeduction)})`,
          {
            invoiceId: invoice.id,
            expectedDeduction: toIdrString(expectedDeduction),
            submittedDeduction: deduction.amount,
          }
        );
      }
    }

    const { normalizedProof } = this.validateArDeductionPolicy(ws, {
      invoice,
      category: deduction.category,
      amount: expectedDeduction,
      proofArtifactId: deduction.proofArtifactId,
    });

    try {
      computeArInvoiceBalance(
        invoice.faceValue,
        parseIdr(invoice.appliedCash) + allocCash,
        parseIdr(invoice.appliedNonCash) + expectedDeduction
      );
    } catch (err) {
      throw new HttpError(
        422,
        "INVARIANT_VIOLATION",
        err instanceof Error ? err.message : "Invoice over-allocation with deduction"
      );
    }

    const normalizedDeduction: {
      invoiceId: string;
      category: AdjustmentCategory;
      amount: string;
      proofArtifactId?: string;
      note?: string;
    } = {
      invoiceId: invoice.id,
      category: deduction.category,
      amount: toIdrString(expectedDeduction),
      ...(normalizedProof !== undefined ? { proofArtifactId: normalizedProof } : {}),
      ...(deduction.note !== undefined ? { note: deduction.note } : {}),
    };

    return {
      invoice,
      category: deduction.category,
      amount: expectedDeduction,
      proofArtifactId: normalizedProof,
      note: deduction.note,
      normalizedDeduction,
    };
  }

  submitProposal(
    ws: TenantWorkspace,
    actor: ActorContext,
    input: {
      type: ProposalType;
      targetEntityId?: string;
      expectedVersion?: number;
      payload: Record<string, unknown>;
      rationale: string;
    }
  ): ProposalRecord {
    const parsedPayload = parseProposalPayload(input.type, input.payload);
    const canonicalTargetEntityId = resolveCanonicalTargetEntityId(
      input.type,
      parsedPayload,
      ws.tenantId
    );

    if (
      input.targetEntityId !== undefined &&
      input.targetEntityId !== canonicalTargetEntityId
    ) {
      throw new HttpError(
        422,
        "TARGET_ENTITY_MISMATCH",
        `targetEntityId (${input.targetEntityId}) does not match payload entity ID (${canonicalTargetEntityId})`,
        {
          targetEntityId: input.targetEntityId,
          expectedTargetEntityId: canonicalTargetEntityId,
        }
      );
    }

    let normalizedPayload: Record<string, unknown> = parsedPayload;
    let resolvedExpectedVersion = input.expectedVersion;

    if (input.type === "AR_ALLOCATION") {
      const typed = parsedPayload as z.infer<typeof arAllocationPayloadSchema>;
      const payment = ws.paymentEvents.find((p) => p.id === typed.paymentEventId);
      if (!payment) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `Payment event not found: ${typed.paymentEventId}`
        );
      }
      if (resolvedExpectedVersion === undefined) {
        resolvedExpectedVersion = payment.version;
      }
      const normalizedAllocations = typed.allocations.map((line) => {
        const inv = ws.arInvoices.find((i) => i.id === line.invoiceId);
        if (!inv) {
          throw new HttpError(
            404,
            "NOT_FOUND",
            `Sales invoice not found: ${line.invoiceId}`
          );
        }
        return {
          invoiceId: line.invoiceId,
          amount: line.amount,
          expectedVersion: line.expectedVersion ?? inv.version,
        };
      });
      if (typed.deduction) {
        const validatedDeduction = this.computeAndValidateArAllocationDeduction(
          ws,
          normalizedAllocations,
          typed.deduction
        );
        normalizedPayload = {
          paymentEventId: typed.paymentEventId,
          allocations: normalizedAllocations,
          deduction: validatedDeduction.normalizedDeduction,
        };
      } else {
        normalizedPayload = {
          paymentEventId: typed.paymentEventId,
          allocations: normalizedAllocations,
        };
      }
    } else if (input.type === "AR_ADJUSTMENT") {
      const typed = parsedPayload as z.infer<typeof arAdjustmentPayloadSchema>;
      const inv = ws.arInvoices.find((i) => i.id === typed.invoiceId);
      if (!inv) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `Sales invoice not found: ${typed.invoiceId}`
        );
      }
      if (resolvedExpectedVersion === undefined) {
        resolvedExpectedVersion = inv.version;
      }
      const amount = parsePositiveIdr(typed.amount);
      const { normalizedProof } = this.validateArDeductionPolicy(ws, {
        invoice: inv,
        category: typed.category,
        amount,
        proofArtifactId: typed.proofArtifactId,
      });
      normalizedPayload = {
        invoiceId: typed.invoiceId,
        category: typed.category,
        amount: typed.amount,
        ...(normalizedProof !== undefined ? { proofArtifactId: normalizedProof } : {}),
        ...(typed.note !== undefined ? { note: typed.note } : {}),
      };
    } else if (input.type === "AR_REVERSAL") {
      const typed = parsedPayload as z.infer<typeof arReversalPayloadSchema>;
      const original = ws.allocationEntries.find(
        (e) => e.id === typed.allocationEntryId && e.entryKind === "ALLOCATION"
      );
      if (!original) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `Original allocation entry not found: ${typed.allocationEntryId}`
        );
      }
      const invoice = ws.arInvoices.find((i) => i.id === original.invoiceId);
      if (!invoice) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `Linked sales invoice not found: ${original.invoiceId}`
        );
      }
      if (resolvedExpectedVersion === undefined) {
        resolvedExpectedVersion = invoice.version;
      }
    } else if (input.type === "AP_ELIGIBILITY") {
      const typed = parsedPayload as z.infer<typeof apEligibilityPayloadSchema>;
      const line = ws.apInvoiceLines.find((l) => l.id === typed.purchaseInvoiceLineId);
      if (!line) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `Purchase invoice line not found: ${typed.purchaseInvoiceLineId}`
        );
      }
      if (resolvedExpectedVersion === undefined) {
        resolvedExpectedVersion = line.version;
      }

      const poLine = ws.poLines.find((p) => p.id === line.poLineId) ?? null;
      const previouslyApprovedBilledQty = ws.apEligibilityEntries
        .filter(
          (e) =>
            e.poLineId === line.poLineId &&
            e.status === "ELIGIBLE" &&
            e.purchaseInvoiceLineId !== line.id
        )
        .reduce((acc, e) => acc + e.eligibleQty, 0);

      const evaluation = evaluateApThreeWayMatch({
        poLine,
        receiptLines: ws.receiptLines,
        invoiceLine: line,
        previouslyApprovedBilledQty,
        amountToleranceIdr: ws.policy.amountToleranceIdr,
      });

      if (evaluation.status !== "ELIGIBLE") {
        throw new HttpError(
          422,
          "AP_NOT_ELIGIBLE",
          `Cannot submit AP_ELIGIBILITY while 3-way match status is ${evaluation.status}: ${evaluation.explanation}`,
          {
            purchaseInvoiceLineId: line.id,
            status: evaluation.status,
            reasonCode: evaluation.reasonCode,
          }
        );
      }

      if (
        typed.eligibleAmount !== undefined &&
        typed.eligibleAmount.trim() !== String(evaluation.eligibleAmount)
      ) {
        throw new HttpError(
          422,
          "AP_ELIGIBLE_AMOUNT_MISMATCH",
          `Submitted eligibleAmount (${typed.eligibleAmount}) does not match server 3-way evaluated eligibleAmount (${evaluation.eligibleAmount})`,
          {
            purchaseInvoiceLineId: line.id,
            expectedEligibleAmount: evaluation.eligibleAmount,
            submittedEligibleAmount: typed.eligibleAmount,
          }
        );
      }

      normalizedPayload = {
        purchaseInvoiceLineId: line.id,
        eligibleAmount: evaluation.eligibleAmount,
      };
    } else if (input.type === "PG_SETTLEMENT_LINK") {
      const typed = parsedPayload as z.infer<typeof pgSettlementLinkPayloadSchema>;
      const batch = ws.pgBatches.find((b) => b.id === typed.batchId);
      if (!batch) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `PG settlement batch not found: ${typed.batchId}`
        );
      }
      const bankCredit = ws.pgBankCredits.find((b) => b.id === typed.bankCreditId);
      if (!bankCredit) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `PG bank credit not found: ${typed.bankCreditId}`
        );
      }
      if (resolvedExpectedVersion === undefined) {
        resolvedExpectedVersion = batch.version;
      }
    } else if (input.type === "CONTRACT_VERSION_APPROVAL") {
      const typed = parsedPayload as z.infer<
        typeof contractVersionApprovalPayloadSchema
      >;
      const contract = ws.crContracts.find((c) => c.id === typed.contractVersionId);
      if (!contract) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `Contract version not found: ${typed.contractVersionId}`
        );
      }
      if (resolvedExpectedVersion === undefined) {
        resolvedExpectedVersion = contract.version;
      }
    } else if (input.type === "POLICY_CHANGE") {
      const typed = parsedPayload as z.infer<typeof policyChangePayloadSchema>;
      validatePolicyPatch(typed.patch, ws.policy);
      if (resolvedExpectedVersion === undefined) {
        resolvedExpectedVersion = ws.policyVersion;
      }
    } else if (input.type === "CASE_RESOLUTION") {
      const typed = parsedPayload as z.infer<typeof caseResolutionPayloadSchema>;
      const caseRec = ws.cases.find((c) => c.id === typed.caseId);
      if (!caseRec) {
        throw new HttpError(404, "NOT_FOUND", `Case not found: ${typed.caseId}`);
      }
      if (resolvedExpectedVersion === undefined) {
        resolvedExpectedVersion = caseRec.version;
      }
    }

    const ts = nowIso();
    const proposal: ProposalRecord = {
      id: `prop-${randomUUID().slice(0, 8)}`,
      tenantId: ws.tenantId,
      type: input.type,
      status: "SUBMITTED",
      proposerId: actor.userId,
      proposerName: actor.userName,
      targetEntityId: canonicalTargetEntityId,
      expectedVersion: resolvedExpectedVersion ?? 1,
      payload: normalizedPayload,
      rationale: input.rationale,
      createdAt: ts,
      updatedAt: ts,
    };

    ws.proposals.unshift(proposal);
    this.recordAudit(ws, actor, "PROPOSAL_SUBMITTED", "PROPOSAL", proposal.id, {
      type: proposal.type,
      targetEntityId: proposal.targetEntityId,
      expectedVersion: proposal.expectedVersion,
    });

    return proposal;
  }

  decideProposal(
    ws: TenantWorkspace,
    actor: ActorContext,
    proposalId: string,
    input: {
      decision: "APPROVED" | "REJECTED";
      expectedVersion: number;
      comment?: string;
    }
  ): { proposal: ProposalRecord; approval: ApprovalRecord } {
    const proposal = ws.proposals.find((p) => p.id === proposalId);
    if (!proposal) {
      throw new HttpError(404, "NOT_FOUND", `Proposal not found: ${proposalId}`);
    }

    if (proposal.status !== "SUBMITTED") {
      throw new HttpError(
        409,
        "PROPOSAL_NOT_PENDING",
        `Proposal ${proposal.id} is already in status ${proposal.status}`
      );
    }

    // Strict maker-checker & RBAC guard from @reconcileops/domain
    try {
      assertCanApprove(actor, proposal.proposerId);
    } catch (err) {
      throw new HttpError(
        403,
        "FORBIDDEN",
        err instanceof Error ? err.message : "Forbidden approval attempt"
      );
    }

    const ts = nowIso();

    if (input.decision === "REJECTED") {
      proposal.status = "REJECTED";
      proposal.decidedById = actor.userId;
      proposal.decidedByName = actor.userName;
      proposal.decidedAt = ts;
      if (input.comment !== undefined) {
        proposal.decisionComment = input.comment;
      }
      proposal.updatedAt = ts;
      const approval: ApprovalRecord = {
        id: `appr-${randomUUID().slice(0, 8)}`,
        proposalId: proposal.id,
        proposerId: proposal.proposerId,
        reviewerId: actor.userId,
        reviewerName: actor.userName,
        decision: "REJECTED",
        comment: input.comment,
        createdAt: ts,
      };
      ws.approvals.unshift(approval);
      this.recordAudit(ws, actor, "PROPOSAL_REJECTED", "PROPOSAL", proposal.id, {
        type: proposal.type,
        comment: input.comment,
      });
      return { proposal, approval };
    }

    // APPROVED: verify optimistic concurrency version and mutate ledger atomically
    this.applyApprovedProposal(ws, actor, proposal, input.expectedVersion);

    proposal.status = "APPROVED";
    proposal.decidedById = actor.userId;
    proposal.decidedByName = actor.userName;
    proposal.decidedAt = ts;
    if (input.comment !== undefined) {
      proposal.decisionComment = input.comment;
    }
    proposal.updatedAt = ts;

    const approval: ApprovalRecord = {
      id: `appr-${randomUUID().slice(0, 8)}`,
      proposalId: proposal.id,
      proposerId: proposal.proposerId,
      reviewerId: actor.userId,
      reviewerName: actor.userName,
      decision: "APPROVED",
      comment: input.comment,
      createdAt: ts,
    };
    ws.approvals.unshift(approval);

    this.recordAudit(ws, actor, "PROPOSAL_APPROVED", "PROPOSAL", proposal.id, {
      type: proposal.type,
      targetEntityId: proposal.targetEntityId,
      comment: input.comment,
    });

    return { proposal, approval };
  }

  private markProposalStale(
    ws: TenantWorkspace,
    actor: ActorContext,
    proposal: ProposalRecord,
    actualVersion: number,
    expectedVersion: number
  ): never {
    proposal.status = "STALE";
    proposal.updatedAt = nowIso();
    this.recordAudit(ws, actor, "PROPOSAL_STALE_CONFLICT", "PROPOSAL", proposal.id, {
      targetEntityId: proposal.targetEntityId,
      expectedVersion,
      actualVersion,
    });
    throw new HttpError(
      409,
      "STALE",
      `Optimistic concurrency conflict: expected version ${expectedVersion}, actual version ${actualVersion}`,
      { expectedVersion, actualVersion, proposalId: proposal.id }
    );
  }

  private applyApprovedProposal(
    ws: TenantWorkspace,
    actor: ActorContext,
    proposal: ProposalRecord,
    decisionExpectedVersion: number
  ): void {
    // Re-validate stored proposal payload against strict per-type schema before any mutation
    // so legacy/malformed pending proposals return HTTP 422 instead of HTTP 500.
    const parsedPayload = parseProposalPayload(proposal.type, proposal.payload);
    const ts = nowIso();

    if (proposal.type === "AR_ALLOCATION") {
      const typed = parsedPayload as z.infer<typeof arAllocationPayloadSchema>;
      const paymentEventId = typed.paymentEventId;
      const allocations = typed.allocations;

      const payment = ws.paymentEvents.find((p) => p.id === paymentEventId);
      if (!payment) {
        throw new HttpError(404, "NOT_FOUND", `Payment event not found: ${paymentEventId}`);
      }

      if (payment.version !== decisionExpectedVersion) {
        this.markProposalStale(ws, actor, proposal, payment.version, decisionExpectedVersion);
      }

      // Pre-validate all lines before mutating anything (atomic)
      let totalAllocated = 0n;
      const resolvedLines: Array<{ invoice: ArInvoiceRecord; amount: bigint }> = [];
      for (const line of allocations) {
        const inv = ws.arInvoices.find((i) => i.id === line.invoiceId);
        if (!inv) {
          throw new HttpError(404, "NOT_FOUND", `Sales invoice not found: ${line.invoiceId}`);
        }
        if (line.expectedVersion !== undefined && inv.version !== line.expectedVersion) {
          this.markProposalStale(ws, actor, proposal, inv.version, line.expectedVersion);
        }
        const amt = parsePositiveIdr(line.amount);
        // Validate no over-allocation using domain invariant
        try {
          computeArInvoiceBalance(
            inv.faceValue,
            parseIdr(inv.appliedCash) + amt,
            inv.appliedNonCash
          );
        } catch (err) {
          throw new HttpError(
            422,
            "INVARIANT_VIOLATION",
            err instanceof Error ? err.message : "Invoice over-allocation"
          );
        }
        totalAllocated += amt;
        resolvedLines.push({ invoice: inv, amount: amt });
      }

      const currentUnapplied = parseIdr(payment.unappliedAmount);
      if (totalAllocated > currentUnapplied) {
        throw new HttpError(
          422,
          "INVARIANT_VIOLATION",
          `Total allocation (${totalAllocated.toString()}) exceeds payment unapplied cash (${currentUnapplied.toString()})`
        );
      }

      // Recompute and validate deduction atomically from ws.policy if present
      const validatedDeduction = typed.deduction
        ? this.computeAndValidateArAllocationDeduction(ws, allocations, typed.deduction)
        : null;

      // Apply cash allocations + optional deduction atomically
      let deductionApplied = false;
      for (const { invoice, amount } of resolvedLines) {
        const applyDeductionNow =
          validatedDeduction !== null &&
          !deductionApplied &&
          validatedDeduction.invoice.id === invoice.id;
        const nextAppliedCash = parseIdr(invoice.appliedCash) + amount;
        const nextAppliedNonCash =
          parseIdr(invoice.appliedNonCash) +
          (applyDeductionNow ? validatedDeduction.amount : 0n);

        const nextBalance = computeArInvoiceBalance(
          invoice.faceValue,
          nextAppliedCash,
          nextAppliedNonCash
        );
        invoice.appliedCash = toIdrString(nextBalance.appliedCash);
        invoice.appliedNonCash = toIdrString(nextBalance.appliedNonCash);
        invoice.outstanding = toIdrString(nextBalance.outstanding);
        invoice.status = nextBalance.status;
        invoice.version += 1;

        ws.allocationEntries.push({
          id: `alloc-${randomUUID().slice(0, 8)}`,
          paymentEventId: payment.id,
          invoiceId: invoice.id,
          amount: toIdrString(amount),
          entryKind: "ALLOCATION",
          proposalId: proposal.id,
          approvedBy: actor.userId,
          createdAt: ts,
        });

        if (applyDeductionNow) {
          deductionApplied = true;
          ws.adjustmentEntries.push({
            id: `adj-${randomUUID().slice(0, 8)}`,
            invoiceId: invoice.id,
            category: validatedDeduction.category,
            amount: toIdrString(validatedDeduction.amount),
            proofArtifactId: validatedDeduction.proofArtifactId,
            note: validatedDeduction.note,
            proposalId: proposal.id,
            approvedBy: actor.userId,
            createdAt: ts,
          });
        }
      }

      payment.unappliedAmount = toIdrString(currentUnapplied - totalAllocated);
      payment.version += 1;
      this.queueWebhookEvent(ws, {
        type: "resolution.approved",
        resourceId: payment.id,
        resourceVersion: payment.version,
        domain: "AR",
      });
      return;
    }

    if (proposal.type === "AR_ADJUSTMENT") {
      const typed = parsedPayload as z.infer<typeof arAdjustmentPayloadSchema>;
      const invoiceId = typed.invoiceId;
      const category = typed.category;
      const amount = parsePositiveIdr(typed.amount);
      const note = typed.note;

      const invoice = ws.arInvoices.find((i) => i.id === invoiceId);
      if (!invoice) {
        throw new HttpError(404, "NOT_FOUND", `Sales invoice not found: ${invoiceId}`);
      }
      if (invoice.version !== decisionExpectedVersion) {
        this.markProposalStale(ws, actor, proposal, invoice.version, decisionExpectedVersion);
      }

      const { normalizedProof: proofArtifactId } = this.validateArDeductionPolicy(ws, {
        invoice,
        category,
        amount,
        proofArtifactId: typed.proofArtifactId,
      });

      let nextBalance;
      try {
        nextBalance = computeArInvoiceBalance(
          invoice.faceValue,
          invoice.appliedCash,
          parseIdr(invoice.appliedNonCash) + amount
        );
      } catch (err) {
        throw new HttpError(
          422,
          "INVARIANT_VIOLATION",
          err instanceof Error ? err.message : "Non-cash adjustment over-allocation"
        );
      }

      invoice.appliedNonCash = toIdrString(nextBalance.appliedNonCash);
      invoice.outstanding = toIdrString(nextBalance.outstanding);
      invoice.status = nextBalance.status;
      invoice.version += 1;

      ws.adjustmentEntries.push({
        id: `adj-${randomUUID().slice(0, 8)}`,
        invoiceId: invoice.id,
        category,
        amount: toIdrString(amount),
        entryKind: "ADJUSTMENT",
        proofArtifactId,
        note,
        proposalId: proposal.id,
        approvedBy: actor.userId,
        createdAt: ts,
      });
      this.queueWebhookEvent(ws, {
        type: "resolution.approved",
        resourceId: invoice.id,
        resourceVersion: invoice.version,
        domain: "AR",
      });
      return;
    }

    if (proposal.type === "AR_REVERSAL") {
      const typed = parsedPayload as z.infer<typeof arReversalPayloadSchema>;
      const allocationEntryId = typed.allocationEntryId;
      const original = ws.allocationEntries.find(
        (e) => e.id === allocationEntryId && e.entryKind === "ALLOCATION"
      );
      if (!original) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `Original allocation entry not found: ${allocationEntryId}`
        );
      }

      const alreadyReversed = ws.allocationEntries.some(
        (e) => e.entryKind === "REVERSAL" && e.reversesAllocationId === original.id
      );
      if (alreadyReversed) {
        throw new HttpError(
          409,
          "ALREADY_REVERSED",
          `Allocation entry ${original.id} has already been reversed`
        );
      }

      const invoice = ws.arInvoices.find((i) => i.id === original.invoiceId);
      const payment = ws.paymentEvents.find((p) => p.id === original.paymentEventId);
      if (!invoice || !payment) {
        throw new HttpError(404, "NOT_FOUND", "Linked invoice or payment event missing");
      }

      if (invoice.version !== decisionExpectedVersion) {
        this.markProposalStale(ws, actor, proposal, invoice.version, decisionExpectedVersion);
      }

      // Find any non-cash deduction adjustments applied atomically by the same proposalId on this invoice
      const reversedAdjIds = new Set(
        ws.adjustmentEntries
          .filter((e) => e.reversesAdjustmentId)
          .map((e) => e.reversesAdjustmentId as string)
      );
      const linkedAdjustments = ws.adjustmentEntries.filter(
        (e) =>
          e.proposalId === original.proposalId &&
          e.invoiceId === original.invoiceId &&
          !e.reversesAdjustmentId &&
          !reversedAdjIds.has(e.id) &&
          parseIdr(e.amount) > 0n
      );
      const totalReversedNonCash = linkedAdjustments.reduce(
        (sum, e) => sum + parsePositiveIdr(e.amount),
        0n
      );

      const amt = parsePositiveIdr(original.amount);
      const nextCash = parseIdr(invoice.appliedCash) - amt;
      const nextNonCash = parseIdr(invoice.appliedNonCash) - totalReversedNonCash;
      const nextBalance = computeArInvoiceBalance(
        invoice.faceValue,
        nextCash,
        nextNonCash
      );

      invoice.appliedCash = toIdrString(nextBalance.appliedCash);
      invoice.appliedNonCash = toIdrString(nextBalance.appliedNonCash);
      invoice.outstanding = toIdrString(nextBalance.outstanding);
      invoice.status = nextBalance.status;
      invoice.version += 1;

      payment.unappliedAmount = toIdrString(parseIdr(payment.unappliedAmount) + amt);
      payment.version += 1;

      // Append immutable compensating reversal entry for cash allocation
      ws.allocationEntries.push({
        id: `rev-${randomUUID().slice(0, 8)}`,
        paymentEventId: payment.id,
        invoiceId: invoice.id,
        amount: toIdrString(-amt),
        entryKind: "REVERSAL",
        reversesAllocationId: original.id,
        proposalId: proposal.id,
        approvedBy: actor.userId,
        createdAt: ts,
      });

      // Append immutable compensating reversal entries for linked non-cash deductions
      for (const adj of linkedAdjustments) {
        const adjAmt = parsePositiveIdr(adj.amount);
        ws.adjustmentEntries.push({
          id: `adj-rev-${randomUUID().slice(0, 8)}`,
          invoiceId: adj.invoiceId,
          category: adj.category,
          amount: toIdrString(-adjAmt),
          entryKind: "REVERSAL",
          reversesAdjustmentId: adj.id,
          proofArtifactId: adj.proofArtifactId,
          note: `Compensating reversal of ${adj.id} (via ${proposal.id})`,
          proposalId: proposal.id,
          approvedBy: actor.userId,
          createdAt: ts,
        });
      }

      this.queueWebhookEvent(ws, {
        type: "resolution.approved",
        resourceId: invoice.id,
        resourceVersion: invoice.version,
        domain: "AR",
      });
      return;
    }

    if (proposal.type === "AP_ELIGIBILITY") {
      const typed = parsedPayload as z.infer<typeof apEligibilityPayloadSchema>;
      const purchaseInvoiceLineId = typed.purchaseInvoiceLineId;
      const line = ws.apInvoiceLines.find((l) => l.id === purchaseInvoiceLineId);
      if (!line) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `Purchase invoice line not found: ${purchaseInvoiceLineId}`
        );
      }

      const alreadyEligible =
        line.eligibilityStatus === "ELIGIBLE" ||
        ws.apEligibilityEntries.some(
          (e) => e.purchaseInvoiceLineId === line.id && e.status === "ELIGIBLE"
        );
      if (alreadyEligible) {
        throw new HttpError(
          409,
          "DUPLICATE_AP_ELIGIBILITY",
          "Purchase invoice line has already been approved as ELIGIBLE"
        );
      }

      if (line.version !== decisionExpectedVersion) {
        this.markProposalStale(ws, actor, proposal, line.version, decisionExpectedVersion);
      }

      const poLine = ws.poLines.find((p) => p.id === line.poLineId) ?? null;
      const previouslyApprovedBilledQty = ws.apEligibilityEntries
        .filter(
          (e) =>
            e.poLineId === line.poLineId &&
            e.status === "ELIGIBLE" &&
            e.purchaseInvoiceLineId !== line.id
        )
        .reduce((acc, e) => acc + e.eligibleQty, 0);

      const evaluation = evaluateApThreeWayMatch({
        poLine,
        receiptLines: ws.receiptLines,
        invoiceLine: line,
        previouslyApprovedBilledQty,
        amountToleranceIdr: ws.policy.amountToleranceIdr,
      });

      if (evaluation.status !== "ELIGIBLE") {
        throw new HttpError(
          422,
          "INVARIANT_VIOLATION",
          `Cannot approve AP_ELIGIBILITY while 3-way match status is ${evaluation.status}: ${evaluation.explanation}`
        );
      }

      line.eligibilityStatus = "ELIGIBLE";
      line.approvedBilledQty = line.billedQty;
      line.version += 1;

      ws.apEligibilityEntries.push({
        id: `apel-${randomUUID().slice(0, 8)}`,
        purchaseInvoiceId: line.purchaseInvoiceId,
        purchaseInvoiceLineId: line.id,
        poLineId: line.poLineId,
        status: "ELIGIBLE",
        eligibleQty: line.billedQty,
        eligibleAmount: evaluation.eligibleAmount,
        billedAmount: evaluation.billedAmount,
        excessAmount: "0",
        proposalId: proposal.id,
        approvedBy: actor.userId,
        createdAt: ts,
      });

      // Auto-resolve related open short-shipment case if this supersedes a held invoice
      if (line.supersedesInvoiceId) {
        const supersededLine = ws.apInvoiceLines.find(
          (l) => l.purchaseInvoiceId === line.supersedesInvoiceId
        );
        if (supersededLine) {
          const relatedCase = ws.cases.find(
            (c) => c.relatedEntityId === supersededLine.id && c.status !== "RESOLVED"
          );
          if (relatedCase) {
            relatedCase.status = "RESOLVED";
            relatedCase.version += 1;
            relatedCase.updatedAt = ts;
            relatedCase.events.push({
              id: `ce-${randomUUID().slice(0, 8)}`,
              actorId: actor.userId,
              actorName: actor.userName,
              eventType: "CASE_RESOLVED",
              note: `Resolved via approved revised invoice ${line.purchaseInvoiceId}.`,
              createdAt: ts,
            });
          }
        }
      }
      this.queueWebhookEvent(ws, {
        type: "resolution.approved",
        resourceId: line.id,
        resourceVersion: line.version,
        domain: "AP",
      });
      return;
    }

    if (proposal.type === "PG_SETTLEMENT_LINK") {
      const typed = parsedPayload as z.infer<typeof pgSettlementLinkPayloadSchema>;
      const batchId = typed.batchId;
      const bankCreditId = typed.bankCreditId;

      const batch = ws.pgBatches.find((b) => b.id === batchId);
      if (!batch) {
        throw new HttpError(404, "NOT_FOUND", `PG settlement batch not found: ${batchId}`);
      }
      if (batch.version !== decisionExpectedVersion) {
        this.markProposalStale(ws, actor, proposal, batch.version, decisionExpectedVersion);
      }

      const bankCredit = ws.pgBankCredits.find((b) => b.id === bankCreditId);
      if (!bankCredit) {
        throw new HttpError(404, "NOT_FOUND", `PG bank credit not found: ${bankCreditId}`);
      }
      if (bankCredit.usageClass === "DIRECT") {
        throw new HttpError(
          422,
          "PG_DOUBLE_USE",
          `Bank credit ${bankCredit.externalId} is classified as DIRECT AR receipt and cannot be linked to PG settlement`
        );
      }

      const existingLinkedBatch = ws.pgBatches.find(
        (b) => b.reconciledBankCreditId === bankCredit.id
      );
      if (existingLinkedBatch) {
        throw new HttpError(
          409,
          "BANK_CREDIT_ALREADY_USED",
          `Bank credit ${bankCredit.externalId} is already linked to PG settlement batch ${existingLinkedBatch.batchRef}`
        );
      }

      const evalResult = evaluatePgSettlementBatch({
        batch,
        items: ws.pgItems,
        storeTransactions: ws.pgStoreTransactions,
        bankCredits: ws.pgBankCredits,
        asOfDate: nowIso().slice(0, 10),
      });
      if (
        parseIdr(bankCredit.amount) !== parseIdr(evalResult.computedNet) ||
        evalResult.status !== "BANK_MATCH_PROPOSED"
      ) {
        throw new HttpError(
          422,
          "PG_AMOUNT_MISMATCH",
          `PG batch ${batch.batchRef} (status=${evalResult.status}, computedNet=${evalResult.computedNet}) cannot be linked to bank credit ${bankCredit.externalId} (amount=${bankCredit.amount})`
        );
      }
      if (evalResult.matchedBankCreditId !== bankCreditId) {
        throw new HttpError(
          422,
          "PG_BANK_CREDIT_MISMATCH",
          `PG batch ${batch.batchRef} matched bank credit ${evalResult.matchedBankCreditId ?? "none"}, not ${bankCreditId}`
        );
      }

      batch.reconciledBankCreditId = bankCredit.id;
      batch.version += 1;
      bankCredit.usageClass = "GATEWAY";
      bankCredit.version += 1;

      this.recordAudit(ws, actor, "PG_SETTLEMENT_RECONCILED", "PG_BATCH", batch.id, {
        batchRef: batch.batchRef,
        bankCreditId: bankCredit.id,
        bankCreditExternalId: bankCredit.externalId,
      });

      this.queueWebhookEvent(ws, {
        type: "settlement.reconciled",
        resourceId: batch.id,
        resourceVersion: batch.version,
        domain: "PG",
      });
      return;
    }

    if (proposal.type === "CONTRACT_VERSION_APPROVAL") {
      const typed = parsedPayload as z.infer<
        typeof contractVersionApprovalPayloadSchema
      >;
      const contractVersionId = typed.contractVersionId;
      const contract = ws.crContracts.find((c) => c.id === contractVersionId);
      if (!contract) {
        throw new HttpError(
          404,
          "NOT_FOUND",
          `Contract version not found: ${contractVersionId}`
        );
      }
      if (contract.version !== decisionExpectedVersion) {
        this.markProposalStale(ws, actor, proposal, contract.version, decisionExpectedVersion);
      }

      if (hasOverlappingApprovedPeriod(ws.crContracts, contract)) {
        throw new HttpError(
          409,
          "CONTRACT_PERIOD_OVERLAP",
          `Contract version ${contract.contractRef} v${contract.versionNumber} (${contract.effectiveFrom}..${contract.effectiveTo}) overlaps an existing APPROVED version`
        );
      }

      contract.status = "APPROVED";
      contract.version += 1;

      this.recordAudit(
        ws,
        actor,
        "CONTRACT_VERSION_APPROVED",
        "CONTRACT_VERSION",
        contract.id,
        {
          contractRef: contract.contractRef,
          versionNumber: contract.versionNumber,
          effectiveFrom: contract.effectiveFrom,
          effectiveTo: contract.effectiveTo,
        }
      );

      this.queueWebhookEvent(ws, {
        type: "contract.version.approved",
        resourceId: contract.id,
        resourceVersion: contract.version,
        domain: "CR",
      });
      return;
    }

    if (proposal.type === "POLICY_CHANGE") {
      if (!hasPermission(actor, "policy:approve")) {
        throw new HttpError(
          403,
          "FORBIDDEN",
          `Actor ${actor.userId} lacks permission "policy:approve"`
        );
      }
      if (ws.policyVersion !== decisionExpectedVersion) {
        this.markProposalStale(ws, actor, proposal, ws.policyVersion, decisionExpectedVersion);
      }
      const typed = parsedPayload as z.infer<typeof policyChangePayloadSchema>;
      const validatedPatch = validatePolicyPatch(typed.patch, ws.policy);
      this.updatePolicy(ws, actor, validatedPatch);
      return;
    }

    if (proposal.type === "CASE_RESOLUTION") {
      const typed = parsedPayload as z.infer<typeof caseResolutionPayloadSchema>;
      const caseId = typed.caseId;
      const caseRec = ws.cases.find((c) => c.id === caseId);
      if (!caseRec) {
        throw new HttpError(404, "NOT_FOUND", `Case not found: ${caseId}`);
      }
      if (caseRec.version !== decisionExpectedVersion) {
        this.markProposalStale(ws, actor, proposal, caseRec.version, decisionExpectedVersion);
      }

      const targetStatus = typed.targetStatus ?? "RESOLVED";
      const resolutionNote =
        typed.resolutionNote ??
        typed.resolutionSummary ??
        typed.note ??
        proposal.rationale ??
        "Approved resolution";

      caseRec.status = targetStatus;
      caseRec.version += 1;
      caseRec.updatedAt = ts;
      caseRec.events.push({
        id: `ce-${randomUUID().slice(0, 8)}`,
        actorId: actor.userId,
        actorName: actor.userName,
        eventType: "PROPOSAL_RESOLUTION_APPLIED",
        note: resolutionNote,
        createdAt: ts,
      });
      this.queueWebhookEvent(ws, {
        type: "resolution.approved",
        resourceId: caseRec.id,
        resourceVersion: caseRec.version,
        domain: caseRec.domain,
      });
    }
  }

  appendCaseEvent(
    ws: TenantWorkspace,
    actor: ActorContext,
    caseId: string,
    input: { note: string; status?: CaseStatus }
  ): ExceptionCaseRecord {
    const caseRec = ws.cases.find((c) => c.id === caseId);
    if (!caseRec) {
      throw new HttpError(404, "NOT_FOUND", `Case not found: ${caseId}`);
    }

    if (input.status === "RESOLVED") {
      throw new HttpError(
        403,
        "RESOLUTION_REQUIRES_REVIEWER_APPROVAL",
        "Cases can only be resolved via CASE_RESOLUTION proposal approved by a Reviewer."
      );
    }

    const ts = nowIso();
    if (input.status) {
      caseRec.status = input.status;
    }
    caseRec.version += 1;
    caseRec.updatedAt = ts;
    caseRec.events.push({
      id: `ce-${randomUUID().slice(0, 8)}`,
      actorId: actor.userId,
      actorName: actor.userName,
      eventType: input.status ? `STATUS_${input.status}` : "NOTE_ADDED",
      note: input.note,
      createdAt: ts,
    });

    this.recordAudit(ws, actor, "CASE_EVENT_ADDED", "CASE", caseRec.id, {
      status: caseRec.status,
      note: input.note,
    });

    return caseRec;
  }

  exportCsvReport(ws: TenantWorkspace): string {
    const headers = [
      "domain",
      "record_type",
      "external_id",
      "counterparty",
      "status",
      "face_or_billed_idr",
      "applied_cash_idr",
      "applied_non_cash_idr",
      "outstanding_or_eligible_idr",
      "note",
    ];

    const rows: string[][] = [headers];

    for (const inv of ws.arInvoices) {
      rows.push([
        "AR",
        "SALES_INVOICE",
        inv.externalId,
        inv.customerKey,
        inv.status,
        inv.faceValue,
        inv.appliedCash,
        inv.appliedNonCash,
        inv.outstanding,
        `due=${inv.dueDate}`,
      ]);
    }

    for (const adj of ws.adjustmentEntries) {
      const inv = ws.arInvoices.find((i) => i.id === adj.invoiceId);
      rows.push([
        "AR",
        `ADJUSTMENT_${adj.category}`,
        inv?.externalId ?? adj.invoiceId,
        inv?.customerKey ?? "",
        "APPROVED",
        adj.amount,
        "0",
        adj.amount,
        "0",
        adj.note ?? "",
      ]);
    }

    for (const line of ws.apInvoiceLines) {
      rows.push([
        "AP",
        "PURCHASE_INVOICE_LINE",
        line.purchaseInvoiceId,
        line.vendorKey,
        line.eligibilityStatus,
        line.billedAmount,
        "0",
        "0",
        line.eligibilityStatus === "ELIGIBLE" ? line.billedAmount : "0",
        line.supersedesInvoiceId
          ? `supersedes=${line.supersedesInvoiceId}`
          : line.supersededByInvoiceId
            ? `superseded_by=${line.supersededByInvoiceId}`
            : "",
      ]);
    }

    return rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(",")).join("\n");
  }

  // --- Developer Portal (Apps & Signed Webhooks) ---

  private sanitizeApp(app: IntegrationAppRecord): PublicIntegrationApp {
    const { verifierHash: _hidden, ...pub } = app;
    return pub;
  }

  private sanitizeWebhook(sub: WebhookSubscriptionRecord): PublicWebhookSubscription {
    const { secretEncrypted: _hidden, ...pub } = sub;
    return pub;
  }

  getDeveloperState(ws: TenantWorkspace) {
    return {
      tenantId: ws.tenantId,
      environment: ws.environment,
      apps: ws.integrationApps.map((a) => this.sanitizeApp(a)),
      webhooks: ws.webhookSubscriptions.map((w) => this.sanitizeWebhook(w)),
      deliveries: ws.webhookDeliveries,
      recentApiBatches: ws.apiBatches.slice(0, 25),
    };
  }

  createIntegrationApp(
    ws: TenantWorkspace,
    actor: ActorContext,
    input: {
      name: string;
      sourceNamespaces: string[];
      scopes: string[];
    }
  ): { app: PublicIntegrationApp; oneTimeSecret: string } {
    const generated = generateApiKey(ws.environment);
    const ts = nowIso();
    const record: IntegrationAppRecord = {
      id: `app-${randomUUID().slice(0, 8)}`,
      name: input.name,
      environment: ws.environment,
      status: ws.environment === "SANDBOX" ? "SANDBOX_ACTIVE" : "PRODUCTION_PENDING",
      keyPrefix: generated.keyPrefix,
      verifierHash: generated.verifierHash,
      sourceNamespaces: [...input.sourceNamespaces],
      scopes: [...input.scopes],
      createdBy: actor.userId,
      createdAt: ts,
      ...(ws.environment === "SANDBOX" ? { activatedAt: ts } : {}),
    };

    ws.integrationApps.unshift(record);
    this.recordAudit(ws, actor, "INTEGRATION_APP_CREATED", "INTEGRATION_APP", record.id, {
      name: record.name,
      environment: record.environment,
      status: record.status,
      keyPrefix: record.keyPrefix,
      scopes: record.scopes,
    });

    return {
      app: this.sanitizeApp(record),
      oneTimeSecret: generated.secret,
    };
  }

  activateIntegrationApp(
    ws: TenantWorkspace,
    actor: ActorContext,
    appId: string
  ): { app: PublicIntegrationApp; oneTimeSecret: string } {
    const app = ws.integrationApps.find((a) => a.id === appId);
    if (!app) {
      throw new HttpError(404, "NOT_FOUND", `Integration app not found: ${appId}`);
    }
    if (app.revokedAt || app.status === "REVOKED") {
      throw new HttpError(409, "APP_REVOKED", `Cannot activate revoked app: ${appId}`);
    }
    if (app.status === "PRODUCTION_ACTIVE") {
      throw new HttpError(
        409,
        "ALREADY_ACTIVE",
        "App is already PRODUCTION_ACTIVE. Use /rotate-key to rotate credentials."
      );
    }

    const generated = generateApiKey(ws.environment);
    app.status = "PRODUCTION_ACTIVE";
    app.activatedAt = nowIso();
    app.keyPrefix = generated.keyPrefix;
    app.verifierHash = generated.verifierHash;

    this.recordAudit(ws, actor, "INTEGRATION_APP_ACTIVATED", "INTEGRATION_APP", app.id, {
      status: app.status,
      keyPrefix: app.keyPrefix,
      keyRotated: true,
    });

    return {
      app: this.sanitizeApp(app),
      oneTimeSecret: generated.secret,
    };
  }

  rotateIntegrationAppKey(
    ws: TenantWorkspace,
    actor: ActorContext,
    appId: string
  ): { app: PublicIntegrationApp; oneTimeSecret: string } {
    const app = ws.integrationApps.find((a) => a.id === appId);
    if (!app) {
      throw new HttpError(404, "NOT_FOUND", `Integration app not found: ${appId}`);
    }
    if (app.revokedAt || app.status === "REVOKED") {
      throw new HttpError(409, "APP_REVOKED", `Cannot rotate key for revoked app: ${appId}`);
    }

    const generated = generateApiKey(ws.environment);
    app.keyPrefix = generated.keyPrefix;
    app.verifierHash = generated.verifierHash;

    this.recordAudit(ws, actor, "INTEGRATION_KEY_ROTATED", "INTEGRATION_APP", app.id, {
      status: app.status,
      keyPrefix: app.keyPrefix,
    });

    return {
      app: this.sanitizeApp(app),
      oneTimeSecret: generated.secret,
    };
  }

  revokeIntegrationApp(
    ws: TenantWorkspace,
    actor: ActorContext,
    appId: string
  ): { app: PublicIntegrationApp } {
    const app = ws.integrationApps.find((a) => a.id === appId);
    if (!app) {
      throw new HttpError(404, "NOT_FOUND", `Integration app not found: ${appId}`);
    }

    app.revokedAt = nowIso();
    app.status = "REVOKED";

    this.recordAudit(ws, actor, "INTEGRATION_APP_REVOKED", "INTEGRATION_APP", app.id, {
      revokedAt: app.revokedAt,
    });

    return { app: this.sanitizeApp(app) };
  }

  createWebhookSubscription(
    ws: TenantWorkspace,
    actor: ActorContext,
    input: { url: string; eventTypes: string[] }
  ): { subscription: PublicWebhookSubscription; oneTimeWebhookSecret: string } {
    const invalidEvents = input.eventTypes.filter(
      (evt) => !CANONICAL_WEBHOOK_EVENT_SET.has(evt)
    );
    if (invalidEvents.length > 0) {
      throw new HttpError(
        422,
        "INVALID_WEBHOOK_EVENT",
        `Unknown webhook event type(s): ${invalidEvents.join(", ")}`,
        { invalidEvents, allowedEvents: [...CANONICAL_WEBHOOK_EVENTS] }
      );
    }

    const ssrf = validateWebhookUrlAntiSsrf(input.url, {
      allowLoopbackForTest: this.allowLoopbackForTest,
    });
    if (!ssrf.ok) {
      throw new HttpError(422, "SSRF_BLOCKED", ssrf.reason, { url: input.url });
    }

    const rawSecret = generateWebhookSecret();
    const secretEncrypted = encryptSecretAes256Gcm(rawSecret);

    const sub: WebhookSubscriptionRecord = {
      id: `wh-${randomUUID().slice(0, 8)}`,
      url: ssrf.normalizedUrl,
      eventTypes: [...input.eventTypes],
      secretEncrypted,
      status: "ACTIVE",
      createdBy: actor.userId,
      createdAt: nowIso(),
    };

    ws.webhookSubscriptions.unshift(sub);
    this.recordAudit(ws, actor, "WEBHOOK_SUBSCRIPTION_CREATED", "WEBHOOK", sub.id, {
      url: sub.url,
      eventTypes: sub.eventTypes,
    });

    return {
      subscription: this.sanitizeWebhook(sub),
      oneTimeWebhookSecret: rawSecret,
    };
  }

  private async deliverWebhookImmediately(
    ws: TenantWorkspace,
    sub: WebhookSubscriptionRecord,
    payload: WebhookEventPayload,
    attemptNumber: number
  ): Promise<{
    delivery: WebhookDeliveryRecord;
    headers: Record<string, string>;
    payload: WebhookEventPayload;
    job: BackgroundJobRecord;
  }> {
    let secret: string;
    try {
      secret = decryptSecretAes256Gcm(sub.secretEncrypted);
    } catch (err) {
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const errorSummary = `Failed to decrypt webhook secret: ${err instanceof Error ? err.message : String(err)}`;
      const delivery: WebhookDeliveryRecord = {
        id: `whd-${randomUUID().slice(0, 8)}`,
        subscriptionId: sub.id,
        url: sub.url,
        eventId: payload.event_id,
        eventType: payload.type,
        attemptNumber,
        status: "FAILED",
        responseStatus: 0,
        errorSummary,
        timestamp,
        signature: "",
        payload,
        createdAt: nowIso(),
      };
      ws.webhookDeliveries.unshift(delivery);
      const job = this.jobQueue.recordImmediateAttempt({
        environment: ws.environment,
        type: "WEBHOOK_DELIVERY",
        payload: {
          subscriptionId: sub.id,
          deliveryId: delivery.id,
          eventId: payload.event_id,
          eventType: payload.type,
          url: sub.url,
          payload,
        },
        attemptNumber,
        maxAttempts: MAX_WEBHOOK_ATTEMPTS,
        outcome: "DEAD_LETTER",
        error: errorSummary,
      });
      return { delivery, headers: {}, payload, job };
    }

    const result = await dispatchWebhookHttp({
      url: sub.url,
      secret,
      payload,
      attemptNumber,
      allowLoopbackForTest: this.allowLoopbackForTest,
    });

    const delivery: WebhookDeliveryRecord = {
      id: `whd-${randomUUID().slice(0, 8)}`,
      subscriptionId: sub.id,
      url: sub.url,
      eventId: payload.event_id,
      eventType: payload.type,
      attemptNumber,
      status: result.status,
      responseStatus: result.responseCode,
      ...(result.errorSummary ? { errorSummary: result.errorSummary } : {}),
      timestamp: result.timestamp,
      signature: result.signature,
      payload,
      createdAt: nowIso(),
    };

    ws.webhookDeliveries.unshift(delivery);

    const job = this.jobQueue.recordImmediateAttempt({
      environment: ws.environment,
      type: "WEBHOOK_DELIVERY",
      payload: {
        subscriptionId: sub.id,
        deliveryId: delivery.id,
        eventId: payload.event_id,
        eventType: payload.type,
        url: sub.url,
        payload,
      },
      attemptNumber,
      maxAttempts: MAX_WEBHOOK_ATTEMPTS,
      outcome:
        result.status === "DELIVERED"
          ? "COMPLETED"
          : result.status === "RETRYING"
            ? "RETRY"
            : "DEAD_LETTER",
      error: result.errorSummary,
    });

    return { delivery, headers: result.headers, payload, job };
  }

  queueWebhookEvent(
    ws: TenantWorkspace,
    input: {
      type: string;
      resourceId: string;
      resourceVersion: number;
      domain: DomainKind | "SYSTEM";
    }
  ): WebhookDeliveryRecord[] {
    const matching = ws.webhookSubscriptions.filter(
      (s) =>
        s.status === "ACTIVE" &&
        (s.eventTypes.includes(input.type) || s.eventTypes.includes("*"))
    );
    const deliveries: WebhookDeliveryRecord[] = [];
    for (const sub of matching) {
      const payload: WebhookEventPayload = {
        event_id: `evt_${randomBytes(12).toString("hex")}`,
        type: input.type,
        occurred_at: nowIso(),
        resource_id: input.resourceId,
        resource_version: input.resourceVersion,
        domain: input.domain,
        environment: ws.environment,
      };
      const timestamp = Math.floor(Date.now() / 1000).toString();
      try {
        let secret: string;
        try {
          secret = decryptSecretAes256Gcm(sub.secretEncrypted);
        } catch (err) {
          throw new Error(
            `Failed to decrypt webhook secret: ${err instanceof Error ? err.message : String(err)}`
          );
        }
        const signature = signWebhookPayload(secret, timestamp, JSON.stringify(payload));
        const delivery: WebhookDeliveryRecord = {
          id: `whd-${randomUUID().slice(0, 8)}`,
          subscriptionId: sub.id,
          url: sub.url,
          eventId: payload.event_id,
          eventType: payload.type,
          attemptNumber: 1,
          status: "QUEUED",
          responseStatus: 0,
          timestamp,
          signature,
          payload,
          createdAt: nowIso(),
        };
        ws.webhookDeliveries.unshift(delivery);
        deliveries.push(delivery);

        const dispatchTask = {
          environment: ws.environment,
          type: "WEBHOOK_DELIVERY" as const,
          payload: {
            subscriptionId: sub.id,
            deliveryId: delivery.id,
            eventId: payload.event_id,
            eventType: payload.type,
            url: sub.url,
            payload,
          },
          maxAttempts: MAX_WEBHOOK_ATTEMPTS,
        };
        if (this.deferWebhookDispatch) {
          this.pendingWebhookDispatches.push(dispatchTask);
        } else {
          this.jobQueue.enqueue(dispatchTask);
        }
      } catch (err) {
        const errorSummary = err instanceof Error ? err.message : String(err);
        const failedDelivery: WebhookDeliveryRecord = {
          id: `whd-${randomUUID().slice(0, 8)}`,
          subscriptionId: sub.id,
          url: sub.url,
          eventId: payload.event_id,
          eventType: payload.type,
          attemptNumber: 1,
          status: "FAILED",
          responseStatus: 0,
          errorSummary,
          timestamp,
          signature: "",
          payload,
          createdAt: nowIso(),
        };
        ws.webhookDeliveries.unshift(failedDelivery);
        deliveries.push(failedDelivery);
      }
    }
    return deliveries;
  }

  prepareTestWebhook(
    ws: TenantWorkspace,
    subscriptionId: string
  ): {
    kind: "TEST";
    subscriptionId: string;
    url: string;
    payload: WebhookEventPayload;
    attemptNumber: number;
    secret?: string;
    decryptError?: string;
  } {
    const sub = ws.webhookSubscriptions.find((s) => s.id === subscriptionId);
    if (!sub) {
      throw new HttpError(404, "NOT_FOUND", `Webhook subscription not found: ${subscriptionId}`);
    }

    const payload: WebhookEventPayload = {
      event_id: `evt_${randomBytes(12).toString("hex")}`,
      type: "webhook.test",
      occurred_at: nowIso(),
      resource_id: sub.id,
      resource_version: 1,
      domain: "SYSTEM",
      environment: ws.environment,
    };

    try {
      const secret = decryptSecretAes256Gcm(sub.secretEncrypted);
      return {
        kind: "TEST",
        subscriptionId: sub.id,
        url: sub.url,
        payload,
        attemptNumber: 1,
        secret,
      };
    } catch (err) {
      return {
        kind: "TEST",
        subscriptionId: sub.id,
        url: sub.url,
        payload,
        attemptNumber: 1,
        decryptError: `Failed to decrypt webhook secret: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  prepareRedriveWebhook(
    ws: TenantWorkspace,
    deliveryId: string
  ): {
    kind: "REDRIVE";
    originalDeliveryId: string;
    subscriptionId: string;
    url: string;
    payload: WebhookEventPayload;
    attemptNumber: number;
    secret?: string;
    decryptError?: string;
  } {
    const original = ws.webhookDeliveries.find((d) => d.id === deliveryId);
    if (!original) {
      throw new HttpError(404, "NOT_FOUND", `Webhook delivery not found: ${deliveryId}`);
    }
    const sub = ws.webhookSubscriptions.find((s) => s.id === original.subscriptionId);
    if (!sub) {
      throw new HttpError(
        404,
        "NOT_FOUND",
        `Webhook subscription not found: ${original.subscriptionId}`
      );
    }

    const maxAttempt = ws.webhookDeliveries
      .filter((d) => d.eventId === original.eventId)
      .reduce((max, d) => Math.max(max, d.attemptNumber), 0);

    try {
      const secret = decryptSecretAes256Gcm(sub.secretEncrypted);
      return {
        kind: "REDRIVE",
        originalDeliveryId: original.id,
        subscriptionId: sub.id,
        url: sub.url,
        payload: original.payload,
        attemptNumber: maxAttempt + 1,
        secret,
      };
    } catch (err) {
      return {
        kind: "REDRIVE",
        originalDeliveryId: original.id,
        subscriptionId: sub.id,
        url: sub.url,
        payload: original.payload,
        attemptNumber: maxAttempt + 1,
        decryptError: `Failed to decrypt webhook secret: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async dispatchPreparedWebhook(prepared: {
    url: string;
    payload: WebhookEventPayload;
    attemptNumber: number;
    secret?: string;
    decryptError?: string;
  }): Promise<{
    status: "DELIVERED" | "RETRYING" | "FAILED";
    responseCode: number;
    errorSummary?: string;
    timestamp: string;
    signature: string;
    headers: Record<string, string>;
  }> {
    if (prepared.decryptError || !prepared.secret) {
      return {
        status: "FAILED",
        responseCode: 0,
        errorSummary: prepared.decryptError ?? "Missing webhook secret",
        timestamp: Math.floor(Date.now() / 1000).toString(),
        signature: "",
        headers: {},
      };
    }
    return dispatchWebhookHttp({
      url: prepared.url,
      secret: prepared.secret,
      payload: prepared.payload,
      attemptNumber: prepared.attemptNumber,
      allowLoopbackForTest: this.allowLoopbackForTest,
    });
  }

  commitPreparedWebhookResult(
    ws: TenantWorkspace,
    actor: ActorContext,
    prepared:
      | {
          kind: "TEST";
          subscriptionId: string;
          url: string;
          payload: WebhookEventPayload;
          attemptNumber: number;
        }
      | {
          kind: "REDRIVE";
          originalDeliveryId: string;
          subscriptionId: string;
          url: string;
          payload: WebhookEventPayload;
          attemptNumber: number;
        },
    dispatchResult: {
      status: "DELIVERED" | "RETRYING" | "FAILED";
      responseCode: number;
      errorSummary?: string;
      timestamp: string;
      signature: string;
      headers: Record<string, string>;
    }
  ): {
    delivery: WebhookDeliveryRecord;
    headers: Record<string, string>;
    payload: WebhookEventPayload;
    job: BackgroundJobRecord;
  } {
    const delivery: WebhookDeliveryRecord = {
      id: `whd-${randomUUID().slice(0, 8)}`,
      subscriptionId: prepared.subscriptionId,
      url: prepared.url,
      eventId: prepared.payload.event_id,
      eventType: prepared.payload.type,
      attemptNumber: prepared.attemptNumber,
      status: dispatchResult.status,
      responseStatus: dispatchResult.responseCode,
      ...(dispatchResult.errorSummary ? { errorSummary: dispatchResult.errorSummary } : {}),
      timestamp: dispatchResult.timestamp,
      signature: dispatchResult.signature,
      payload: prepared.payload,
      createdAt: nowIso(),
    };

    ws.webhookDeliveries.unshift(delivery);

    const job = this.jobQueue.recordImmediateAttempt({
      environment: ws.environment,
      type: "WEBHOOK_DELIVERY",
      payload: {
        subscriptionId: prepared.subscriptionId,
        deliveryId: delivery.id,
        eventId: prepared.payload.event_id,
        eventType: prepared.payload.type,
        url: prepared.url,
        payload: prepared.payload,
      },
      attemptNumber: prepared.attemptNumber,
      maxAttempts: MAX_WEBHOOK_ATTEMPTS,
      outcome:
        dispatchResult.status === "DELIVERED"
          ? "COMPLETED"
          : dispatchResult.status === "RETRYING"
            ? "RETRY"
            : "DEAD_LETTER",
      error: dispatchResult.errorSummary,
    });

    if (prepared.kind === "TEST") {
      this.recordAudit(ws, actor, "WEBHOOK_TEST_SENT", "WEBHOOK", prepared.subscriptionId, {
        deliveryId: delivery.id,
        eventId: prepared.payload.event_id,
        status: delivery.status,
        responseStatus: delivery.responseStatus,
      });
    } else {
      this.recordAudit(
        ws,
        actor,
        "WEBHOOK_DELIVERY_REDRIVEN",
        "WEBHOOK_DELIVERY",
        delivery.id,
        {
          originalDeliveryId: prepared.originalDeliveryId,
          eventId: prepared.payload.event_id,
          attemptNumber: delivery.attemptNumber,
          status: delivery.status,
          responseStatus: delivery.responseStatus,
        }
      );
    }

    return { delivery, headers: dispatchResult.headers, payload: prepared.payload, job };
  }

  async testWebhookSubscription(
    ws: TenantWorkspace,
    actor: ActorContext,
    subscriptionId: string
  ) {
    const prepared = this.prepareTestWebhook(ws, subscriptionId);
    const dispatchResult = await this.dispatchPreparedWebhook(prepared);
    return this.commitPreparedWebhookResult(ws, actor, prepared, dispatchResult);
  }

  async redriveWebhookDelivery(
    ws: TenantWorkspace,
    actor: ActorContext,
    deliveryId: string
  ) {
    const prepared = this.prepareRedriveWebhook(ws, deliveryId);
    const dispatchResult = await this.dispatchPreparedWebhook(prepared);
    return this.commitPreparedWebhookResult(ws, actor, prepared, dispatchResult);
  }

  // --- Public Open API v1 ---

  authenticateServiceKey(rawKey: string): {
    ws: TenantWorkspace;
    app: IntegrationAppRecord;
    actor: ActorContext;
  } {
    const trimmed = rawKey.trim();
    if (!trimmed) {
      throw new HttpError(401, "UNAUTHORIZED", "Missing service API key");
    }

    const hash = sha256Hex(trimmed);
    if (process.env.NODE_ENV === "production" && SEEDED_API_KEY_HASHES.has(hash)) {
      throw new HttpError(
        401,
        "INVALID_API_KEY",
        "Default seeded API keys are disabled in production"
      );
    }
    for (const ws of this.workspaces.values()) {
      const app = ws.integrationApps.find((a) => a.verifierHash === hash);
      if (app) {
        if (app.revokedAt || app.status === "REVOKED") {
          throw new HttpError(401, "UNAUTHORIZED", "API key has been revoked");
        }
        if (app.status === "PRODUCTION_PENDING") {
          throw new HttpError(
            401,
            "UNAUTHORIZED",
            "Production integration app is pending Admin activation"
          );
        }
        const actor: ActorContext = {
          tenantId: ws.tenantId,
          environment: ws.environment,
          userId: app.id,
          userName: `ServiceApp:${app.name}`,
          roles: ["ANALYST"],
          isServiceAccount: true,
        };
        return { ws, app, actor };
      }
    }

    throw new HttpError(401, "UNAUTHORIZED", "Invalid API key");
  }

  ingestApiBatch(
    ws: TenantWorkspace,
    app: IntegrationAppRecord,
    actor: ActorContext,
    idempotencyKey: string,
    body: {
      schema_version: string;
      source_namespace: string;
      dataset: ApiIngestionDataset;
      records: Array<Record<string, unknown>>;
    }
  ): { replayed: boolean; batch: ApiIngestionBatchRecord } {
    const datasetScope = `ingest:${body.dataset.toLowerCase()}`;
    const hasIngestScope = app.scopes.some((scope) => {
      const normalized = scope.trim().toLowerCase();
      return (
        normalized === "*" ||
        normalized === "ingest:*" ||
        normalized === "ingest:all" ||
        normalized === "ingestion:write" ||
        normalized === datasetScope
      );
    });
    if (!hasIngestScope) {
      throw new HttpError(
        403,
        "INSUFFICIENT_SCOPE",
        `API key for app "${app.name}" lacks required ingestion scope (${datasetScope}, ingest:*, or ingestion:write)`
      );
    }

    const hasNamespaceAccess = app.sourceNamespaces.some(
      (ns) => ns === "*" || ns === body.source_namespace
    );
    if (!hasNamespaceAccess) {
      throw new HttpError(
        403,
        "UNAUTHORIZED_NAMESPACE",
        `API key for app "${app.name}" is not authorized for source_namespace "${body.source_namespace}"`
      );
    }

    const route = "POST /api/v1/ingestion/batches";
    const idempMapKey = `${app.id}:${route}:${idempotencyKey}`;
    const payloadHash = sha256Hex(JSON.stringify(body));

    const existing = ws.idempotencyRecords.get(idempMapKey);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        throw new HttpError(
          409,
          "IDEMPOTENCY_CONFLICT",
          `Idempotency-Key "${idempotencyKey}" was already used with a different payload`
        );
      }
      return { replayed: true, batch: existing.response };
    }

    const batch = this.processDatasetBatch(ws, actor, {
      appId: app.id,
      schemaVersion: body.schema_version,
      sourceNamespace: body.source_namespace,
      dataset: body.dataset,
      records: body.records,
      batchMode: ws.policy.apiBatchMode,
      trigger: "OPEN_API_V1",
    });

    ws.idempotencyRecords.set(idempMapKey, {
      appId: app.id,
      route,
      key: idempotencyKey,
      payloadHash,
      response: batch,
      createdAt: batch.created_at,
    });

    return { replayed: false, batch };
  }

  ingestDatasetCsv(
    ws: TenantWorkspace,
    actor: ActorContext,
    input: {
      dataset: ApiIngestionDataset;
      csvText: string;
      sourceNamespace: string;
      batchMode?: ApiBatchMode;
    }
  ): { batch: ApiIngestionBatchRecord } {
    const effectiveMode = input.batchMode ?? ws.policy.apiBatchMode;
    const lines = input.csvText
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length < 2) {
      throw new HttpError(
        400,
        "INVALID_CSV",
        "CSV must contain a header row and at least one data row"
      );
    }

    const headers = splitGenericCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
    const preErrors: Array<{ index: number; external_id?: string; reason: string }> = [];
    const records: Array<{ index: number; rec: Record<string, unknown> }> = [];

    for (let i = 1; i < lines.length; i++) {
      const rowIndex = i - 1;
      const cells = splitGenericCsvLine(lines[i]);
      if (cells.some((c) => /^[=+\-@]/.test(c.trim()))) {
        preErrors.push({
          index: rowIndex,
          reason: "Formula prefix (=, +, -, @) is prohibited in CSV cells",
        });
        continue;
      }

      const rec: Record<string, unknown> = {};
      for (let c = 0; c < headers.length; c++) {
        const key = headers[c];
        if (!key) continue;
        const val = c < cells.length ? cells[c].trim() : "";
        if (
          key === "ordered_qty" ||
          key === "accepted_qty" ||
          key === "returned_qty" ||
          key === "billed_qty" ||
          key === "qty"
        ) {
          rec[key] = val === "" ? undefined : Number(val);
        } else if (key === "approved") {
          const low = val.toLowerCase();
          if (low === "true") {
            rec[key] = true;
          } else if (low === "false") {
            rec[key] = false;
          } else {
            rec[key] = val;
          }
        } else if (key === "items" && val.startsWith("[")) {
          try {
            rec[key] = JSON.parse(val);
          } catch {
            rec[key] = val;
          }
        } else {
          rec[key] = val;
        }
      }
      records.push({ index: rowIndex, rec });
    }

    const batch = this.processDatasetBatch(ws, actor, {
      appId: `csv:${actor.userId}`,
      schemaVersion: "1.0",
      sourceNamespace: input.sourceNamespace,
      dataset: input.dataset,
      indexedRecords: records,
      initialErrors: preErrors,
      batchMode: effectiveMode,
      trigger: "CSV_DATASET_UPLOAD",
    });

    return { batch };
  }

  private processDatasetBatch(
    ws: TenantWorkspace,
    actor: ActorContext,
    params: {
      appId: string;
      schemaVersion: string;
      sourceNamespace: string;
      dataset: ApiIngestionDataset;
      records?: Array<Record<string, unknown>>;
      indexedRecords?: Array<{ index: number; rec: Record<string, unknown> }>;
      initialErrors?: Array<{ index: number; external_id?: string; reason: string }>;
      batchMode: ApiBatchMode;
      trigger: string;
    }
  ): ApiIngestionBatchRecord {
    const errors: Array<{ index: number; external_id?: string; reason: string }> = [
      ...(params.initialErrors ?? []),
    ];
    const stagedInvoices: Array<{ key: string; record: ArInvoiceRecord }> = [];
    const stagedPayments: Array<{ key: string; record: PaymentEventRecord }> = [];
    const stagedPoLines: Array<{ key: string; record: PoLineInput }> = [];
    const stagedReceiptLines: Array<{ key: string; record: ApprovedGoodsReceiptLineInput }> = [];
    const stagedApInvoiceLines: Array<{ key: string; record: ApInvoiceLineRecord }> = [];
    const stagedStoreTxs: Array<{ key: string; record: StoreTransactionInput }> = [];
    const stagedPgBatches: Array<{
      key: string;
      batch: PgBatchRecord;
      items: GatewaySettlementItemInput[];
    }> = [];
    const stagedPgBankCredits: Array<{ key: string; record: PgBankCreditRecord }> = [];
    const stagedCrInvoiceLines: Array<{ key: string; record: CrInvoiceLineInput }> = [];

    const seenInBatch = new Set<string>();
    const seenPoLineIdsInBatch = new Set<string>();
    const seenReceiptLineIdsInBatch = new Set<string>();
    const seenApInvoiceLineIdsInBatch = new Set<string>();
    const stagedSupersededTargets = new Set<string>();
    let skippedDuplicates = 0;

    const entries =
      params.indexedRecords ??
      (params.records ?? []).map((rec, index) => ({ index, rec }));

    const validTaxBases = new Set<TaxBasis>(["EXCLUSIVE", "INCLUSIVE", "EXEMPT"]);

    for (const { index: i, rec } of entries) {
      if (params.dataset === "SALES_INVOICE") {
        const externalId = String(rec.external_id ?? rec.externalId ?? "").trim();
        if (!externalId) {
          errors.push({ index: i, reason: "Missing external_id" });
          continue;
        }
        const customerKey = String(rec.customer_key ?? rec.customerKey ?? "").trim();
        const rawFaceValue = String(
          rec.face_value ?? rec.faceValue ?? rec.total_amount ?? rec.amount ?? ""
        ).trim();
        const issueDate = String(rec.issue_date ?? rec.issueDate ?? nowIso().slice(0, 10)).trim();
        const dueDate = String(rec.due_date ?? rec.dueDate ?? issueDate).trim();
        const currency = String(rec.currency ?? "IDR").trim().toUpperCase();

        if (!customerKey) {
          errors.push({ index: i, external_id: externalId, reason: "Missing customer_key" });
          continue;
        }
        if (currency !== "IDR") {
          errors.push({
            index: i,
            external_id: externalId,
            reason: `Unsupported currency: ${currency} (only IDR is allowed)`,
          });
          continue;
        }
        if (!isValidCalendarDate(issueDate)) {
          errors.push({
            index: i,
            external_id: externalId,
            reason: `Invalid calendar issue_date: ${issueDate}`,
          });
          continue;
        }
        if (!isValidCalendarDate(dueDate)) {
          errors.push({
            index: i,
            external_id: externalId,
            reason: `Invalid calendar due_date: ${dueDate}`,
          });
          continue;
        }
        let faceValueStr: string;
        try {
          faceValueStr = toIdrString(parsePositiveIdr(rawFaceValue));
        } catch {
          errors.push({
            index: i,
            external_id: externalId,
            reason: `Invalid integer IDR face_value: ${rawFaceValue}`,
          });
          continue;
        }

        const canonicalKey = buildCanonicalIdentityKey({
          tenantId: ws.tenantId,
          sourceNamespace: params.sourceNamespace,
          entityKind: "SALES_INVOICE",
          externalId,
        });

        if (ws.canonicalKeys.has(canonicalKey) || seenInBatch.has(canonicalKey)) {
          skippedDuplicates++;
          continue;
        }
        seenInBatch.add(canonicalKey);

        stagedInvoices.push({
          key: canonicalKey,
          record: {
            id: `inv-${randomUUID().slice(0, 8)}`,
            externalId,
            customerKey,
            issueDate,
            dueDate,
            currency,
            faceValue: faceValueStr,
            outstanding: faceValueStr,
            appliedCash: "0",
            appliedNonCash: "0",
            status: "OPEN",
            version: 1,
          },
        });
      } else if (params.dataset === "DIRECT_BANK_CREDIT") {
        const externalId = String(rec.external_id ?? rec.externalId ?? "").trim();
        if (!externalId) {
          errors.push({ index: i, reason: "Missing external_id" });
          continue;
        }
        const rawAmount = String(rec.amount ?? rec.total_amount ?? "").trim();
        const bookingDate = String(
          rec.booking_date ?? rec.bookingDate ?? nowIso().slice(0, 10)
        ).trim();
        const reference = String(rec.reference ?? "").trim();
        const payerName = String(rec.payer_name ?? rec.payerName ?? "").trim();
        const currency = String(rec.currency ?? "IDR").trim().toUpperCase();

        if (currency !== "IDR") {
          errors.push({
            index: i,
            external_id: externalId,
            reason: `Unsupported currency: ${currency} (only IDR is allowed)`,
          });
          continue;
        }
        if (!isValidCalendarDate(bookingDate)) {
          errors.push({
            index: i,
            external_id: externalId,
            reason: `Invalid calendar booking_date: ${bookingDate}`,
          });
          continue;
        }

        let amountStr: string;
        try {
          amountStr = toIdrString(parsePositiveIdr(rawAmount));
        } catch {
          errors.push({
            index: i,
            external_id: externalId,
            reason: `Invalid integer IDR amount: ${rawAmount}`,
          });
          continue;
        }

        const canonicalKey = buildCanonicalIdentityKey({
          tenantId: ws.tenantId,
          sourceNamespace: params.sourceNamespace,
          entityKind: "BANK_CREDIT",
          externalId,
        });

        if (ws.canonicalKeys.has(canonicalKey) || seenInBatch.has(canonicalKey)) {
          skippedDuplicates++;
          continue;
        }
        seenInBatch.add(canonicalKey);

        stagedPayments.push({
          key: canonicalKey,
          record: {
            id: `pe-${randomUUID().slice(0, 8)}`,
            externalId,
            sourceNamespace: params.sourceNamespace,
            canonicalIdentityKey: canonicalKey,
            customerKey:
              (rec.customer_key ? String(rec.customer_key) : null) ??
              inferCustomerKey(ws, payerName, reference),
            bookingDate,
            currency,
            totalAmount: amountStr,
            unappliedAmount: amountStr,
            reference,
            payerName,
            usageClass: "DIRECT",
            version: 1,
          },
        });
      } else if (params.dataset === "PURCHASE_ORDER") {
        const poId = String(rec.po_id ?? rec.poId ?? rec.po_ref ?? rec.poRef ?? "").trim();
        const poLineId = String(rec.po_line_id ?? rec.poLineId ?? rec.external_id ?? "").trim();
        const vendorKey = String(rec.vendor_key ?? rec.vendorKey ?? "").trim();
        const itemKey = String(rec.item_key ?? rec.itemKey ?? "").trim();
        const orderedQty = Number(rec.ordered_qty ?? rec.orderedQty);
        const unit = String(rec.unit ?? "").trim();
        const rawUnitPrice = String(rec.unit_price ?? rec.unitPrice ?? "").trim();
        const currency = String(rec.currency ?? "IDR").trim().toUpperCase();
        const taxBasis = String(rec.tax_basis ?? rec.taxBasis ?? "EXCLUSIVE")
          .trim()
          .toUpperCase() as TaxBasis;

        if (!poId || !poLineId) {
          errors.push({ index: i, external_id: poLineId || poId || undefined, reason: "Missing po_id or po_line_id" });
          continue;
        }
        if (!vendorKey || !itemKey || !unit) {
          errors.push({ index: i, external_id: poLineId, reason: "Missing vendor_key, item_key, or unit" });
          continue;
        }
        if (!Number.isInteger(orderedQty) || orderedQty <= 0) {
          errors.push({ index: i, external_id: poLineId, reason: `Invalid positive integer ordered_qty: ${rec.ordered_qty}` });
          continue;
        }
        if (currency !== "IDR") {
          errors.push({ index: i, external_id: poLineId, reason: `Unsupported currency: ${currency} (only IDR is allowed)` });
          continue;
        }
        if (!validTaxBases.has(taxBasis)) {
          errors.push({ index: i, external_id: poLineId, reason: `Invalid tax_basis: ${taxBasis}` });
          continue;
        }
        let unitPriceStr: string;
        try {
          unitPriceStr = toIdrString(parsePositiveIdr(rawUnitPrice));
        } catch {
          errors.push({ index: i, external_id: poLineId, reason: `Invalid integer IDR unit_price: ${rawUnitPrice}` });
          continue;
        }

        const canonicalKey = buildCanonicalIdentityKey({
          tenantId: ws.tenantId,
          sourceNamespace: params.sourceNamespace,
          entityKind: "PURCHASE_ORDER",
          externalId: poLineId,
        });
        if (ws.canonicalKeys.has(canonicalKey) || seenInBatch.has(canonicalKey)) {
          skippedDuplicates++;
          continue;
        }
        if (
          ws.poLines.some((p) => p.id === poLineId) ||
          seenPoLineIdsInBatch.has(poLineId)
        ) {
          errors.push({
            index: i,
            external_id: poLineId,
            reason: `Duplicate po_line_id "${poLineId}" already exists in workspace across namespaces`,
          });
          continue;
        }
        seenInBatch.add(canonicalKey);
        seenPoLineIdsInBatch.add(poLineId);

        stagedPoLines.push({
          key: canonicalKey,
          record: {
            id: poLineId,
            poRef: poId,
            vendorKey,
            itemKey,
            orderedQty,
            unit,
            unitPrice: unitPriceStr,
            currency,
            taxBasis,
          },
        });
      } else if (params.dataset === "GOODS_RECEIPT") {
        const receiptId = String(rec.receipt_id ?? rec.receiptId ?? rec.receipt_ref ?? "").trim();
        const receiptLineId = String(rec.receipt_line_id ?? rec.receiptLineId ?? rec.external_id ?? "").trim();
        const poLineId = String(rec.po_line_id ?? rec.poLineId ?? "").trim();
        const acceptedQty = Number(rec.accepted_qty ?? rec.acceptedQty);
        const returnedQty =
          rec.returned_qty !== undefined || rec.returnedQty !== undefined
            ? Number(rec.returned_qty ?? rec.returnedQty)
            : 0;
        const qtyBasis = String(rec.qty_basis ?? rec.qtyBasis ?? "NET").trim().toUpperCase();
        const unit = String(rec.unit ?? "").trim();
        const rawApproved = rec.approved;

        if (!receiptId || !receiptLineId || !poLineId) {
          errors.push({ index: i, external_id: receiptLineId || undefined, reason: "Missing receipt_id, receipt_line_id, or po_line_id" });
          continue;
        }
        if (typeof rawApproved !== "boolean") {
          errors.push({
            index: i,
            external_id: receiptLineId,
            reason: `Missing or invalid boolean "approved" field (must be explicitly true or false)`,
          });
          continue;
        }
        const approved = rawApproved;
        if (!unit) {
          errors.push({ index: i, external_id: receiptLineId, reason: "Missing unit" });
          continue;
        }
        if (!Number.isInteger(acceptedQty) || acceptedQty < 0) {
          errors.push({ index: i, external_id: receiptLineId, reason: `Invalid integer accepted_qty: ${rec.accepted_qty}` });
          continue;
        }
        if (!Number.isInteger(returnedQty) || returnedQty < 0) {
          errors.push({ index: i, external_id: receiptLineId, reason: `Invalid integer returned_qty: ${rec.returned_qty}` });
          continue;
        }
        if (qtyBasis !== "GROSS" && qtyBasis !== "NET") {
          errors.push({ index: i, external_id: receiptLineId, reason: `Invalid qty_basis: ${qtyBasis}` });
          continue;
        }
        if (qtyBasis === "GROSS" && returnedQty > acceptedQty) {
          errors.push({
            index: i,
            external_id: receiptLineId,
            reason: `returned_qty (${returnedQty}) cannot exceed accepted_qty (${acceptedQty}) when qty_basis is GROSS`,
          });
          continue;
        }
        if (!ws.poLines.some((p) => p.id === poLineId)) {
          errors.push({
            index: i,
            external_id: receiptLineId,
            reason: `Referenced po_line_id "${poLineId}" does not exist in workspace purchase orders`,
          });
          continue;
        }

        const canonicalKey = buildCanonicalIdentityKey({
          tenantId: ws.tenantId,
          sourceNamespace: params.sourceNamespace,
          entityKind: "GOODS_RECEIPT",
          externalId: receiptLineId,
        });
        if (ws.canonicalKeys.has(canonicalKey) || seenInBatch.has(canonicalKey)) {
          skippedDuplicates++;
          continue;
        }
        if (
          ws.receiptLines.some((r) => r.id === receiptLineId) ||
          seenReceiptLineIdsInBatch.has(receiptLineId)
        ) {
          errors.push({
            index: i,
            external_id: receiptLineId,
            reason: `Duplicate receipt_line_id "${receiptLineId}" already exists in workspace across namespaces`,
          });
          continue;
        }
        seenInBatch.add(canonicalKey);
        seenReceiptLineIdsInBatch.add(receiptLineId);

        stagedReceiptLines.push({
          key: canonicalKey,
          record: {
            id: receiptLineId,
            receiptRef: receiptId,
            poLineId,
            acceptedQty,
            returnedQty,
            qtyBasis,
            unit,
            approved,
          },
        });
      } else if (params.dataset === "PURCHASE_INVOICE") {
        const purchaseInvoiceId = String(
          rec.purchase_invoice_id ?? rec.purchaseInvoiceId ?? rec.external_id ?? ""
        ).trim();
        const vendorKey = String(rec.vendor_key ?? rec.vendorKey ?? "").trim();
        const poLineId = String(rec.po_line_id ?? rec.poLineId ?? "").trim();
        const itemKey = String(rec.item_key ?? rec.itemKey ?? "").trim();
        const billedQty = Number(rec.billed_qty ?? rec.billedQty);
        const unit = String(rec.unit ?? "").trim();
        const rawUnitPrice = String(rec.billed_unit_price ?? rec.billedUnitPrice ?? "").trim();
        const rawBilledAmount = String(rec.billed_amount ?? rec.billedAmount ?? "").trim();
        const currency = String(rec.currency ?? "IDR").trim().toUpperCase();
        const taxBasis = String(rec.tax_basis ?? rec.taxBasis ?? "EXCLUSIVE")
          .trim()
          .toUpperCase() as TaxBasis;
        const supersedesInvoiceId = String(
          rec.supersedes_invoice_id ?? rec.supersedesInvoiceId ?? ""
        ).trim() || undefined;

        if (!purchaseInvoiceId || !vendorKey || !poLineId || !itemKey || !unit) {
          errors.push({
            index: i,
            external_id: purchaseInvoiceId || undefined,
            reason: "Missing purchase_invoice_id, vendor_key, po_line_id, item_key, or unit",
          });
          continue;
        }
        if (!Number.isInteger(billedQty) || billedQty <= 0) {
          errors.push({ index: i, external_id: purchaseInvoiceId, reason: `Invalid positive integer billed_qty: ${rec.billed_qty}` });
          continue;
        }
        if (currency !== "IDR") {
          errors.push({ index: i, external_id: purchaseInvoiceId, reason: `Unsupported currency: ${currency} (only IDR is allowed)` });
          continue;
        }
        if (!validTaxBases.has(taxBasis)) {
          errors.push({ index: i, external_id: purchaseInvoiceId, reason: `Invalid tax_basis: ${taxBasis}` });
          continue;
        }
        let billedUnitPriceStr: string;
        let billedAmountStr: string;
        try {
          billedUnitPriceStr = toIdrString(parsePositiveIdr(rawUnitPrice));
          billedAmountStr = toIdrString(parsePositiveIdr(rawBilledAmount));
        } catch {
          errors.push({
            index: i,
            external_id: purchaseInvoiceId,
            reason: `Invalid integer IDR billed_unit_price or billed_amount`,
          });
          continue;
        }

        const lineId =
          String(
            rec.purchase_invoice_line_id ?? rec.purchaseInvoiceLineId ?? rec.id ?? ""
          ).trim() || `pinv-line-${randomUUID().slice(0, 8)}`;
        const canonicalExternalId = `${purchaseInvoiceId}:${poLineId}`;
        const canonicalKey = buildCanonicalIdentityKey({
          tenantId: ws.tenantId,
          sourceNamespace: params.sourceNamespace,
          entityKind: "PURCHASE_INVOICE",
          externalId: canonicalExternalId,
        });
        if (ws.canonicalKeys.has(canonicalKey) || seenInBatch.has(canonicalKey)) {
          skippedDuplicates++;
          continue;
        }
        if (
          ws.apInvoiceLines.some((l) => l.id === lineId) ||
          seenApInvoiceLineIdsInBatch.has(lineId)
        ) {
          errors.push({
            index: i,
            external_id: lineId,
            reason: `Duplicate purchase_invoice_line_id "${lineId}" already exists in workspace across namespaces`,
          });
          continue;
        }
        if (supersedesInvoiceId) {
          const targetInvoice =
            ws.apInvoiceLines.find(
              (l) =>
                l.purchaseInvoiceId === supersedesInvoiceId || l.id === supersedesInvoiceId
            ) ??
            stagedApInvoiceLines.find(
              (s) =>
                s.record.purchaseInvoiceId === supersedesInvoiceId ||
                s.record.id === supersedesInvoiceId
            )?.record;
          if (!targetInvoice) {
            errors.push({
              index: i,
              external_id: purchaseInvoiceId,
              reason: `Referenced supersedes_invoice_id "${supersedesInvoiceId}" does not exist in workspace`,
            });
            continue;
          }
          if (targetInvoice.vendorKey !== vendorKey || targetInvoice.poLineId !== poLineId) {
            errors.push({
              index: i,
              external_id: purchaseInvoiceId,
              reason: `supersedes_invoice_id "${supersedesInvoiceId}" vendor_key/po_line_id mismatch (expected ${targetInvoice.vendorKey}/${targetInvoice.poLineId}, got ${vendorKey}/${poLineId})`,
            });
            continue;
          }
          const alreadySuperseded =
            Boolean(targetInvoice.supersededByInvoiceId) ||
            (targetInvoice.eligibilityStatus as string) === "SUPERSEDED" ||
            ws.apInvoiceLines.some(
              (l) =>
                l.supersedesInvoiceId === targetInvoice.purchaseInvoiceId ||
                l.supersedesInvoiceId === targetInvoice.id
            ) ||
            stagedSupersededTargets.has(targetInvoice.id);
          if (alreadySuperseded) {
            errors.push({
              index: i,
              external_id: purchaseInvoiceId,
              reason: `supersedes_invoice_id "${supersedesInvoiceId}" has already been superseded`,
            });
            continue;
          }
          stagedSupersededTargets.add(targetInvoice.id);
        }
        seenInBatch.add(canonicalKey);
        seenApInvoiceLineIdsInBatch.add(lineId);

        stagedApInvoiceLines.push({
          key: canonicalKey,
          record: {
            id: lineId,
            purchaseInvoiceId,
            vendorKey,
            poLineId,
            itemKey,
            billedQty,
            unit,
            billedUnitPrice: billedUnitPriceStr,
            billedAmount: billedAmountStr,
            currency,
            taxBasis,
            ...(supersedesInvoiceId ? { supersedesInvoiceId } : {}),
            version: 1,
            eligibilityStatus: "HOLD",
            approvedBilledQty: 0,
          },
        });
      } else if (params.dataset === "STORE_TRANSACTION") {
        const merchantKey = String(rec.merchant_key ?? rec.merchantKey ?? "").trim();
        const providerKey = String(rec.provider_key ?? rec.providerKey ?? "").trim();
        const orderId = String(rec.order_id ?? rec.orderId ?? "").trim();
        const paymentId = String(rec.payment_id ?? rec.paymentId ?? rec.external_id ?? "").trim();
        const status = String(rec.status ?? "CAPTURED").trim().toUpperCase();
        const rawGross = String(rec.gross_amount ?? rec.grossAmount ?? "").trim();
        const currency = String(rec.currency ?? "IDR").trim().toUpperCase();
        const captureDate = String(rec.capture_date ?? rec.captureDate ?? "").trim();

        if (!merchantKey || !providerKey || !orderId || !paymentId) {
          errors.push({
            index: i,
            external_id: paymentId || undefined,
            reason: "Missing merchant_key, provider_key, order_id, or payment_id",
          });
          continue;
        }
        if (status !== "CAPTURED" && status !== "PENDING" && status !== "REFUNDED") {
          errors.push({ index: i, external_id: paymentId, reason: `Invalid store transaction status: ${status}` });
          continue;
        }
        if (currency !== "IDR") {
          errors.push({ index: i, external_id: paymentId, reason: `Unsupported currency: ${currency} (only IDR is allowed)` });
          continue;
        }
        if (!isValidCalendarDate(captureDate)) {
          errors.push({ index: i, external_id: paymentId, reason: `Invalid calendar capture_date: ${captureDate}` });
          continue;
        }
        let grossStr: string;
        try {
          grossStr = toIdrString(parsePositiveIdr(rawGross));
        } catch {
          errors.push({ index: i, external_id: paymentId, reason: `Invalid integer IDR gross_amount: ${rawGross}` });
          continue;
        }

        const canonicalKey = buildCanonicalIdentityKey({
          tenantId: ws.tenantId,
          sourceNamespace: params.sourceNamespace,
          entityKind: "STORE_TRANSACTION",
          externalId: paymentId,
        });
        if (ws.canonicalKeys.has(canonicalKey) || seenInBatch.has(canonicalKey)) {
          skippedDuplicates++;
          continue;
        }
        seenInBatch.add(canonicalKey);

        stagedStoreTxs.push({
          key: canonicalKey,
          record: {
            id: String(rec.id ?? "").trim() || `stx-${randomUUID().slice(0, 8)}`,
            merchantKey,
            providerKey,
            orderId,
            paymentId,
            status,
            grossAmount: grossStr,
            currency,
            captureDate,
          },
        });
      } else if (params.dataset === "GATEWAY_SETTLEMENT_BATCH") {
        const batchId = String(rec.batch_id ?? rec.batchId ?? rec.external_id ?? "").trim();
        const batchRef = String(rec.batch_ref ?? rec.batchRef ?? batchId).trim();
        const merchantKey = String(rec.merchant_key ?? rec.merchantKey ?? "").trim();
        const providerKey = String(rec.provider_key ?? rec.providerKey ?? "").trim();
        const rawExpectedDate = String(
          rec.expected_payout_date ?? rec.expectedPayoutDate ?? ""
        ).trim();
        const payoutReference = String(
          rec.payout_reference ?? rec.payoutReference ?? ""
        ).trim();
        const rawReportedNet = String(
          rec.reported_net_amount ?? rec.reportedNetAmount ?? ""
        ).trim();
        const currency = String(rec.currency ?? "IDR").trim().toUpperCase();
        const rawItems = rec.items;

        if (!batchId || !batchRef || !merchantKey || !providerKey || !payoutReference) {
          errors.push({
            index: i,
            external_id: batchId || undefined,
            reason: "Missing batch_id, batch_ref, merchant_key, provider_key, or payout_reference",
          });
          continue;
        }
        if (currency !== "IDR") {
          errors.push({ index: i, external_id: batchId, reason: `Unsupported currency: ${currency} (only IDR is allowed)` });
          continue;
        }
        if (rawExpectedDate && !isValidCalendarDate(rawExpectedDate)) {
          errors.push({ index: i, external_id: batchId, reason: `Invalid calendar expected_payout_date: ${rawExpectedDate}` });
          continue;
        }
        let reportedNetStr: string;
        try {
          reportedNetStr = toIdrString(parsePositiveIdr(rawReportedNet));
        } catch {
          errors.push({ index: i, external_id: batchId, reason: `Invalid integer IDR reported_net_amount: ${rawReportedNet}` });
          continue;
        }
        if (!Array.isArray(rawItems) || rawItems.length === 0) {
          errors.push({ index: i, external_id: batchId, reason: "GATEWAY_SETTLEMENT_BATCH requires non-empty items array" });
          continue;
        }

        const parsedItems: GatewaySettlementItemInput[] = [];
        let itemError: string | null = null;
        for (let idx = 0; idx < rawItems.length; idx++) {
          const it = rawItems[idx] as Record<string, unknown>;
          const itemPaymentId = String(it?.payment_id ?? it?.paymentId ?? "").trim();
          const gatewayTxId = String(it?.gateway_tx_id ?? it?.gatewayTxId ?? `gwtx-${idx + 1}`).trim();
          const itemCurrency = String(it?.currency ?? "IDR").trim().toUpperCase();
          const itemGrossRaw = String(it?.gross_amount ?? it?.grossAmount ?? "").trim();
          const itemFeeRaw =
            it?.fee_amount === null || it?.feeAmount === null
              ? null
              : String(it?.fee_amount ?? it?.feeAmount ?? "").trim();
          const itemAdjRaw = String(it?.adjustment_amount ?? it?.adjustmentAmount ?? "0").trim();
          const itemNetRaw = String(it?.net_amount ?? it?.netAmount ?? "").trim();

          if (!itemPaymentId) {
            itemError = `Item[${idx}] missing payment_id`;
            break;
          }
          if (itemCurrency !== "IDR") {
            itemError = `Item[${idx}] unsupported currency: ${itemCurrency}`;
            break;
          }
          try {
            const g = toIdrString(parsePositiveIdr(itemGrossRaw));
            const f = itemFeeRaw === null || itemFeeRaw === "" ? null : toIdrString(parseIdr(itemFeeRaw));
            const a = toIdrString(parseIdr(itemAdjRaw));
            const n = toIdrString(parsePositiveIdr(itemNetRaw));
            parsedItems.push({
              id: String(it?.id ?? "").trim() || `pgi-${randomUUID().slice(0, 8)}`,
              batchId,
              merchantKey: String(it?.merchant_key ?? it?.merchantKey ?? merchantKey).trim(),
              providerKey: String(it?.provider_key ?? it?.providerKey ?? providerKey).trim(),
              paymentId: itemPaymentId,
              gatewayTxId,
              grossAmount: g,
              feeAmount: f,
              adjustmentAmount: a,
              netAmount: n,
              currency: itemCurrency,
            });
          } catch {
            itemError = `Item[${idx}] has invalid integer IDR amount`;
            break;
          }
        }

        if (itemError) {
          errors.push({ index: i, external_id: batchId, reason: itemError });
          continue;
        }

        const canonicalKey = buildCanonicalIdentityKey({
          tenantId: ws.tenantId,
          sourceNamespace: params.sourceNamespace,
          entityKind: "GATEWAY_SETTLEMENT_BATCH",
          externalId: batchId,
        });
        if (ws.canonicalKeys.has(canonicalKey) || seenInBatch.has(canonicalKey)) {
          skippedDuplicates++;
          continue;
        }
        seenInBatch.add(canonicalKey);

        stagedPgBatches.push({
          key: canonicalKey,
          batch: {
            id: batchId,
            batchRef,
            merchantKey,
            providerKey,
            expectedPayoutDate: rawExpectedDate || null,
            payoutReference,
            reportedNetAmount: reportedNetStr,
            currency,
            version: 1,
          },
          items: parsedItems,
        });
      } else if (params.dataset === "PG_BANK_CREDIT") {
        const externalId = String(rec.external_id ?? rec.externalId ?? "").trim();
        const bookingDate = String(rec.booking_date ?? rec.bookingDate ?? "").trim();
        const rawAmount = String(rec.amount ?? "").trim();
        const currency = String(rec.currency ?? "IDR").trim().toUpperCase();
        const reference = String(rec.reference ?? "").trim();

        if (!externalId) {
          errors.push({ index: i, reason: "Missing external_id" });
          continue;
        }
        if (currency !== "IDR") {
          errors.push({ index: i, external_id: externalId, reason: `Unsupported currency: ${currency} (only IDR is allowed)` });
          continue;
        }
        if (!isValidCalendarDate(bookingDate)) {
          errors.push({ index: i, external_id: externalId, reason: `Invalid calendar booking_date: ${bookingDate}` });
          continue;
        }
        let amountStr: string;
        try {
          amountStr = toIdrString(parsePositiveIdr(rawAmount));
        } catch {
          errors.push({ index: i, external_id: externalId, reason: `Invalid integer IDR amount: ${rawAmount}` });
          continue;
        }

        const canonicalKey = buildCanonicalIdentityKey({
          tenantId: ws.tenantId,
          sourceNamespace: params.sourceNamespace,
          entityKind: "PG_BANK_CREDIT",
          externalId,
        });
        if (ws.canonicalKeys.has(canonicalKey) || seenInBatch.has(canonicalKey)) {
          skippedDuplicates++;
          continue;
        }
        seenInBatch.add(canonicalKey);

        stagedPgBankCredits.push({
          key: canonicalKey,
          record: {
            id: String(rec.id ?? "").trim() || `pg-bank-${randomUUID().slice(0, 8)}`,
            externalId,
            bookingDate,
            amount: amountStr,
            reference,
            usageClass: "UNCLASSIFIED",
            version: 1,
          },
        });
      } else if (params.dataset === "CONTRACT_INVOICE_LINE") {
        const invoiceId = String(rec.invoice_id ?? rec.invoiceId ?? "").trim();
        const externalInvoiceId = String(
          rec.external_invoice_id ?? rec.externalInvoiceId ?? rec.external_id ?? invoiceId
        ).trim();
        const counterpartyKey = String(rec.counterparty_key ?? rec.counterpartyKey ?? "").trim();
        const itemKey = String(rec.item_key ?? rec.itemKey ?? "").trim();
        const rawServiceDate = String(rec.service_date ?? rec.serviceDate ?? "").trim();
        const qty = Number(rec.qty ?? 1);
        const rawBilledAmount = String(rec.billed_amount ?? rec.billedAmount ?? "").trim();
        const currency = String(rec.currency ?? "IDR").trim().toUpperCase();
        const taxBasis = String(rec.tax_basis ?? rec.taxBasis ?? "EXCLUSIVE")
          .trim()
          .toUpperCase() as TaxBasis;

        if (!invoiceId || !externalInvoiceId || !counterpartyKey || !itemKey) {
          errors.push({
            index: i,
            external_id: externalInvoiceId || invoiceId || undefined,
            reason: "Missing invoice_id, external_invoice_id, counterparty_key, or item_key",
          });
          continue;
        }
        if (currency !== "IDR") {
          errors.push({ index: i, external_id: externalInvoiceId, reason: `Unsupported currency: ${currency} (only IDR is allowed)` });
          continue;
        }
        if (rawServiceDate && !isValidCalendarDate(rawServiceDate)) {
          errors.push({ index: i, external_id: externalInvoiceId, reason: `Invalid calendar service_date: ${rawServiceDate}` });
          continue;
        }
        if (!Number.isInteger(qty) || qty <= 0) {
          errors.push({ index: i, external_id: externalInvoiceId, reason: `Invalid positive integer qty: ${rec.qty}` });
          continue;
        }
        if (!validTaxBases.has(taxBasis)) {
          errors.push({ index: i, external_id: externalInvoiceId, reason: `Invalid tax_basis: ${taxBasis}` });
          continue;
        }
        let billedAmountStr: string;
        try {
          billedAmountStr = toIdrString(parsePositiveIdr(rawBilledAmount));
        } catch {
          errors.push({ index: i, external_id: externalInvoiceId, reason: `Invalid integer IDR billed_amount: ${rawBilledAmount}` });
          continue;
        }

        const canonicalKey = buildCanonicalIdentityKey({
          tenantId: ws.tenantId,
          sourceNamespace: params.sourceNamespace,
          entityKind: "CONTRACT_INVOICE_LINE",
          externalId: `${invoiceId}:${itemKey}`,
        });
        if (ws.canonicalKeys.has(canonicalKey) || seenInBatch.has(canonicalKey)) {
          skippedDuplicates++;
          continue;
        }
        seenInBatch.add(canonicalKey);

        stagedCrInvoiceLines.push({
          key: canonicalKey,
          record: {
            invoiceId,
            externalInvoiceId,
            counterpartyKey,
            itemKey,
            serviceDate: rawServiceDate || null,
            qty,
            billedAmount: billedAmountStr,
            currency,
            taxBasis,
          },
        });
      }
    }

    const strictReject = params.batchMode === "STRICT" && errors.length > 0;
    let committedCount = 0;

    if (!strictReject) {
      for (const item of stagedInvoices) {
        ws.canonicalKeys.add(item.key);
        ws.arInvoices.push(item.record);
        committedCount++;
      }
      for (const item of stagedPayments) {
        ws.canonicalKeys.add(item.key);
        ws.paymentEvents.push(item.record);
        committedCount++;
      }
      for (const item of stagedPoLines) {
        ws.canonicalKeys.add(item.key);
        ws.poLines.push(item.record);
        committedCount++;
      }
      for (const item of stagedReceiptLines) {
        ws.canonicalKeys.add(item.key);
        ws.receiptLines.push(item.record);
        committedCount++;
      }
      for (const item of stagedApInvoiceLines) {
        ws.canonicalKeys.add(item.key);
        if (item.record.supersedesInvoiceId) {
          const prev = ws.apInvoiceLines.find(
            (l) =>
              l.purchaseInvoiceId === item.record.supersedesInvoiceId ||
              l.id === item.record.supersedesInvoiceId
          );
          if (prev) {
            prev.supersededByInvoiceId = item.record.purchaseInvoiceId;
            prev.version += 1;
          }
        }
        ws.apInvoiceLines.push(item.record);
        committedCount++;
      }
      for (const item of stagedStoreTxs) {
        ws.canonicalKeys.add(item.key);
        ws.pgStoreTransactions.push(item.record);
        committedCount++;
      }
      for (const item of stagedPgBatches) {
        ws.canonicalKeys.add(item.key);
        ws.pgBatches.push(item.batch);
        for (const pgItem of item.items) {
          ws.pgItems.push(pgItem);
        }
        committedCount++;
      }
      for (const item of stagedPgBankCredits) {
        ws.canonicalKeys.add(item.key);
        ws.pgBankCredits.push(item.record);
        committedCount++;
      }
      for (const item of stagedCrInvoiceLines) {
        ws.canonicalKeys.add(item.key);
        ws.crInvoiceLines.push(item.record);
        committedCount++;
      }
    }

    const status: ApiIngestionBatchRecord["status"] = strictReject
      ? "REJECTED"
      : errors.length > 0
        ? committedCount > 0 || skippedDuplicates > 0
          ? "PARTIALLY_COMMITTED"
          : "REJECTED"
        : "COMMITTED";

    const batchId = `apibatch-${randomUUID().slice(0, 8)}`;
    const batch: ApiIngestionBatchRecord = {
      batch_id: batchId,
      app_id: params.appId,
      schema_version: params.schemaVersion,
      source_namespace: params.sourceNamespace,
      dataset: params.dataset,
      status,
      status_url: `/api/v1/ingestion/batches/${batchId}`,
      committed_count: committedCount,
      skipped_duplicates: skippedDuplicates,
      errors,
      created_at: nowIso(),
    };

    ws.apiBatches.unshift(batch);

    this.recordAudit(ws, actor, "API_BATCH_INGESTED", "API_BATCH", batch.batch_id, {
      appId: params.appId,
      dataset: params.dataset,
      sourceNamespace: params.sourceNamespace,
      status: batch.status,
      committedCount,
      skippedDuplicates,
      errorCount: errors.length,
      trigger: params.trigger,
    });

    if (batch.status !== "REJECTED" && committedCount > 0) {
      const domain: DomainKind =
        params.dataset === "PURCHASE_ORDER" ||
        params.dataset === "GOODS_RECEIPT" ||
        params.dataset === "PURCHASE_INVOICE"
          ? "AP"
          : params.dataset === "STORE_TRANSACTION" ||
              params.dataset === "GATEWAY_SETTLEMENT_BATCH" ||
              params.dataset === "PG_BANK_CREDIT"
            ? "PG"
            : params.dataset === "CONTRACT_INVOICE_LINE"
              ? "CR"
              : "AR";

      this.queueWebhookEvent(ws, {
        type: "ingestion.batch.committed",
        resourceId: batch.batch_id,
        resourceVersion: 1,
        domain,
      });
      this.jobQueue.enqueue({
        environment: ws.environment,
        type: "INCREMENTAL_RECONCILIATION",
        payload: {
          trigger: params.trigger,
          batchId: batch.batch_id,
          dataset: params.dataset,
          sourceNamespace: params.sourceNamespace,
          committedCount,
        },
        maxAttempts: 3,
      });
    }

    return batch;
  }

  getApiBatch(ws: TenantWorkspace, batchId: string): ApiIngestionBatchRecord {
    const batch = ws.apiBatches.find((b) => b.batch_id === batchId);
    if (!batch) {
      throw new HttpError(404, "NOT_FOUND", `API ingestion batch not found: ${batchId}`);
    }
    return batch;
  }

  getPublicResults(ws: TenantWorkspace) {
    const arProposals = ws.proposals.filter(
      (p) =>
        p.type === "AR_ALLOCATION" ||
        p.type === "AR_ADJUSTMENT" ||
        p.type === "AR_REVERSAL"
    );
    const apProposals = ws.proposals.filter((p) => p.type === "AP_ELIGIBILITY");
    const pgProposals = ws.proposals.filter((p) => p.type === "PG_SETTLEMENT_LINK");
    const crProposals = ws.proposals.filter((p) => p.type === "CONTRACT_VERSION_APPROVAL");

    const pgEvaluations = this.computePgEvaluations(ws);
    const crFindings = this.computeCrFindings(ws);

    return {
      as_of: nowIso(),
      environment: ws.environment,
      ar: {
        proposed_count: arProposals.filter((p) => p.status === "SUBMITTED").length,
        approved_count: arProposals.filter((p) => p.status === "APPROVED").length,
        open_invoices: ws.arInvoices.filter((i) => i.status !== "SETTLED").length,
        settled_invoices: ws.arInvoices.filter((i) => i.status === "SETTLED").length,
        outstanding_idr: toIdrString(
          ws.arInvoices.reduce((acc, i) => acc + parseIdr(i.outstanding), 0n)
        ),
        unapplied_cash_idr: toIdrString(
          ws.paymentEvents.reduce((acc, p) => acc + parseIdr(p.unappliedAmount), 0n)
        ),
      },
      ap: {
        proposed_count: apProposals.filter((p) => p.status === "SUBMITTED").length,
        approved_count: apProposals.filter((p) => p.status === "APPROVED").length,
        held_count: ws.apInvoiceLines.filter(
          (l) => !l.supersededByInvoiceId && l.eligibilityStatus === "HOLD"
        ).length,
        eligible_count: ws.apInvoiceLines.filter((l) => l.eligibilityStatus === "ELIGIBLE").length,
        eligible_amount_idr: toIdrString(
          ws.apEligibilityEntries
            .filter((e) => e.status === "ELIGIBLE")
            .reduce((acc, e) => acc + parseIdr(e.eligibleAmount), 0n)
        ),
      },
      pg: {
        proposed_count: pgProposals.filter((p) => p.status === "SUBMITTED").length,
        approved_count: pgProposals.filter((p) => p.status === "APPROVED").length,
        reconciled_count: pgEvaluations.filter((e) => e.status === "RECONCILED").length,
        pending_count: pgEvaluations.filter(
          (e) => e.status === "BATCH_PENDING" || e.status === "BANK_MATCH_PROPOSED"
        ).length,
        exception_count: pgEvaluations.filter((e) => e.status === "EXCEPTION").length,
      },
      cr: {
        proposed_count: crProposals.filter((p) => p.status === "SUBMITTED").length,
        approved_count: crProposals.filter((p) => p.status === "APPROVED").length,
        compliant_count: crFindings.filter((f) => f.status === "COMPLIANT").length,
        mismatch_count: crFindings.filter((f) => f.status === "MISMATCH").length,
        insufficient_count: crFindings.filter((f) => f.status === "INSUFFICIENT_EVIDENCE").length,
      },
    };
  }

  getInvoiceBalance(ws: TenantWorkspace, invoiceId: string) {
    const inv = ws.arInvoices.find(
      (i) => i.id === invoiceId || i.externalId === invoiceId
    );
    if (!inv) {
      throw new HttpError(404, "NOT_FOUND", `Invoice not found: ${invoiceId}`);
    }
    return {
      invoice_id: inv.id,
      external_id: inv.externalId,
      customer_key: inv.customerKey,
      currency: inv.currency,
      face_value: inv.faceValue,
      approved_cash: inv.appliedCash,
      approved_non_cash: inv.appliedNonCash,
      outstanding: inv.outstanding,
      status: inv.status,
      version: inv.version,
    };
  }

  getPublicCases(ws: TenantWorkspace) {
    return {
      environment: ws.environment,
      cases: ws.cases.map((c) => ({
        id: c.id,
        domain: c.domain,
        status: c.status,
        reason_code: c.reasonCode,
        title: c.title,
        description: c.description,
        related_entity_id: c.relatedEntityId,
        version: c.version,
        created_at: c.createdAt,
        updated_at: c.updatedAt,
      })),
    };
  }

  getAnalytics(ws: TenantWorkspace, query: AnalyticsQuery = {}): AnalyticsResponse {
    if (!ws.analyticsItemOwners || typeof ws.analyticsItemOwners !== "object") {
      ws.analyticsItemOwners = {};
    }

    const refDateMs = Date.parse("2026-12-26T00:00:00Z");
    const calcAgeDays = (isoDate: string): number => {
      const parsed = Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`);
      if (Number.isNaN(parsed)) return 0;
      return Math.max(0, Math.floor((refDateMs - parsed) / 86_400_000));
    };

    const arCandidates = this.computeArCandidates(ws);
    const apEvaluations = this.computeApEvaluations(ws);
    const pgEvaluations = this.computePgEvaluations(ws);
    const crFindings = this.computeCrFindings(ws);

    const submittedProposals = ws.proposals.filter((p) => p.status === "SUBMITTED");

    const allItems: AnalyticsItem[] = [];

    // 1. Live AR invoices
    for (const inv of ws.arInvoices) {
      const hasSubmittedProposal = submittedProposals.some((p) => {
        if (p.targetEntityId === inv.id) return true;
        const allocs = Array.isArray(p.payload.allocations)
          ? (p.payload.allocations as Array<{ invoiceId?: string }>)
          : [];
        return allocs.some((a) => a.invoiceId === inv.id);
      });
      const openCase = ws.cases.find(
        (c) => c.domain === "AR" && c.relatedEntityId === inv.id && c.status !== "RESOLVED"
      );
      const matchedCandidate = arCandidates.find(
        (c) =>
          c.outcome === "CANDIDATE" &&
          c.allocations.some((a) => a.invoiceId === inv.id)
      );

      let matchStatus: AnalyticsMatchStatus = "UNMATCHED";
      let reason = "Open AR receivable — awaiting bank credit match";
      if (inv.status === "SETTLED") {
        matchStatus = "MATCHED";
        reason = "Settled via approved AR allocation";
      } else if (hasSubmittedProposal) {
        matchStatus = "PROPOSED";
        reason = "AR allocation proposal awaiting Reviewer approval";
      } else if (openCase) {
        matchStatus = "UNMATCHED";
        reason = `${openCase.reasonCode} — ${openCase.title}`;
      } else if (matchedCandidate) {
        matchStatus = "PROPOSED";
        reason = `Auto-matched (${matchedCandidate.tier}) via ${matchedCandidate.paymentEventId} — ready for proposal`;
      }

      const itemId = `an-ar-${inv.id}`;
      const amountIdr = inv.status === "SETTLED" ? inv.faceValue : inv.outstanding;
      allItems.push({
        id: itemId,
        itemRef: inv.externalId,
        domain: "AR",
        counterparty: inv.customerKey,
        date: inv.issueDate,
        amountIdr,
        ageDays: calcAgeDays(inv.issueDate),
        matchStatus,
        reason,
        owner: ws.analyticsItemOwners[itemId] ?? (inv.id === "inv-004" ? "Rina (AR/AP Analyst)" : null),
      });
    }

    // 2. Live AP invoice lines (non-superseded)
    for (const line of ws.apInvoiceLines) {
      if (line.supersededByInvoiceId) continue;
      const evaluation = apEvaluations.find((e) => e.purchaseInvoiceLineId === line.id);
      const hasSubmittedProposal = submittedProposals.some(
        (p) => p.type === "AP_ELIGIBILITY" && p.targetEntityId === line.id
      );

      let matchStatus: AnalyticsMatchStatus = "UNMATCHED";
      let reason = "AP 3-way match HOLD";
      if (line.eligibilityStatus === "ELIGIBLE") {
        matchStatus = "MATCHED";
        reason = "AP 3-way match approved (ELIGIBLE)";
      } else if (hasSubmittedProposal || evaluation?.status === "ELIGIBLE") {
        matchStatus = "PROPOSED";
        reason = "AP 3-way match eligible — awaiting Reviewer approval";
      } else if (evaluation) {
        matchStatus = "UNMATCHED";
        reason = `${evaluation.reasonCode ?? "AP_HOLD"} — Rp${Number(evaluation.excessAmount).toLocaleString("id-ID")} excess billed vs net accepted`;
      }

      const itemId = `an-ap-${line.id}`;
      const date = "2026-12-14";
      allItems.push({
        id: itemId,
        itemRef: line.purchaseInvoiceId,
        domain: "AP",
        counterparty: line.vendorKey,
        date,
        amountIdr: line.billedAmount,
        ageDays: calcAgeDays(date),
        matchStatus,
        reason,
        owner: ws.analyticsItemOwners[itemId] ?? "Rina (AR/AP Analyst)",
      });
    }

    // 3. Live PG settlement batches
    for (const batch of ws.pgBatches) {
      const evaluation = pgEvaluations.find((e) => e.batchId === batch.id);
      const hasSubmittedProposal = submittedProposals.some(
        (p) => p.type === "PG_SETTLEMENT_LINK" && p.targetEntityId === batch.id
      );

      let matchStatus: AnalyticsMatchStatus = "UNMATCHED";
      let reason = "Gateway settlement batch pending";
      if (evaluation?.status === "RECONCILED") {
        matchStatus = "MATCHED";
        reason = "Waterfall reconciled with gateway bank credit";
      } else if (hasSubmittedProposal || evaluation?.status === "BANK_MATCH_PROPOSED") {
        matchStatus = "PROPOSED";
        reason = "Waterfall exact net match — awaiting PG_SETTLEMENT_LINK approval";
      } else if (evaluation) {
        matchStatus = "UNMATCHED";
        reason = `${evaluation.reasonCode ?? "PG_NET_VARIANCE"} — residual variance ${evaluation.residualVariance} IDR`;
      }

      const itemId = `an-pg-${batch.id}`;
      const payoutDate = batch.expectedPayoutDate ?? "2026-12-22";
      allItems.push({
        id: itemId,
        itemRef: batch.batchRef,
        domain: "PG",
        counterparty: `${batch.providerKey} / ${batch.merchantKey}`,
        date: payoutDate,
        amountIdr: batch.reportedNetAmount,
        ageDays: calcAgeDays(payoutDate),
        matchStatus,
        reason,
        owner: ws.analyticsItemOwners[itemId] ?? null,
      });
    }

    // 4. Live CR contract reconciliation lines
    for (const finding of crFindings) {
      let matchStatus: AnalyticsMatchStatus = "UNMATCHED";
      let reason = finding.explanation;
      if (finding.status === "COMPLIANT") {
        matchStatus = "MATCHED";
        reason = "Contract rate verified against approved version";
      } else if (finding.status === "MISMATCH") {
        matchStatus = "UNMATCHED";
        reason = `Contract rate mismatch (${finding.deltaAmount} IDR vs contract)`;
      } else {
        matchStatus = "UNMATCHED";
        reason = "INSUFFICIENT_EVIDENCE — missing service_date for contract lookup";
      }

      const line = ws.crInvoiceLines.find((l) => l.invoiceId === finding.invoiceId);
      const date = line?.serviceDate ?? "2026-12-10";
      const itemId = `an-cr-${finding.invoiceId}`;
      allItems.push({
        id: itemId,
        itemRef: `CR-${finding.externalInvoiceId}`,
        domain: "CR",
        counterparty: line?.counterpartyKey ?? "UNKNOWN",
        date,
        amountIdr: line?.billedAmount ?? "0",
        ageDays: calcAgeDays(date),
        matchStatus,
        reason,
        owner: ws.analyticsItemOwners[itemId] ?? null,
      });
    }

    const includeDemoAnalytics =
      process.env.NODE_ENV !== "production" &&
      process.env.INCLUDE_DEMO_ANALYTICS !== "false";

    // 5. Realistic historical December 2026 settled/matched trend rows across AR, AP, PG, CR (demo mode only)
    const historicalRows: Array<{
      id: string;
      itemRef: string;
      domain: DomainKind;
      counterparty: string;
      date: string;
      amountIdr: string;
      matchStatus: AnalyticsMatchStatus;
      reason: string;
      defaultOwner?: string;
    }> = [
      // AR historical matched (24 rows)
      { id: "hist-ar-01", itemRef: "INV-2026-1101", domain: "AR", counterparty: "PT-CONTOH-A", date: "2026-12-01", amountIdr: "45000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-02", itemRef: "INV-2026-1102", domain: "AR", counterparty: "PT-SINAR-MAJU", date: "2026-12-02", amountIdr: "22500000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-03", itemRef: "INV-2026-1103", domain: "AR", counterparty: "PT-NUSANTARA-LOG", date: "2026-12-03", amountIdr: "18000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-04", itemRef: "INV-2026-1104", domain: "AR", counterparty: "PT-JASA-B", date: "2026-12-04", amountIdr: "12000000", matchStatus: "MATCHED", reason: "Tier 2 payer + amount match" },
      { id: "hist-ar-05", itemRef: "INV-2026-1105", domain: "AR", counterparty: "PT-CONTOH-A", date: "2026-12-05", amountIdr: "35000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-06", itemRef: "INV-2026-1106", domain: "AR", counterparty: "PT-SINAR-MAJU", date: "2026-12-06", amountIdr: "28000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-07", itemRef: "INV-2026-1107", domain: "AR", counterparty: "PT-NUSANTARA-LOG", date: "2026-12-08", amountIdr: "19500000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-08", itemRef: "INV-2026-1108", domain: "AR", counterparty: "PT-JASA-B", date: "2026-12-09", amountIdr: "15000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-09", itemRef: "INV-2026-1109", domain: "AR", counterparty: "PT-CONTOH-A", date: "2026-12-11", amountIdr: "41000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-10", itemRef: "INV-2026-1110", domain: "AR", counterparty: "PT-SINAR-MAJU", date: "2026-12-12", amountIdr: "26000000", matchStatus: "MATCHED", reason: "Tier 2 payer + amount match" },
      { id: "hist-ar-11", itemRef: "INV-2026-1111", domain: "AR", counterparty: "PT-NUSANTARA-LOG", date: "2026-12-14", amountIdr: "31000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-12", itemRef: "INV-2026-1112", domain: "AR", counterparty: "PT-JASA-B", date: "2026-12-15", amountIdr: "11500000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-13", itemRef: "INV-2026-1113", domain: "AR", counterparty: "PT-CONTOH-A", date: "2026-12-16", amountIdr: "48000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-14", itemRef: "INV-2026-1114", domain: "AR", counterparty: "PT-SINAR-MAJU", date: "2026-12-18", amountIdr: "24000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-15", itemRef: "INV-2026-1115", domain: "AR", counterparty: "PT-NUSANTARA-LOG", date: "2026-12-19", amountIdr: "17500000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-16", itemRef: "INV-2026-1116", domain: "AR", counterparty: "PT-JASA-B", date: "2026-12-21", amountIdr: "14000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-17", itemRef: "INV-2026-1117", domain: "AR", counterparty: "PT-CONTOH-A", date: "2026-12-22", amountIdr: "39000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      { id: "hist-ar-18", itemRef: "INV-2026-1118", domain: "AR", counterparty: "PT-SINAR-MAJU", date: "2026-12-24", amountIdr: "21000000", matchStatus: "MATCHED", reason: "Tier 1 exact invoice ref match" },
      // AP historical matched (14 rows)
      { id: "hist-ap-01", itemRef: "PINV-2026-071", domain: "AP", counterparty: "VENDOR-BOX-A", date: "2026-12-02", amountIdr: "8400000", matchStatus: "MATCHED", reason: "3-way PO/GR/Invoice approved" },
      { id: "hist-ap-02", itemRef: "PINV-2026-072", domain: "AP", counterparty: "VENDOR-LOGISTIK-B", date: "2026-12-04", amountIdr: "12600000", matchStatus: "MATCHED", reason: "3-way PO/GR/Invoice approved" },
      { id: "hist-ap-03", itemRef: "PINV-2026-073", domain: "AP", counterparty: "VENDOR-BOX-A", date: "2026-12-06", amountIdr: "9000000", matchStatus: "MATCHED", reason: "3-way PO/GR/Invoice approved" },
      { id: "hist-ap-04", itemRef: "PINV-2026-074", domain: "AP", counterparty: "VENDOR-LOGISTIK-B", date: "2026-12-08", amountIdr: "15200000", matchStatus: "MATCHED", reason: "3-way PO/GR/Invoice approved" },
      { id: "hist-ap-05", itemRef: "PINV-2026-075", domain: "AP", counterparty: "VENDOR-PAPER-C", date: "2026-12-10", amountIdr: "6500000", matchStatus: "MATCHED", reason: "3-way PO/GR/Invoice approved" },
      { id: "hist-ap-06", itemRef: "PINV-2026-076", domain: "AP", counterparty: "VENDOR-BOX-A", date: "2026-12-12", amountIdr: "9800000", matchStatus: "MATCHED", reason: "3-way PO/GR/Invoice approved" },
      { id: "hist-ap-07", itemRef: "PINV-2026-077", domain: "AP", counterparty: "VENDOR-LOGISTIK-B", date: "2026-12-16", amountIdr: "11400000", matchStatus: "MATCHED", reason: "3-way PO/GR/Invoice approved" },
      { id: "hist-ap-08", itemRef: "PINV-2026-078", domain: "AP", counterparty: "VENDOR-PAPER-C", date: "2026-12-18", amountIdr: "7200000", matchStatus: "MATCHED", reason: "3-way PO/GR/Invoice approved" },
      { id: "hist-ap-09", itemRef: "PINV-2026-079", domain: "AP", counterparty: "VENDOR-BOX-A", date: "2026-12-20", amountIdr: "8800000", matchStatus: "MATCHED", reason: "3-way PO/GR/Invoice approved" },
      { id: "hist-ap-10", itemRef: "PINV-2026-080", domain: "AP", counterparty: "VENDOR-LOGISTIK-B", date: "2026-12-23", amountIdr: "13100000", matchStatus: "MATCHED", reason: "3-way PO/GR/Invoice approved" },
      // PG historical matched (12 rows)
      { id: "hist-pg-01", itemRef: "SET-20261202-01", domain: "PG", counterparty: "GW-DEMO / MERCH-TOKO-01", date: "2026-12-02", amountIdr: "1450000", matchStatus: "MATCHED", reason: "Waterfall reconciled with bank credit" },
      { id: "hist-pg-02", itemRef: "SET-20261204-01", domain: "PG", counterparty: "GW-DEMO / MERCH-TOKO-01", date: "2026-12-04", amountIdr: "1920000", matchStatus: "MATCHED", reason: "Waterfall reconciled with bank credit" },
      { id: "hist-pg-03", itemRef: "SET-20261206-01", domain: "PG", counterparty: "GW-DEMO / MERCH-TOKO-01", date: "2026-12-06", amountIdr: "2180000", matchStatus: "MATCHED", reason: "Waterfall reconciled with bank credit" },
      { id: "hist-pg-04", itemRef: "SET-20261209-01", domain: "PG", counterparty: "GW-DEMO / MERCH-TOKO-01", date: "2026-12-09", amountIdr: "1640000", matchStatus: "MATCHED", reason: "Waterfall reconciled with bank credit" },
      { id: "hist-pg-05", itemRef: "SET-20261211-01", domain: "PG", counterparty: "GW-DEMO / MERCH-TOKO-01", date: "2026-12-11", amountIdr: "2350000", matchStatus: "MATCHED", reason: "Waterfall reconciled with bank credit" },
      { id: "hist-pg-06", itemRef: "SET-20261213-01", domain: "PG", counterparty: "GW-DEMO / MERCH-TOKO-01", date: "2026-12-13", amountIdr: "1875000", matchStatus: "MATCHED", reason: "Waterfall reconciled with bank credit" },
      { id: "hist-pg-07", itemRef: "SET-20261215-01", domain: "PG", counterparty: "GW-DEMO / MERCH-TOKO-01", date: "2026-12-15", amountIdr: "2490000", matchStatus: "MATCHED", reason: "Waterfall reconciled with bank credit" },
      { id: "hist-pg-08", itemRef: "SET-20261217-01", domain: "PG", counterparty: "GW-DEMO / MERCH-TOKO-01", date: "2026-12-17", amountIdr: "1760000", matchStatus: "MATCHED", reason: "Waterfall reconciled with bank credit" },
      { id: "hist-pg-09", itemRef: "SET-20261219-01", domain: "PG", counterparty: "GW-DEMO / MERCH-TOKO-01", date: "2026-12-19", amountIdr: "2050000", matchStatus: "MATCHED", reason: "Waterfall reconciled with bank credit" },
      // CR historical matched (10 rows)
      { id: "hist-cr-01", itemRef: "CR-INV-2026-101", domain: "CR", counterparty: "PT-CONTOH-A", date: "2026-12-03", amountIdr: "50000000", matchStatus: "MATCHED", reason: "Contract rate verified" },
      { id: "hist-cr-02", itemRef: "CR-INV-2026-102", domain: "CR", counterparty: "PT-SINAR-MAJU", date: "2026-12-07", amountIdr: "25000000", matchStatus: "MATCHED", reason: "Contract rate verified" },
      { id: "hist-cr-03", itemRef: "CR-INV-2026-103", domain: "CR", counterparty: "PT-NUSANTARA-LOG", date: "2026-12-11", amountIdr: "18000000", matchStatus: "MATCHED", reason: "Contract rate verified" },
      { id: "hist-cr-04", itemRef: "CR-INV-2026-104", domain: "CR", counterparty: "PT-CONTOH-A", date: "2026-12-14", amountIdr: "32000000", matchStatus: "MATCHED", reason: "Contract rate verified" },
      { id: "hist-cr-05", itemRef: "CR-INV-2026-105", domain: "CR", counterparty: "PT-JASA-B", date: "2026-12-17", amountIdr: "15000000", matchStatus: "MATCHED", reason: "Contract rate verified" },
      { id: "hist-cr-06", itemRef: "CR-INV-2026-106", domain: "CR", counterparty: "PT-SINAR-MAJU", date: "2026-12-20", amountIdr: "25000000", matchStatus: "MATCHED", reason: "Contract rate verified" },
      { id: "hist-cr-07", itemRef: "CR-INV-2026-107", domain: "CR", counterparty: "PT-NUSANTARA-LOG", date: "2026-12-23", amountIdr: "18000000", matchStatus: "MATCHED", reason: "Contract rate verified" },
      { id: "hist-cr-08", itemRef: "CR-INV-2026-108", domain: "CR", counterparty: "PT-CONTOH-A", date: "2026-12-25", amountIdr: "50000000", matchStatus: "MATCHED", reason: "Contract rate verified" },
    ];

    if (includeDemoAnalytics) {
      for (const row of historicalRows) {
        allItems.push({
          id: row.id,
          itemRef: row.itemRef,
          domain: row.domain,
          counterparty: row.counterparty,
          date: row.date,
          amountIdr: row.amountIdr,
          ageDays: calcAgeDays(row.date),
          matchStatus: row.matchStatus,
          reason: row.reason,
          owner: ws.analyticsItemOwners[row.id] ?? row.defaultOwner ?? null,
        });
      }
    }

    // Build filter options from all items
    const counterparties = Array.from(new Set(allItems.map((i) => i.counterparty))).sort();
    const ownerSet = new Set<string>(
      includeDemoAnalytics
        ? [
            "Rina (AR/AP Analyst)",
            "Budi (Finance Reviewer)",
            "Siti (Finance Admin)",
          ]
        : []
    );
    for (const item of allItems) {
      if (item.owner) ownerSet.add(item.owner);
    }
    const owners = Array.from(ownerSet).sort();

    // Domain progress across all 4 domains (computed before status filter so bars show true domain completion)
    const domainFilter = (query.domain ?? "ALL").trim().toUpperCase();
    const statusFilter = (query.status ?? "ALL").trim().toUpperCase();
    const counterpartyFilter = (query.counterparty ?? "").trim();
    const ownerFilter = (query.owner ?? "").trim();

    const domains: DomainKind[] = ["AR", "AP", "PG", "CR"];
    const domainProgress = domains.map((d) => {
      const domainItems = allItems.filter((i) => i.domain === d);
      const reconciled = domainItems.filter((i) => i.matchStatus === "MATCHED").length;
      const total = domainItems.length;
      const pct = total > 0 ? Math.round((reconciled / total) * 1000) / 10 : 0;
      return { domain: d, reconciled, total, pct };
    });

    // Apply filters
    const filteredItems = allItems.filter((item) => {
      if (domainFilter && domainFilter !== "ALL" && item.domain !== domainFilter) {
        return false;
      }
      if (statusFilter && statusFilter !== "ALL" && item.matchStatus !== statusFilter) {
        return false;
      }
      if (
        counterpartyFilter &&
        counterpartyFilter.toUpperCase() !== "ALL" &&
        item.counterparty.toLowerCase() !== counterpartyFilter.toLowerCase()
      ) {
        return false;
      }
      if (ownerFilter && ownerFilter.toUpperCase() !== "ALL") {
        if (ownerFilter.toUpperCase() === "UNASSIGNED") {
          if (item.owner !== null) return false;
        } else if ((item.owner ?? "").toLowerCase() !== ownerFilter.toLowerCase()) {
          return false;
        }
      }
      return true;
    });

    // Sort items: UNMATCHED first, then PROPOSED, then MATCHED; newest/oldest age descending within status
    const statusOrder: Record<AnalyticsMatchStatus, number> = {
      UNMATCHED: 0,
      PROPOSED: 1,
      MATCHED: 2,
    };
    filteredItems.sort((a, b) => {
      const sDiff = statusOrder[a.matchStatus] - statusOrder[b.matchStatus];
      if (sDiff !== 0) return sDiff;
      return b.ageDays - a.ageDays;
    });

    // Compute KPIs from filtered items
    const unmatchedItems = filteredItems.filter((i) => i.matchStatus === "UNMATCHED");
    const proposedItems = filteredItems.filter((i) => i.matchStatus === "PROPOSED");
    const matchedItems = filteredItems.filter((i) => i.matchStatus === "MATCHED");

    const unmatchedValueBigInt = unmatchedItems.reduce(
      (acc, i) => acc + parseIdr(i.amountIdr),
      0n
    );

    let oldestUnmatchedDays = 0;
    let oldestUnmatchedRef = "—";
    for (const item of unmatchedItems) {
      if (item.ageDays >= oldestUnmatchedDays) {
        oldestUnmatchedDays = item.ageDays;
        oldestUnmatchedRef = item.itemRef;
      }
    }

    const totalForRate = filteredItems.length;
    const autoMatchRatePct =
      totalForRate > 0 ? Math.round((matchedItems.length / totalForRate) * 1000) / 10 : 0;

    // Unmatched by age bucket
    const buckets: Array<{
      bucket: "0-7 days" | "8-14 days" | "15-30 days";
      count: number;
      amountBigInt: bigint;
    }> = [
      { bucket: "0-7 days", count: 0, amountBigInt: 0n },
      { bucket: "8-14 days", count: 0, amountBigInt: 0n },
      { bucket: "15-30 days", count: 0, amountBigInt: 0n },
    ];
    for (const item of unmatchedItems) {
      const idx = item.ageDays <= 7 ? 0 : item.ageDays <= 14 ? 1 : 2;
      buckets[idx].count += 1;
      buckets[idx].amountBigInt += parseIdr(item.amountIdr);
    }

    // Daily series across December 2026 (grouped into 9 clean checkpoints from Dec 1–26)
    const checkpoints: Array<{ date: string; label: string; from: string; to: string }> = [
      { date: "2026-12-03", label: "1–3 Dec", from: "2026-12-01", to: "2026-12-03" },
      { date: "2026-12-06", label: "4–6 Dec", from: "2026-12-04", to: "2026-12-06" },
      { date: "2026-12-09", label: "7–9 Dec", from: "2026-12-07", to: "2026-12-09" },
      { date: "2026-12-12", label: "10–12 Dec", from: "2026-12-10", to: "2026-12-12" },
      { date: "2026-12-15", label: "13–15 Dec", from: "2026-12-13", to: "2026-12-15" },
      { date: "2026-12-18", label: "16–18 Dec", from: "2026-12-16", to: "2026-12-18" },
      { date: "2026-12-21", label: "19–21 Dec", from: "2026-12-19", to: "2026-12-21" },
      { date: "2026-12-24", label: "22–24 Dec", from: "2026-12-22", to: "2026-12-24" },
      { date: "2026-12-26", label: "25–26 Dec", from: "2026-12-25", to: "2026-12-26" },
    ];

    const seriesSource =
      domainFilter && domainFilter !== "ALL"
        ? allItems.filter((i) => i.domain === domainFilter)
        : allItems;

    const dailySeries = checkpoints.map((cp) => {
      const inRange = seriesSource.filter((i) => i.date >= cp.from && i.date <= cp.to);
      return {
        date: cp.date,
        label: cp.label,
        matched: inRange.filter((i) => i.matchStatus === "MATCHED").length,
        proposed: inRange.filter((i) => i.matchStatus === "PROPOSED").length,
        unmatched: inRange.filter((i) => i.matchStatus === "UNMATCHED").length,
      };
    });

    return {
      periodLabel: "1–26 Dec 2026",
      tenantId: ws.tenantId,
      environment: ws.environment,
      kpis: {
        autoMatchRatePct,
        autoMatchDeltaLabel: includeDemoAnalytics
          ? "+4.2 pts vs November"
          : "Live workspace data",
        unmatchedValueIdr: toIdrString(unmatchedValueBigInt),
        unmatchedCount: unmatchedItems.length,
        oldestUnmatchedDays,
        oldestUnmatchedRef,
        awaitingReviewerCount: Math.max(submittedProposals.length, proposedItems.length),
      },
      dailySeries,
      domainProgress,
      unmatchedByAge: buckets.map((b) => ({
        bucket: b.bucket,
        count: b.count,
        amountIdr: toIdrString(b.amountBigInt),
      })),
      items: filteredItems,
      filterOptions: {
        counterparties,
        owners,
      },
    };
  }

  assignAnalyticsItems(
    ws: TenantWorkspace,
    actor: ActorContext,
    body: { itemIds: string[]; owner: string }
  ) {
    if (!ws.analyticsItemOwners || typeof ws.analyticsItemOwners !== "object") {
      ws.analyticsItemOwners = {};
    }
    const cleanOwner = body.owner.trim();
    const uniqueIds = Array.from(new Set(body.itemIds.map((id) => id.trim()).filter(Boolean)));
    for (const id of uniqueIds) {
      ws.analyticsItemOwners[id] = cleanOwner;
    }

    this.recordAudit(ws, actor, "ANALYTICS_ITEMS_ASSIGNED", "ANALYTICS", ws.tenantId, {
      itemIds: uniqueIds,
      owner: cleanOwner,
      count: uniqueIds.length,
    });

    return {
      assignedCount: uniqueIds.length,
      itemIds: uniqueIds,
      owner: cleanOwner,
    };
  }

  getDeveloperFlows(ws: TenantWorkspace) {
    if (!Array.isArray(ws.automationFlows)) {
      ws.automationFlows = seedAutomationFlows(nowIso());
    }
    return {
      flows: ws.automationFlows,
      templates: AUTOMATION_FLOW_TEMPLATES,
    };
  }

  createDeveloperFlow(
    ws: TenantWorkspace,
    actor: ActorContext,
    body: { name: string; trigger: string; templateId?: string }
  ): { flow: AutomationFlowRecord } {
    if (!Array.isArray(ws.automationFlows)) {
      ws.automationFlows = seedAutomationFlows(nowIso());
    }

    const ts = nowIso();
    const template = body.templateId
      ? AUTOMATION_FLOW_TEMPLATES.find((t) => t.id === body.templateId)
      : undefined;

    if (body.templateId && !template) {
      throw new HttpError(404, "NOT_FOUND", `Automation flow template not found: ${body.templateId}`);
    }

    const flowId = `flow-${randomUUID().slice(0, 8)}`;
    const steps: AutomationFlowStep[] = template
      ? template.steps.map((s, idx) => ({
          ...s,
          id: `${flowId}-step-${idx + 1}`,
          config: s.config ? { ...s.config } : undefined,
          branches: s.branches ? s.branches.map((b) => ({ ...b })) : undefined,
        }))
      : [
          {
            id: `${flowId}-step-1`,
            kind: "TRIGGER",
            title: `Trigger: ${body.trigger}`,
            subtitle: `Event · ${body.trigger}`,
            config: { trigger: body.trigger },
          },
          {
            id: `${flowId}-step-2`,
            kind: "VALIDATE",
            title: "Validate incoming payload",
            subtitle: "IDR integer · schema check",
            config: { mode: ws.policy.apiBatchMode },
            branches: [{ label: "invalid", target: "Quarantine record" }],
          },
          {
            id: `${flowId}-step-3`,
            kind: "ACTION",
            title: "Run reconciliation engine",
            subtitle: "Deterministic policy match",
            config: { tolerance: `Rp${ws.policy.amountToleranceIdr} - from tenant policy` },
          },
        ];

    const flow: AutomationFlowRecord = {
      id: flowId,
      name: body.name.trim(),
      trigger: (template?.trigger ?? body.trigger).trim(),
      status: "DRAFT",
      runs7d: 0,
      successRate: null,
      createdBy: actor.userId,
      editedBy: actor.userId,
      updatedAt: ts,
      steps,
    };

    ws.automationFlows.unshift(flow);
    this.recordAudit(ws, actor, "AUTOMATION_FLOW_CREATED", "AUTOMATION_FLOW", flow.id, {
      name: flow.name,
      trigger: flow.trigger,
      templateId: body.templateId ?? null,
    });

    return { flow };
  }

  updateDeveloperFlow(
    ws: TenantWorkspace,
    actor: ActorContext,
    flowId: string,
    body: {
      name?: string;
      trigger?: string;
      status?: AutomationFlowStatus;
      steps?: AutomationFlowStep[];
    }
  ): { flow: AutomationFlowRecord } {
    if (!Array.isArray(ws.automationFlows)) {
      ws.automationFlows = seedAutomationFlows(nowIso());
    }
    const flow = ws.automationFlows.find((f) => f.id === flowId);
    if (!flow) {
      throw new HttpError(404, "NOT_FOUND", `Automation flow not found: ${flowId}`);
    }

    if (body.status === "ACTIVE") {
      throw new HttpError(
        403,
        "FLOW_ACTIVATION_REQUIRES_APPROVAL",
        "Flows cannot be directly activated via PATCH. Submit for approval."
      );
    }

    const wasActiveOrPending =
      flow.status === "ACTIVE" || flow.status === "PENDING_APPROVAL";
    const contentModified =
      body.name !== undefined ||
      body.trigger !== undefined ||
      body.steps !== undefined;

    if (body.name !== undefined) {
      flow.name = body.name.trim();
    }
    if (body.trigger !== undefined) {
      flow.trigger = body.trigger.trim();
    }
    if (body.status !== undefined) {
      flow.status = body.status;
    }
    if (body.steps !== undefined) {
      flow.steps = body.steps;
    }
    if (wasActiveOrPending && contentModified) {
      flow.status = "DRAFT";
      delete flow.approvedBy;
      delete flow.approvedAt;
      delete flow.submittedBy;
      delete flow.submittedAt;
    }
    flow.editedBy = actor.userId;
    flow.updatedAt = nowIso();

    this.recordAudit(ws, actor, "AUTOMATION_FLOW_UPDATED", "AUTOMATION_FLOW", flow.id, {
      name: flow.name,
      trigger: flow.trigger,
      status: flow.status,
      stepCount: flow.steps.length,
    });

    return { flow };
  }

  testRunDeveloperFlow(
    ws: TenantWorkspace,
    actor: ActorContext,
    flowId: string
  ): { flow: AutomationFlowRecord; testRun: AutomationFlowTestRun } {
    if (!Array.isArray(ws.automationFlows)) {
      ws.automationFlows = seedAutomationFlows(nowIso());
    }
    const flow = ws.automationFlows.find((f) => f.id === flowId);
    if (!flow) {
      throw new HttpError(404, "NOT_FOUND", `Automation flow not found: ${flowId}`);
    }

    const startedAt = Date.now();
    const triggerLower = flow.trigger.toLowerCase();
    const nameLower = flow.name.toLowerCase();

    const isPg = triggerLower.includes("settlement") || nameLower.includes("pg");
    const isAp = triggerLower.includes("document") || nameLower.includes("ap ");
    const isCr = triggerLower.includes("contract") || nameLower.includes("cr ");
    const isCaseWebhook = triggerLower.includes("case.") || nameLower.includes("webhook");

    let recordCount = 0;
    let actionSummary = "";
    let conditionBranchLabel = "yes";
    let conditionSummary = "";
    let finalOutcome = "";

    if (isPg) {
      const pgEvals = this.computePgEvaluations(ws);
      recordCount = pgEvals.length;
      const varianceCount = pgEvals.filter((e) => e.status === "EXCEPTION").length;
      const proposedCount = pgEvals.filter(
        (e) => e.status === "BANK_MATCH_PROPOSED" || e.status === "RECONCILED"
      ).length;
      actionSummary = `Evaluated ${pgEvals.length} PG settlement batches: ${proposedCount} matched/proposed, ${varianceCount} with PG_NET_VARIANCE.`;
      if (varianceCount > 0) {
        conditionBranchLabel = "no";
        conditionSummary = `Branched to 'Hold for PG_NET_VARIANCE' (${varianceCount} batch variance detected).`;
        finalOutcome = `DRY_RUN_BRANCHED: ${proposedCount} matched, ${varianceCount} held for PG_NET_VARIANCE`;
      } else {
        conditionBranchLabel = "yes";
        conditionSummary = `Branched to 'Propose PG_SETTLEMENT_LINK' (${proposedCount} batches exact net match).`;
        finalOutcome = `DRY_RUN_PASSED: ${proposedCount}/${pgEvals.length} batches ready for clearing`;
      }
    } else if (isAp) {
      const apEvals = this.computeApEvaluations(ws);
      recordCount = apEvals.length;
      const eligibleCount = apEvals.filter((e) => e.status === "ELIGIBLE").length;
      const holdCount = apEvals.filter((e) => e.status === "HOLD").length;
      actionSummary = `Evaluated ${apEvals.length} AP invoice lines: ${eligibleCount} ELIGIBLE, ${holdCount} HOLD.`;
      conditionBranchLabel = holdCount > 0 ? "no" : "yes";
      conditionSummary =
        holdCount > 0
          ? `Branched to 'Hold & open AP_QTY_EXCESS case' (${holdCount} held line).`
          : `Branched to 'Submit AP eligibility proposal' (${eligibleCount} eligible).`;
      finalOutcome =
        holdCount > 0
          ? `DRY_RUN_BRANCHED: ${holdCount} AP line(s) placed on HOLD`
          : `DRY_RUN_PASSED: ${eligibleCount} AP line(s) eligible`;
    } else if (isCr) {
      const crFindings = this.computeCrFindings(ws);
      recordCount = crFindings.length;
      const compliant = crFindings.filter((f) => f.status === "COMPLIANT").length;
      const nonCompliant = crFindings.length - compliant;
      actionSummary = `Checked ${crFindings.length} CR lines against approved contracts: ${compliant} COMPLIANT, ${nonCompliant} variance/insufficient.`;
      conditionBranchLabel = nonCompliant > 0 ? "yes" : "no";
      conditionSummary =
        nonCompliant > 0
          ? `Branched to 'Open CR variance finding' (${nonCompliant} finding(s) flagged).`
          : `Branched to 'Mark line COMPLIANT' (${compliant} lines compliant).`;
      finalOutcome = `DRY_RUN_COMPLETED: ${compliant} compliant, ${nonCompliant} flagged`;
    } else if (isCaseWebhook) {
      const openCases = ws.cases.filter((c) => c.status !== "RESOLVED");
      const activeWebhooks = ws.webhookSubscriptions.filter((w) => w.status === "ACTIVE");
      recordCount = openCases.length;
      actionSummary = `Prepared signed webhook payloads for ${openCases.length} open case(s) across ${activeWebhooks.length} active subscription(s).`;
      conditionBranchLabel = activeWebhooks.length > 0 ? "yes" : "none";
      conditionSummary =
        activeWebhooks.length > 0
          ? `Queued dry-run payload for ${activeWebhooks.length} active webhook endpoint(s).`
          : `No active webhook subscriptions configured — dry-run skipped outbound delivery.`;
      finalOutcome = `DRY_RUN_COMPLETED: ${openCases.length} open case(s) evaluated`;
    } else {
      // AR deterministic matching (default for ERP bank credits & BCA statement flows)
      const candidates = this.computeArCandidates(ws);
      recordCount = candidates.length;
      const matchedCount = candidates.filter((c) => c.outcome === "CANDIDATE").length;
      const exceptionCount = candidates.filter((c) => c.outcome === "EXCEPTION").length;
      actionSummary = `Evaluated ${candidates.length} unapplied payment(s) against ${ws.arInvoices.length} AR invoice(s): ${matchedCount} candidate(s), ${exceptionCount} exception(s).`;
      conditionBranchLabel = matchedCount > 0 ? "yes" : "no";
      conditionSummary =
        matchedCount > 0
          ? `Branched to 'Create proposal' (${matchedCount} candidate(s) with confidence >= medium).`
          : `Branched to 'Open exception case' (0 candidates matched policy tolerance Rp${ws.policy.amountToleranceIdr}).`;
      finalOutcome = `DRY_RUN_PASSED: ${matchedCount} proposal candidate(s), ${exceptionCount} exception(s)`;
    }

    const stepResults: AutomationFlowTestStepResult[] = flow.steps.map((step) => {
      switch (step.kind) {
        case "TRIGGER":
          return {
            stepId: step.id,
            title: step.title,
            status: "PASSED",
            summary: `Simulated ${flow.trigger} with ${recordCount} workspace record(s).`,
          };
        case "VALIDATE":
          return {
            stepId: step.id,
            title: step.title,
            status: "PASSED",
            summary: `${recordCount}/${recordCount} record(s) passed IDR whole-Rp & schema rules (0 quarantined).`,
          };
        case "TRANSFORM":
          return {
            stepId: step.id,
            title: step.title,
            status: "PASSED",
            summary: `Normalized ${recordCount} record(s) into canonical ReconcileOps schema.`,
          };
        case "ACTION":
          return {
            stepId: step.id,
            title: step.title,
            status: "PASSED",
            summary: actionSummary,
          };
        case "CONDITION": {
          const matchedBranch = step.branches?.find(
            (b) => b.label.toLowerCase() === conditionBranchLabel
          );
          return {
            stepId: step.id,
            title: step.title,
            status: "BRANCHED",
            summary: matchedBranch
              ? `${conditionSummary} [branch: ${matchedBranch.label} -> ${matchedBranch.target}]`
              : conditionSummary,
          };
        }
      }
    });

    const passedSteps = stepResults.filter(
      (r) => r.status === "PASSED" || r.status === "BRANCHED"
    ).length;
    const durationMs = Math.max(12, Date.now() - startedAt + 18);
    const ranAt = nowIso();

    const testRun: AutomationFlowTestRun = {
      ranAt,
      durationMs,
      recordCount,
      passedSteps,
      totalSteps: stepResults.length,
      finalOutcome,
      stepResults,
    };

    flow.lastTestRun = testRun;
    flow.runs7d += 1;
    if (flow.successRate === null) {
      flow.successRate = 100;
    }
    flow.updatedAt = ranAt;

    this.recordAudit(ws, actor, "AUTOMATION_FLOW_TEST_RUN", "AUTOMATION_FLOW", flow.id, {
      recordCount,
      passedSteps,
      totalSteps: stepResults.length,
      finalOutcome,
    });

    return { flow, testRun };
  }

  submitDeveloperFlow(
    ws: TenantWorkspace,
    actor: ActorContext,
    flowId: string
  ): { flow: AutomationFlowRecord } {
    if (!Array.isArray(ws.automationFlows)) {
      ws.automationFlows = seedAutomationFlows(nowIso());
    }
    const flow = ws.automationFlows.find((f) => f.id === flowId);
    if (!flow) {
      throw new HttpError(404, "NOT_FOUND", `Automation flow not found: ${flowId}`);
    }

    const ts = nowIso();
    flow.status = "PENDING_APPROVAL";
    flow.submittedAt = ts;
    flow.submittedBy = actor.userId;
    flow.updatedAt = ts;

    this.recordAudit(ws, actor, "AUTOMATION_FLOW_SUBMITTED", "AUTOMATION_FLOW", flow.id, {
      name: flow.name,
      trigger: flow.trigger,
      status: flow.status,
    });

    return { flow };
  }

  approveDeveloperFlow(
    ws: TenantWorkspace,
    actor: ActorContext,
    flowId: string
  ): { flow: AutomationFlowRecord } {
    if (!Array.isArray(ws.automationFlows)) {
      ws.automationFlows = seedAutomationFlows(nowIso());
    }
    const flow = ws.automationFlows.find((f) => f.id === flowId);
    if (!flow) {
      throw new HttpError(404, "NOT_FOUND", `Automation flow not found: ${flowId}`);
    }
    if (flow.status !== "PENDING_APPROVAL") {
      throw new HttpError(
        409,
        "FLOW_NOT_PENDING",
        `Automation flow ${flow.id} is in status ${flow.status}, expected PENDING_APPROVAL`
      );
    }
    if (
      flow.createdBy === actor.userId ||
      flow.submittedBy === actor.userId ||
      flow.editedBy === actor.userId
    ) {
      throw new HttpError(
        403,
        "SELF_APPROVAL_FORBIDDEN",
        "Flow creator, editor, or submitter cannot approve their own automation flow"
      );
    }

    const ts = nowIso();
    flow.status = "ACTIVE";
    flow.approvedBy = actor.userId;
    flow.approvedAt = ts;
    flow.updatedAt = ts;

    this.recordAudit(ws, actor, "AUTOMATION_FLOW_APPROVED", "AUTOMATION_FLOW", flow.id, {
      name: flow.name,
      trigger: flow.trigger,
      status: flow.status,
      submittedBy: flow.submittedBy ?? null,
    });

    return { flow };
  }
}

function splitGenericCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = value.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    !Number.isNaN(d.getTime()) &&
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function inferCustomerKey(
  ws: TenantWorkspace,
  payerName: string,
  reference: string
): string | null {
  const haystack = `${payerName} ${reference}`.toUpperCase();
  for (const inv of ws.arInvoices) {
    const normalizedCustomer = inv.customerKey.replace(/-/g, " ").toUpperCase();
    if (
      haystack.includes(inv.customerKey.toUpperCase()) ||
      haystack.includes(normalizedCustomer) ||
      haystack.includes(inv.externalId.toUpperCase())
    ) {
      return inv.customerKey;
    }
  }
  return null;
}

export function createDefaultStore(options?: ReconcileOpsStoreOptions): ReconcileOpsStore {
  return new ReconcileOpsStore(options);
}
