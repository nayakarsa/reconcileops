import {
  parseIdr,
  toIdrString,
  type ContractVersionStatus,
  type CrFindingStatus,
  type ReasonCode,
  type TaxBasis,
} from "@reconcileops/domain";

export interface ContractTermInput {
  id: string;
  itemKey: string;
  kind: "FIXED_FEE" | "UNIT_PRICE" | "TIERED_UNSUPPORTED";
  priceIdr: string; // BigInt string
  discountIdr: string; // BigInt string, default "0"
  currency: string;
  taxBasis: TaxBasis;
  page: number;
  quote: string;
}

export interface ContractVersionInput {
  id: string;
  contractRef: string;
  counterpartyKey: string;
  versionNumber: number;
  effectiveFrom: string; // YYYY-MM-DD
  effectiveTo: string; // YYYY-MM-DD
  status: ContractVersionStatus;
  terms: ContractTermInput[];
}

export interface CrInvoiceLineInput {
  invoiceId: string;
  externalInvoiceId: string;
  counterpartyKey: string;
  itemKey: string;
  serviceDate: string | null; // YYYY-MM-DD
  qty: number;
  billedAmount: string; // BigInt string IDR
  currency: string;
  taxBasis: TaxBasis;
}

export interface CrFindingResult {
  invoiceId: string;
  externalInvoiceId: string;
  contractRef: string | null;
  contractVersionId: string | null;
  status: CrFindingStatus;
  reasonCode?: ReasonCode;
  expectedAmount: string | null;
  actualAmount: string;
  deltaAmount: string | null; // actual - expected (negative = possible underbilling)
  evidencePage?: number;
  evidenceQuote?: string;
  explanation: string;
}

export function hasOverlappingApprovedPeriod(
  existingVersions: ContractVersionInput[],
  candidate: Pick<ContractVersionInput, "id" | "contractRef" | "counterpartyKey" | "effectiveFrom" | "effectiveTo">
): boolean {
  return existingVersions.some(
    (v) =>
      v.id !== candidate.id &&
      v.status === "APPROVED" &&
      v.contractRef === candidate.contractRef &&
      v.counterpartyKey === candidate.counterpartyKey &&
      v.effectiveFrom <= candidate.effectiveTo &&
      v.effectiveTo >= candidate.effectiveFrom
  );
}

