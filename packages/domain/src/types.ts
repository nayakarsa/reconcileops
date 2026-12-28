export type Environment = "SANDBOX" | "PRODUCTION";

export type Role = "ADMIN" | "ANALYST" | "REVIEWER" | "VIEWER" | "DEVELOPER";

export type DomainKind = "AR" | "AP" | "PG" | "CR";

export type ApiBatchMode = "STRICT" | "QUARANTINE_INVALID";

export type RoundingPolicy = "QUARANTINE_FRACTIONAL" | "HALF_UP";

export type InvoiceType = "SALES" | "PURCHASE";

export type TaxBasis = "EXCLUSIVE" | "INCLUSIVE" | "EXEMPT";

export type InvoiceBalanceStatus = "OPEN" | "PARTIAL" | "SETTLED";

export type ProposalStatus =
  | "PROPOSED_DRAFT"
  | "SUBMITTED"
  | "APPROVED"
  | "REJECTED"
  | "STALE";

export type ProposalType =
  | "AR_ALLOCATION"
  | "AR_ADJUSTMENT"
  | "AR_REVERSAL"
  | "AP_ELIGIBILITY"
  | "PG_SETTLEMENT_LINK"
  | "CONTRACT_VERSION_APPROVAL"
  | "POLICY_CHANGE"
  | "CASE_RESOLUTION";

export type CrFindingStatus =
  | "COMPLIANT"
  | "MISMATCH"
  | "INSUFFICIENT_EVIDENCE"
  | "UNSUPPORTED";

export type ContractVersionStatus =
  | "UPLOADED"
  | "REVIEW_REQUIRED"
  | "APPROVED"
  | "REJECTED";

export type PgBatchStatus =
  | "BATCH_PENDING"
  | "BANK_MATCH_PROPOSED"
  | "RECONCILED"
  | "EXCEPTION";

export type AdjustmentCategory =
  | "PPH23"
  | "BANK_FEE"
  | "CREDIT_NOTE"
  | "OTHER";

export type ApEligibilityStatus =
  | "HOLD"
  | "INSUFFICIENT_EVIDENCE"
  | "UNSUPPORTED"
  | "ELIGIBLE";

export type CaseStatus =
  | "OPEN"
  | "IN_REVIEW"
  | "RESOLUTION_SUBMITTED"
  | "RESOLVED"
  | "REOPENED";

export type BankCreditUsageClass = "UNCLASSIFIED" | "DIRECT" | "GATEWAY";

export type MatchEvidenceTier = "HIGH" | "MEDIUM" | "SUGGESTED_DEDUCTION";

export type ReasonCode =
  | "AP_QTY_EXCESS"
  | "AP_PRICE_MISMATCH"
  | "AP_RECEIPT_MISSING"
  | "AP_REVISION_REQUIRED"
  | "AP_UNIT_MISMATCH"
  | "AR_AMBIGUOUS"
  | "AR_SUBSET_TRUNCATED"
  | "AR_UNMATCHED"
  | "AR_SUGGESTED_PPH23"
  | "AR_SUGGESTED_BANK_FEE"
  | "PG_TX_MISSING"
  | "PG_FEE_UNVERIFIED"
  | "PG_NET_VARIANCE"
  | "PG_BANK_PENDING"
  | "PG_BANK_OVERDUE"
  | "PG_DOUBLE_USE"
  | "CR_PRICE_MISMATCH"
  | "CR_INSUFFICIENT_EVIDENCE"
  | "CR_UNSUPPORTED"
  | "IMPORT_CORRECTION_REQUIRED";

export interface TenantPolicy {
  tenantId: string;
  enabledDomains: DomainKind[];
  amountToleranceIdr: string; // BigInt string, default "0"
  roundingPolicy: RoundingPolicy;
  apiBatchMode: ApiBatchMode;
  pph23SuggestionEnabled: boolean;
  bankFeeMinIdr: string;
  bankFeeMaxIdr: string;
}

export interface ActorContext {
  tenantId: string;
  environment: Environment;
  userId: string;
  userName: string;
  roles: Role[];
  isServiceAccount?: boolean;
}
