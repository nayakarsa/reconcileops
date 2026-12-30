export type DemoUser =
  | "analyst-1"
  | "reviewer-1"
  | "admin-1"
  | "viewer-1"
  | "dev-1";

export type DemoEnv = "PRODUCTION" | "SANDBOX";

export interface DemoUserOption {
  id: DemoUser;
  email: string;
  name: string;
  role: "ANALYST" | "REVIEWER" | "ADMIN" | "VIEWER" | "DEVELOPER";
  badgeColor: string;
  description: string;
}

export const DEMO_USERS: DemoUserOption[] = [
  {
    id: "analyst-1",
    email: "analyst@reconcileops.id",
    name: "Finance Analyst",
    role: "ANALYST",
    badgeColor: "bg-blue-100 text-blue-800 border-blue-200",
    description: "Can run matching, upload CSV/AI drafts, submit proposals",
  },
  {
    id: "reviewer-1",
    email: "reviewer@reconcileops.id",
    name: "Finance Reviewer",
    role: "REVIEWER",
    badgeColor: "bg-emerald-100 text-emerald-800 border-emerald-200",
    description: "Can approve/reject proposals (maker-checker enforced)",
  },
  {
    id: "admin-1",
    email: "admin@reconcileops.id",
    name: "Admin",
    role: "ADMIN",
    badgeColor: "bg-purple-100 text-purple-800 border-purple-200",
    description: "Full operational & policy administration",
  },
  {
    id: "viewer-1",
    email: "viewer@reconcileops.id",
    name: "Auditor / Viewer",
    role: "VIEWER",
    badgeColor: "bg-slate-100 text-slate-700 border-slate-200",
    description: "Read-only access to ledgers, audit trail, and exports",
  },
  {
    id: "dev-1",
    email: "dev@reconcileops.id",
    name: "Developer",
    role: "DEVELOPER",
    badgeColor: "bg-amber-100 text-amber-800 border-amber-200",
    description: "Technical integration & sandbox testing role",
  },
];

export const STORAGE_USER_KEY = "reconcileops_demo_user";
export const STORAGE_ENV_KEY = "reconcileops_demo_env";
export const STORAGE_SESSION_TOKEN_KEY = "reconcileops_session_token";

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

export const SHOW_DEMO_UI =
  process.env.NODE_ENV !== "production" ||
  process.env.NEXT_PUBLIC_ENABLE_DEMO_UI === "true";

export function getStoredSessionToken(): string | null {
  if (typeof window === "undefined") return null;
  const localToken = window.localStorage.getItem(STORAGE_SESSION_TOKEN_KEY);
  if (localToken && localToken.trim().length > 0) return localToken;
  const sessionToken = window.sessionStorage.getItem(STORAGE_SESSION_TOKEN_KEY);
  return sessionToken && sessionToken.trim().length > 0 ? sessionToken : null;
}

export function setStoredSessionToken(token: string, persist = true): void {
  if (typeof window === "undefined") return;
  if (persist) {
    window.localStorage.setItem(STORAGE_SESSION_TOKEN_KEY, token);
    window.sessionStorage.removeItem(STORAGE_SESSION_TOKEN_KEY);
  } else {
    window.sessionStorage.setItem(STORAGE_SESSION_TOKEN_KEY, token);
    window.localStorage.removeItem(STORAGE_SESSION_TOKEN_KEY);
  }
}