export function evaluateContractReconciliation(
  invoiceLine: CrInvoiceLineInput,
  contractVersions: ContractVersionInput[]
): CrFindingResult {
  const actualAmt = parseIdr(invoiceLine.billedAmount);

  if (!invoiceLine.serviceDate) {
    return {
      invoiceId: invoiceLine.invoiceId,
      externalInvoiceId: invoiceLine.externalInvoiceId,
      contractRef: null,
      contractVersionId: null,
      status: "INSUFFICIENT_EVIDENCE",
      reasonCode: "CR_INSUFFICIENT_EVIDENCE",
      expectedAmount: null,
      actualAmount: toIdrString(actualAmt),
      deltaAmount: null,
      explanation: `Missing service_date on ${invoiceLine.externalInvoiceId}; cannot determine effective contract version`,
    };
  }

  const matchingVersions = contractVersions.filter(
    (cv) =>
      cv.status === "APPROVED" &&
      cv.counterpartyKey === invoiceLine.counterpartyKey &&
      cv.effectiveFrom <= invoiceLine.serviceDate! &&
      cv.effectiveTo >= invoiceLine.serviceDate!
  );

  if (matchingVersions.length === 0) {
    return {
      invoiceId: invoiceLine.invoiceId,
      externalInvoiceId: invoiceLine.externalInvoiceId,
      contractRef: null,
      contractVersionId: null,
      status: "INSUFFICIENT_EVIDENCE",
      reasonCode: "CR_INSUFFICIENT_EVIDENCE",
      expectedAmount: null,
      actualAmount: toIdrString(actualAmt),
      deltaAmount: null,
      explanation: `No APPROVED contract version effective on ${invoiceLine.serviceDate} for ${invoiceLine.counterpartyKey}`,
    };
  }

  if (matchingVersions.length > 1) {
    return {
      invoiceId: invoiceLine.invoiceId,
      externalInvoiceId: invoiceLine.externalInvoiceId,
      contractRef: null,
      contractVersionId: null,
      status: "INSUFFICIENT_EVIDENCE",
      reasonCode: "CR_INSUFFICIENT_EVIDENCE",
      expectedAmount: null,
      actualAmount: toIdrString(actualAmt),
      deltaAmount: null,
      explanation: `Ambiguous overlapping approved contracts for ${invoiceLine.counterpartyKey} on ${invoiceLine.serviceDate}`,
    };
  }

  const version = matchingVersions[0];
  const term = version.terms.find((t) => t.itemKey === invoiceLine.itemKey);

  if (!term) {
    return {
      invoiceId: invoiceLine.invoiceId,
      externalInvoiceId: invoiceLine.externalInvoiceId,
      contractRef: version.contractRef,
      contractVersionId: version.id,
      status: "INSUFFICIENT_EVIDENCE",
      reasonCode: "CR_INSUFFICIENT_EVIDENCE",
      expectedAmount: null,
      actualAmount: toIdrString(actualAmt),
      deltaAmount: null,
      explanation: `No approved term for item ${invoiceLine.itemKey} in ${version.contractRef} v${version.versionNumber}`,
    };
  }

  if (
    term.kind === "TIERED_UNSUPPORTED" ||
    term.currency !== invoiceLine.currency ||
    term.taxBasis !== invoiceLine.taxBasis
  ) {
    return {
      invoiceId: invoiceLine.invoiceId,
      externalInvoiceId: invoiceLine.externalInvoiceId,
      contractRef: version.contractRef,
      contractVersionId: version.id,
      status: "UNSUPPORTED",
      reasonCode: "CR_UNSUPPORTED",
      expectedAmount: null,
      actualAmount: toIdrString(actualAmt),
      deltaAmount: null,
      evidencePage: term.page,
      evidenceQuote: term.quote,
      explanation: `Unsupported pricing structure or tax basis mismatch (${term.kind}, ${term.taxBasis} vs ${invoiceLine.taxBasis})`,
    };
  }

  const price = parseIdr(term.priceIdr);
  const discount = parseIdr(term.discountIdr);
  const expected =
    term.kind === "FIXED_FEE"
      ? price - discount
      : BigInt(Math.round(invoiceLine.qty)) * price - discount;

  const delta = actualAmt - expected;

  if (delta === 0n) {
    return {
      invoiceId: invoiceLine.invoiceId,
      externalInvoiceId: invoiceLine.externalInvoiceId,
      contractRef: version.contractRef,
      contractVersionId: version.id,
      status: "COMPLIANT",
      expectedAmount: toIdrString(expected),
      actualAmount: toIdrString(actualAmt),
      deltaAmount: "0",
      evidencePage: term.page,
      evidenceQuote: term.quote,
      explanation: `Billed Rp${actualAmt.toString()} matches approved contract ${version.contractRef} v${version.versionNumber}`,
    };
  }

  const direction = delta < 0n ? "possible underbilling" : "possible overbilling";
  return {
    invoiceId: invoiceLine.invoiceId,
    externalInvoiceId: invoiceLine.externalInvoiceId,
    contractRef: version.contractRef,
    contractVersionId: version.id,
    status: "MISMATCH",
    reasonCode: "CR_PRICE_MISMATCH",
    expectedAmount: toIdrString(expected),
    actualAmount: toIdrString(actualAmt),
    deltaAmount: toIdrString(delta),
    evidencePage: term.page,
    evidenceQuote: term.quote,
    explanation: `Contract mismatch (${direction}): expected Rp${expected.toString()} vs billed Rp${actualAmt.toString()} (delta Rp${delta.toString()}). Finding only — does not mutate AR ledger.`,
  };
}