export function clearStoredSessionToken(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(STORAGE_SESSION_TOKEN_KEY);
  window.sessionStorage.removeItem(STORAGE_SESSION_TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;

  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getStoredDemoContext(): { user: DemoUser; env: DemoEnv } {
  if (typeof window === "undefined") {
    return { user: "analyst-1", env: "PRODUCTION" };
  }
  const rawUser = window.localStorage.getItem(STORAGE_USER_KEY) as DemoUser | null;
  const rawEnv = window.localStorage.getItem(STORAGE_ENV_KEY) as DemoEnv | null;
  const validUser = DEMO_USERS.some((u) => u.id === rawUser)
    ? (rawUser as DemoUser)
    : "analyst-1";
  const validEnv: DemoEnv = rawEnv === "SANDBOX" ? "SANDBOX" : "PRODUCTION";
  return { user: validUser, env: validEnv };
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { demoUser?: DemoUser; demoEnv?: DemoEnv } = {}
): Promise<T> {
  const stored = getStoredDemoContext();
  const sessionToken = getStoredSessionToken();
  const user = options.demoUser ?? stored.user;
  const env = options.demoEnv ?? stored.env;

  const headers = new Headers(options.headers);
  if (sessionToken) {
    headers.set("x-session-token", sessionToken);
  } else {
    headers.set("x-demo-user", user);
  }
  headers.set("x-demo-env", env);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    credentials: "include",
    headers,
    cache: "no-store",
  });

  if (!res.ok) {
    let message = `HTTP ${res.status} ${res.statusText}`;
    let code: string | undefined;
    let details: unknown;
    try {
      const errBody = (await res.json()) as Record<string, unknown>;
      if (typeof errBody.message === "string") {
        message = errBody.message;
      } else if (typeof errBody.error === "string") {
        message = errBody.error;
      }
      if (typeof errBody.code === "string") {
        code = errBody.code;
      }
      details = errBody;
    } catch {
      const txt = await res.text().catch(() => "");
      if (txt) message = txt;
    }
    throw new ApiError(res.status, message, code, details);
  }

  const data = (await res.json()) as T;

  const method = (options.method ?? "GET").toUpperCase();
  if (
    typeof window !== "undefined" &&
    method !== "GET" &&
    method !== "HEAD" &&
    (path.startsWith("/internal/v1/proposals") ||
      path.startsWith("/internal/v1/cases"))
  ) {
    window.dispatchEvent(new CustomEvent("reconcileops:notifications-refresh"));
  }

  return data;
}

export async function downloadAuditCsv(
  demoUser?: DemoUser,
  demoEnv?: DemoEnv
): Promise<void> {
  const stored = getStoredDemoContext();
  const sessionToken = getStoredSessionToken();
  const user = demoUser ?? stored.user;
  const env = demoEnv ?? stored.env;

  const headers: Record<string, string> = {
    "x-demo-env": env,
  };
  if (sessionToken) {
    headers["x-session-token"] = sessionToken;
  } else {
    headers["x-demo-user"] = user;
  }

  const res = await fetch(`${API_BASE_URL}/internal/v1/reports/export.csv`, {
    method: "GET",
    credentials: "include",
    headers,
    cache: "no-store",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new ApiError(res.status, text || `Export failed (${res.status})`);
  }

  const blob = await res.blob();
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `reconcileops-export-${env.toLowerCase()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
}

/**
 * Formats an IDR BigInt/numeric string with Indonesian dot thousand separators.
 * Example: "50000000" -> "Rp50.000.000", "-1000000" -> "-Rp1.000.000"
 */
export function formatIdr(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "Rp0";
  const raw = String(value).trim();
  if (!/^-?\d+$/.test(raw)) {
    const num = Number(raw);
    if (Number.isNaN(num)) return `Rp${raw}`;
    const neg = num < 0;
    const formatted = Math.abs(Math.trunc(num))
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return `${neg ? "-" : ""}Rp${formatted}`;
  }
  const neg = raw.startsWith("-");
  const digits = neg ? raw.slice(1) : raw;
  const normalized = digits.replace(/^0+(?=\d)/, "") || "0";
  const grouped = normalized.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "-" : ""}Rp${grouped}`;
}

export function formatJakartaTime(iso?: string | null): string {
  if (!iso) return "-";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date) + " WIB";
}

// ============================================================================
// API Response Contracts
// ============================================================================

export interface OverviewResponse {
  tenantId: string;
  environment: DemoEnv;
  ar: {
    totalFaceValue: string;
    appliedCash: string;
    appliedNonCash: string;
    outstanding: string;
    unappliedCash: string;
  };
  ap: {
    eligibleAmount: string;
    heldAmount: string;
    excessBilledAmount: string;
  };
  pg?: {
    totalGross: string;
    totalFees: string;
    reconciledNet: string;
    pendingNet: string;
    varianceCount: number;
  };
  cr?: {
    compliantCount: number;
    mismatchCount: number;
    insufficientCount: number;
    underbillingFindingAmount: string;
  };
  openCasesCount: number;
  pendingProposalsCount: number;
}

export interface SalesInvoice {
  id: string;
  externalId: string;
  customerKey: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  faceValue: string;
  outstanding: string;
  appliedCash?: string;
  appliedNonCash?: string;
  status?: string;
  version: number;
}

export interface BankPaymentEvent {
  id: string;
  externalId: string;
  customerKey: string | null;
  bookingDate: string;
  currency: string;
  amount?: string;
  unappliedAmount: string;
  reference: string;
  payerName: string;
  version: number;
}

export interface ArCandidateAllocationLine {
  invoiceId: string;
  externalId: string;
  amount: string;
  expectedVersion: number;
}

export type AdjustmentCategory = "PPH23" | "BANK_FEE" | "CREDIT_NOTE" | "OTHER";

export interface SuggestedDeduction {
  category: AdjustmentCategory | string;
  amount: string;
  reasonCode: string;
  explanation: string;
}

export interface ArMatchCandidate {
  paymentEventId: string;
  outcome: "CANDIDATE" | "EXCEPTION";
  tier?: string;
  evidenceTier?: string;
  reasonCode?: string;
  reasonCodes?: string[];
  explanation: string;
  allocations: ArCandidateAllocationLine[];
  suggestedDeduction?: SuggestedDeduction;
  deductionCategory?: AdjustmentCategory | string;
  subsetTruncated?: boolean;
}

export interface ProposalRecord {
  id: string;
  tenantId?: string;
  type: string;
  status: string;
  proposerId?: string;
  proposerName: string;
  targetEntityId?: string;
  expectedVersion?: number;
  payload: Record<string, unknown>;
  rationale: string;
  decidedById?: string;
  decidedByName?: string;
  decidedAt?: string;
  decisionComment?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface AllocationEntry {
  id: string;
  paymentEventId: string;
  invoiceId: string;
  amount: string;
  entryKind: "ALLOCATION" | "REVERSAL" | string;
  reversesAllocationId?: string;
  proposalId: string;
  approvedBy: string;
  createdAt: string;
}

export interface AdjustmentEntry {
  id: string;
  invoiceId: string;
  category: AdjustmentCategory | string;
  amount: string;
  entryKind?: "ADJUSTMENT" | "REVERSAL" | string;
  reversesAdjustmentId?: string;
  proofArtifactId?: string;
  note?: string;
  proposalId: string;
  approvedBy: string;
  createdAt: string;
}

export interface ArStateResponse {
  invoices: SalesInvoice[];
  payments: BankPaymentEvent[];
  candidates: ArMatchCandidate[];
  allocations?: AllocationEntry[];
  adjustments?: AdjustmentEntry[];
  proposals: ProposalRecord[];
}

export interface PoLine {
  id: string;
  poRef: string;
  vendorKey: string;
  itemKey: string;
  orderedQty: number;
  unit: string;
  unitPrice: string;
  currency: string;
  taxBasis: string;
}

export interface ReceiptLine {
  id: string;
  receiptRef: string;
  poLineId: string;
  acceptedQty: number;
  returnedQty: number;
  qtyBasis: "GROSS" | "NET";
  unit: string;
  approved: boolean;
}

export interface PurchaseInvoiceLine {
  id: string;
  purchaseInvoiceId: string;
  vendorKey: string;
  poLineId: string;
  itemKey: string;
  billedQty: number;
  unit: string;
  billedUnitPrice: string;
  billedAmount: string;
  currency: string;
  taxBasis: string;
  supersedesInvoiceId?: string;
  supersededBy?: string;
}

export interface ApEvaluation {
  purchaseInvoiceLineId: string;
  poLineId: string;
  status: "HOLD" | "INSUFFICIENT_EVIDENCE" | "UNSUPPORTED" | "ELIGIBLE" | string;
  reasonCode?: string;
  orderedQty: number;
  acceptedNetQty: number;
  previouslyApprovedBilledQty: number;
  availableQty: number;
  billedQty: number;
  excessQty: number;
  eligibleAmount: string;
  billedAmount: string;
  excessAmount: string;
  explanation: string;
}

export interface ApStateResponse {
  poLines: PoLine[];
  receiptLines: ReceiptLine[];
  invoiceLines: PurchaseInvoiceLine[];
  evaluations: ApEvaluation[];
  proposals: ProposalRecord[];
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

export type IngestionDataset = (typeof INGESTION_DATASETS)[number];

export interface CsvUploadResponse {
  status: string;
  committedCount: number;
  skippedDuplicatesCount: number;
  errors: Array<{
    rowNumber?: number;
    row?: number;
    field?: string;
    message?: string;
    reason?: string;
    raw?: string;
  }>;
}

export interface DatasetCsvBatchRecord {
  batch_id: string;
  app_id: string;
  schema_version: string;
  source_namespace: string;
  dataset: IngestionDataset;
  status: "COMMITTED" | "PARTIALLY_COMMITTED" | "REJECTED";
  status_url: string;
  committed_count: number;
  skipped_duplicates: number;
  errors: Array<{
    index: number;
    external_id?: string;
    reason: string;
  }>;
  created_at: string;
}

export interface DatasetCsvUploadResponse {
  batch: DatasetCsvBatchRecord;
}

export async function uploadDatasetCsv(
  payload: {
    dataset: IngestionDataset;
    csvText: string;
    sourceNamespace: string;
    batchMode?: "STRICT" | "QUARANTINE_INVALID";
  },
  context?: { demoUser?: DemoUser; demoEnv?: DemoEnv }
): Promise<DatasetCsvUploadResponse> {
  return apiFetch<DatasetCsvUploadResponse>(
    "/internal/v1/ingestion/csv/dataset",
    {
      method: "POST",
      body: JSON.stringify(payload),
      demoUser: context?.demoUser,
      demoEnv: context?.demoEnv,
    }
  );
}

export interface AiExtractEvidence {
  field?: string;
  page?: number;
  quote?: string;
  confidence?: number;
}

export interface AiCrossCheckWarning {
  code: string;
  message: string;
}

export interface AiInvoiceCrossCheck {
  needsReview: boolean;
  status: "OK" | "NEEDS_REVIEW";
  warnings: AiCrossCheckWarning[];
}

export interface AiExtractResponse {
  artifactId: string;
  modeUsed: string;
  promptInjectionDetected: boolean;
  suspiciousInstructions?: string[];
  fields: Record<string, unknown>;
  evidence:
    | AiExtractEvidence[]
    | Record<string, { page?: number; quote?: string; confidence?: number }>;
  unknownFields: string[];
  crossCheck?: AiInvoiceCrossCheck;
  sourceKind?: string;
  pageCount?: number;
  storageBucket?: string;
  storageKey?: string;
  artifact?: {
    id: string;
    extractorMode?: string;
    storageBucket?: string;
    storageKey?: string;
  };
  extraction?: {
    extractorMode: string;
    modelUsed?: string;
    promptInjectionDetected: boolean;
    suspiciousInstructions?: string[];
    fields: Record<string, unknown>;
    evidence: AiExtractEvidence[];
    unknownFields: string[];
    crossCheck?: AiInvoiceCrossCheck;
    sourceKind?: string;
    pageCount?: number;
  };
}

export interface CaseEventItem {
  id?: string;
  action: string;
  note: string;
  actorId?: string;
  actor?: string;
  createdAt?: string;
  timestamp?: string;
}

export interface CaseItem {
  id: string;
  domain: string;
  status: string;
  reasonCode: string;
  title?: string;
  summary?: string;
  description?: string;
  referenceId?: string;
  amountIdr?: string;
  createdAt?: string;
  updatedAt?: string;
  events?: CaseEventItem[];
}

export interface CasesResponse {
  cases: CaseItem[];
}

export interface AuditEvent {
  id: string;
  timestamp: string;
  createdAt?: string;
  actorId?: string;
  actor?: string;
  actorRole?: string;
  action: string;
  entityType?: string;
  entityId?: string;
  targetType?: string;
  targetId?: string;
  target?: string;
  details?: Record<string, unknown> | null;
  reason?: string;
  environment?: string;
  metadata?: Record<string, unknown>;
}

export interface AuditResponse {
  events: AuditEvent[];
}

// ============================================================================
// Payment Gateway (PG) Settlement Contracts
// ============================================================================

export type PgBatchStatus =
  | "BATCH_PENDING"
  | "BANK_MATCH_PROPOSED"
  | "RECONCILED"
  | "EXCEPTION"
  | string;

export interface StoreTransaction {
  id: string;
  merchantKey: string;
  providerKey: string;
  orderId: string;
  paymentId: string;
  status: "CAPTURED" | "PENDING" | "REFUNDED" | string;
  grossAmount: string;
  currency: string;
  captureDate: string;
}

export interface GatewaySettlementItem {
  id: string;
  batchId: string;
  merchantKey: string;
  providerKey: string;
  paymentId: string;
  gatewayTxId: string;
  grossAmount: string;
  feeAmount: string | null;
  adjustmentAmount: string;
  netAmount: string;
  currency: string;
}

export interface GatewaySettlementBatch {
  id: string;
  batchRef: string;
  merchantKey: string;
  providerKey: string;
  expectedPayoutDate: string | null;
  payoutReference: string;
  reportedNetAmount: string;
  currency: string;
  reconciledBankCreditId?: string;
}

export interface PgBankCredit {
  id: string;
  externalId: string;
  bookingDate: string;
  amount: string;
  reference: string;
  usageClass: "UNCLASSIFIED" | "DIRECT" | "GATEWAY" | string;
}

export interface PgBatchEvaluation {
  batchId: string;
  batchRef: string;
  status: PgBatchStatus;
  reasonCode?: string;
  matchedItemCount: number;
  missingStoreTxPaymentIds: string[];
  sumGross: string;
  sumDocumentedFee: string;
  sumAdjustment: string;
  computedNet: string;
  reportedNet: string;
  matchedBankCreditId?: string;
  bankCreditAmount?: string;
  residualVariance: string;
  explanation: string;
}

export interface PgStateResponse {
  storeTransactions: StoreTransaction[];
  batches: GatewaySettlementBatch[];
  items: GatewaySettlementItem[];
  bankCredits: PgBankCredit[];
  evaluations: PgBatchEvaluation[];
  proposals: ProposalRecord[];
}

// ============================================================================
// Contracts & Contract Reconciliation (CR) Contracts
// ============================================================================

export type ContractVersionStatus =
  | "UPLOADED"
  | "REVIEW_REQUIRED"
  | "APPROVED"
  | "REJECTED"
  | string;

export type CrFindingStatus =
  | "COMPLIANT"
  | "MISMATCH"
  | "INSUFFICIENT_EVIDENCE"
  | "UNSUPPORTED"
  | string;

export interface ContractTerm {
  id: string;
  itemKey: string;
  kind: "FIXED_FEE" | "UNIT_PRICE" | "TIERED_UNSUPPORTED" | string;
  priceIdr: string;
  discountIdr: string;
  currency: string;
  taxBasis: "EXCLUSIVE" | "INCLUSIVE" | "EXEMPT" | string;
  page: number;
  quote: string;
}

export interface ContractVersion {
  id: string;
  contractRef: string;
  counterpartyKey: string;
  versionNumber: number;
  effectiveFrom: string;
  effectiveTo: string;
  status: ContractVersionStatus;
  terms: ContractTerm[];
}

export interface CrInvoiceLine {
  invoiceId: string;
  externalInvoiceId: string;
  counterpartyKey: string;
  itemKey: string;
  serviceDate: string | null;
  qty: number;
  billedAmount: string;
  currency: string;
  taxBasis: string;
}

export interface CrFinding {
  invoiceId: string;
  externalInvoiceId: string;
  contractRef: string | null;
  contractVersionId: string | null;
  status: CrFindingStatus;
  reasonCode?: string;
  expectedAmount: string | null;
  actualAmount: string;
  deltaAmount: string | null;
  evidencePage?: number;
  evidenceQuote?: string;
  explanation: string;
}

export interface CrStateResponse {
  contracts: ContractVersion[];
  invoiceLines: CrInvoiceLine[];
  findings: CrFinding[];
  proposals: ProposalRecord[];
}

// ============================================================================
// Developer Portal & Open API Contracts
// ============================================================================

export interface IntegrationApp {
  id: string;
  name: string;
  environment?: DemoEnv | string;
  status:
    | "SANDBOX"
    | "SANDBOX_ACTIVE"
    | "PRODUCTION_PENDING"
    | "PRODUCTION_ACTIVE"
    | "ACTIVE"
    | "PRODUCTION"
    | "REVOKED"
    | string;
  state?:
    | "SANDBOX_ACTIVE"
    | "PRODUCTION_PENDING"
    | "PRODUCTION_ACTIVE"
    | "REVOKED"
    | string;
  keyPrefix?: string;
  maskedKey?: string;
  sourceNamespaces: string[];
  scopes: string[];
  createdBy?: string;
  createdAt?: string;
  activatedBy?: string | null;
  activatedAt?: string | null;
  revokedAt?: string | null;
}

export interface WebhookSubscription {
  id: string;
  url: string;
  eventTypes: string[];
  status?: string;
  secretPrefix?: string;
  createdBy?: string;
  createdAt?: string;
}

export interface WebhookDelivery {
  id: string;
  subscriptionId: string;
  eventType: string;
  url?: string;
  status: "DELIVERED" | "FAILED" | "PENDING" | "REDRIVEN" | string;
  httpStatus?: number | null;
  attemptCount?: number;
  signatureHeader?: string;
  payload?: Record<string, unknown>;
  errorMessage?: string | null;
  errorSummary?: string | null;
  createdAt?: string;
  deliveredAt?: string | null;
}

export interface RecentApiBatch {
  id: string;
  batchId?: string;
  idempotencyKey?: string;
  sourceNamespace?: string;
  recordCount?: number;
  committedCount?: number;
  status: string;
  appId?: string;
  createdAt?: string;
}

export interface DeveloperStateResponse {
  apps: IntegrationApp[];
  webhooks: WebhookSubscription[];
  deliveries: WebhookDelivery[];
  recentApiBatches: RecentApiBatch[];
}

// ============================================================================
// Authentication & Async Background Jobs Contracts
// ============================================================================

export interface AuthUser {
  userId: string;
  email: string;
  userName: string;
  roles: string[];
  status?: "ACTIVE" | "PENDING" | "DISABLED";
}

export interface AuthSessionResponse {
  token: string;
  user: AuthUser;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user?: AuthUser;
  workspaceName?: string;
}

export interface BackgroundJob {
  id: string;
  environment: DemoEnv | string;
  type: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "RETRYING" | "DEAD_LETTER" | string;
  attempts: number;
  maxAttempts: number;
  nextRunAt?: string | null;
  lastError?: string | null;
  responseCode?: number | null;
  payload?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface JobsResponse {
  jobs: BackgroundJob[];
  stats: {
    queued: number;
    running: number;
    completed: number;
    retrying: number;
    deadLetter: number;
  };
}

// ============================================================================
// Dual-Control Tenant Policy Contracts
// ============================================================================

export type DomainKind = "AR" | "AP" | "PG" | "CR";
export type RoundingPolicy = "QUARANTINE_FRACTIONAL" | "HALF_UP";
export type ApiBatchMode = "STRICT" | "QUARANTINE_INVALID";

export interface TenantPolicy {
  tenantId: string;
  enabledDomains: DomainKind[];
  amountToleranceIdr: string;
  roundingPolicy: RoundingPolicy;
  apiBatchMode: ApiBatchMode;
  pph23SuggestionEnabled: boolean;
  bankFeeMinIdr?: string;
  bankFeeMaxIdr?: string;
}

export interface PolicyStateResponse {
  policy: TenantPolicy;
  proposals: ProposalRecord[];
}

// ============================================================================
// Reconciliation Analytics Contracts
// ============================================================================

export type AnalyticsMatchStatus = "ALL" | "MATCHED" | "PROPOSED" | "UNMATCHED";

export interface AnalyticsDailyBucket {
  date: string;
  label: string;
  matched: number;
  proposed: number;
  unmatched: number;
}

export interface AnalyticsDomainProgress {
  domain: DomainKind;
  reconciled: number;
  inReview: number;
  open: number;
  total: number;
  ratePct: number;
}

export interface AnalyticsAgeBucket {
  bucket: string;
  count: number;
  amountIdr: string;
}

export interface AnalyticsUnmatchedItem {
  id: string;
  itemRef: string;
  domain: DomainKind;
  counterparty: string;
  date: string;
  amountIdr: string;
  ageDays: number;
  reason: string;
  owner: string | null;
  status?: "MATCHED" | "PROPOSED" | "UNMATCHED" | string;
  caseId?: string | null;
}

export interface AnalyticsResponse {
  tenantId: string;
  environment: DemoEnv | string;
  periodLabel: string;
  kpis: {
    autoMatchRatePct: number;
    autoMatchDeltaLabel?: string;
    autoMatchSparkline?: number[];
    unmatchedValueIdr: string;
    unmatchedCount: number;
    unmatchedDomainsCount: number;
    unmatchedSparkline?: number[];
    oldestUnmatchedDays: number;
    oldestUnmatchedRef?: string | null;
    oldestSparkline?: number[];
    awaitingReviewerCount: number;
    awaitingReviewerSubtitle?: string;
    awaitingSparkline?: number[];
  };
  totals: {
    totalItems: number;
    matchedCount: number;
    proposedCount: number;
    unmatchedCount: number;
  };
  series: AnalyticsDailyBucket[];
  domainProgress: AnalyticsDomainProgress[];
  ageBuckets: AnalyticsAgeBucket[];
  unmatchedItems: AnalyticsUnmatchedItem[];
  filters?: {
    counterparties: string[];
    owners: string[];
  };
}

// ============================================================================
// Developer Automation Flows Contracts
// ============================================================================

export type FlowStepType =
  | "TRIGGER"
  | "VALIDATE"
  | "MATCH"
  | "CONDITION"
  | "PROPOSE"
  | "NOTIFY"
  | "WEBHOOK"
  | string;

export interface FlowStep {
  id: string;
  order: number;
  name: string;
  type: FlowStepType;
  config: Record<string, unknown>;
  enabled?: boolean;
}

export interface FlowTestRunStepResult {
  stepId: string;
  stepName: string;
  status: "PASSED" | "SKIPPED" | "FAILED" | "QUARANTINED" | string;
  durationMs: number;
  output?: Record<string, unknown>;
  message?: string;
}

export interface FlowTestRun {
  id: string;
  flowId: string;
  status: "COMPLETED" | "FAILED" | "RUNNING" | string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  triggeredBy?: string;
  inputSample?: Record<string, unknown>;
  stepResults: FlowTestRunStepResult[];
}

export interface AutomationFlow {
  id: string;
  name: string;
  description?: string;
  domain: DomainKind | "ALL" | string;
  triggerEvent: string;
  status: "DRAFT" | "ACTIVE" | "PAUSED" | "ARCHIVED" | string;
  environment?: DemoEnv | string;
  steps: FlowStep[];
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
  lastRunAt?: string | null;
  lastTestRun?: FlowTestRun | null;
}


const ENUM_LABELS: Record<string, string> = {
  START_REVIEW: "Start review",
  ADD_NOTE: "Note added",
  ATTACH_EVIDENCE: "Evidence attached",
  CASE_OPENED: "Case opened",
  AP_QTY_EXCESS: "Quantity excess",
  AP_PRICE_MISMATCH: "Price mismatch",
  AP_RECEIPT_MISSING: "Receipt missing",
  AP_REVISION_REQUIRED: "Revision required",
  AP_UNIT_MISMATCH: "Unit mismatch",
  AR_AMBIGUOUS: "Ambiguous match",
  AR_SUBSET_TRUNCATED: "Subset truncated",
  AR_UNMATCHED: "Unmatched",
  AR_SUGGESTED_PPH23: "Suggested PPh 23 (2%)",
  AR_SUGGESTED_BANK_FEE: "Suggested bank fee",
  PG_TX_MISSING: "Transaction missing",
  PG_FEE_UNVERIFIED: "Fee unverified",
  PG_NET_VARIANCE: "Net variance",
  PG_BANK_PENDING: "Bank credit pending",
  PG_BANK_OVERDUE: "Bank credit overdue",
  PG_DOUBLE_USE: "Double-use blocked",
  CR_PRICE_MISMATCH: "Price mismatch",
  CR_INSUFFICIENT_EVIDENCE: "Insufficient evidence",
  CR_UNSUPPORTED: "Unsupported structure",
  BANK_MATCH_PROPOSED: "Bank match proposed",
  BATCH_PENDING: "Batch pending",
  INSUFFICIENT_EVIDENCE: "Insufficient evidence",
  REVIEW_REQUIRED: "Review required",
  RESOLUTION_SUBMITTED: "Resolution submitted",
  IN_REVIEW: "In review",
  PROPOSED_DRAFT: "Proposed draft",
  PENDING_APPROVAL: "Pending approval",
  NEEDS_ATTENTION: "Needs attention",
  AR_ALLOCATION: "AR allocation",
  AR_ADJUSTMENT: "AR adjustment",
  AR_NON_CASH_ADJUSTMENT: "AR non-cash adjustment",
  AR_REVERSAL: "AR reversal",
  AP_ELIGIBILITY: "AP eligibility",
  PG_SETTLEMENT_LINK: "PG settlement link",
  CONTRACT_VERSION_APPROVAL: "Contract approval",
  POLICY_CHANGE: "Policy change",
  CASE_RESOLUTION: "Case resolution",
  WORKSPACE_SEEDED: "Workspace seeded",
  WORKSPACE_PROFILE_UPDATED: "Workspace profile updated",
  AUTH_USER_CREATED_BY_ADMIN: "Member added by admin",
  AUTH_PROFILE_UPDATED: "Profile name updated",
  SANDBOX_SAMPLE_LOADED: "Sandbox sample loaded",
  SANDBOX_RESET: "Sandbox reset",
  AUTOMATION_FLOW_TEST_RUN: "Flow test run",
  AUTOMATION_FLOW_CREATED: "Flow created",
  AUTOMATION_FLOW_SUBMITTED: "Flow submitted",
  WEBHOOK_DELIVERY: "Webhook delivery",
  INCREMENTAL_RECONCILIATION: "Incremental reconciliation",
  DEAD_LETTER: "Dead letter",
  QUARANTINE_INVALID: "Quarantine invalid rows",
  QUARANTINE_FRACTIONAL: "Quarantine fractional IDR",
  HALF_UP: "Round half up",
  HOLD: "On hold",
  ELIGIBLE: "Eligible",
  UNSUPPORTED: "Unsupported",
  COMPLIANT: "Compliant",
  MISMATCH: "Mismatch",
  COMPLETED: "Completed",
  QUEUED: "Queued",
  RUNNING: "Running",
  RETRYING: "Retrying",
  FAILED: "Failed",
  ACTIVE: "Active",
  DRAFT: "Draft",
};

const ACRONYMS = new Set(["AR", "AP", "PG", "CR", "IDR", "API", "CSV", "PO", "GR", "PDF", "HMAC", "SSRF", "WIB", "PPH"]);

/**
 * Converts raw SCREAMING_SNAKE_CASE codes into clean human-readable labels for UI display.
 */
export function formatEnumLabel(code?: string | null): string {
  if (!code) return "—";
  const trimmed = code.trim();
  if (!trimmed) return "—";
  const upper = trimmed.toUpperCase();
  if (ENUM_LABELS[upper]) return ENUM_LABELS[upper];
  if (!trimmed.includes("_") && trimmed !== upper) return trimmed;
  return trimmed
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((word, idx) => {
      const wUp = word.toUpperCase();
      if (wUp === "PPH23") return "PPh 23";
      if (ACRONYMS.has(wUp)) return wUp;
      return idx === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
    })
    .join(" ");
}
