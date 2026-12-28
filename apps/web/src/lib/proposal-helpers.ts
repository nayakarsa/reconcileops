import {
  formatIdr,
  type AdjustmentEntry,
  type AllocationEntry,
  type ArMatchCandidate,
  type BankPaymentEvent,
  type ContractVersion,
  type GatewaySettlementBatch,
  type PgBankCredit,
  type PgBatchEvaluation,
  type ProposalRecord,
  type SalesInvoice,
} from "./api";
import { isPendingProposalStatus } from "./ap-view";

// ============================================================================
// AR Proposal Helpers
// ============================================================================

export function findPendingArProposalForPayment(
  proposals: ProposalRecord[],
  paymentEventId: string
): ProposalRecord | null {
  return (
    proposals.find(
      (p) =>
        isPendingProposalStatus(p.status) &&
        typeof p.payload?.paymentEventId === "string" &&
        p.payload.paymentEventId === paymentEventId
    ) ?? null
  );
}

export function canProposeArCandidate(
  proposals: ProposalRecord[],
  candidate: Pick<ArMatchCandidate, "paymentEventId" | "outcome" | "allocations">
): boolean {
  if (candidate.outcome !== "CANDIDATE" || candidate.allocations.length === 0) {
    return false;
  }
  return findPendingArProposalForPayment(proposals, candidate.paymentEventId) === null;
}

export function findArProposalForPayment(
  proposals: ProposalRecord[],
  paymentEventId: string
): { pending: ProposalRecord | null; approved: ProposalRecord | null } {
  const matching = proposals.filter(
    (p) =>
      typeof p.payload?.paymentEventId === "string" &&
      p.payload.paymentEventId === paymentEventId
  );
  return {
    pending: matching.find((p) => isPendingProposalStatus(p.status)) ?? null,
    approved: matching.find((p) => p.status === "APPROVED") ?? null,
  };
}

export function formatAdjustmentCategoryLabel(category: string): string {
  switch (category) {
    case "PPH23":
      return "PPh 23";
    case "BANK_FEE":
      return "Bank Fee";
    case "CREDIT_NOTE":
      return "Credit Note";
    case "OTHER":
      return "Other";
    default:
      return category || "Adjustment";
  }
}

export interface ArProposalSummary {
  receiptRef: string;
  counterparty: string;
  invoiceRefs: string[];
  amountIdr: string;
  formattedAmount: string;
  summaryLabel: string;
  approveButtonLabel: string;
}

export function formatArProposalSummary(
  proposal: ProposalRecord,
  paymentById: Map<string, BankPaymentEvent>,
  invoices: SalesInvoice[] = [],
  allocations: AllocationEntry[] = [],
  adjustments: AdjustmentEntry[] = []
): ArProposalSummary {
  if (proposal.type === "AR_REVERSAL") {
    const allocationEntryId =
      typeof proposal.payload?.allocationEntryId === "string"
        ? proposal.payload.allocationEntryId
        : "";
    const alloc = allocationEntryId
      ? allocations.find((a) => a.id === allocationEntryId)
      : undefined;
    const pmt = alloc ? paymentById.get(alloc.paymentEventId) : undefined;
    const inv = alloc
      ? invoices.find((i) => i.id === alloc.invoiceId)
      : undefined;

    const receiptRef =
      pmt?.externalId ??
      alloc?.paymentEventId ??
      (allocationEntryId || proposal.id);
    const counterparty =
      pmt?.payerName ?? pmt?.customerKey ?? inv?.customerKey ?? "—";
    const invoiceRefs = inv
      ? [inv.externalId]
      : alloc?.invoiceId
      ? [alloc.invoiceId]
      : [];
    const cashAmountIdr = alloc?.amount ?? "0";
    const invoiceLabel = invoiceRefs.length > 0 ? ` → ${invoiceRefs.join(", ")}` : "";

    // Check for linked non-cash deduction(s) applied atomically by the same proposalId
    const linkedAdjustments = alloc
      ? adjustments.filter(
          (adj) =>
            adj.proposalId === alloc.proposalId &&
            adj.invoiceId === alloc.invoiceId &&
            !adj.reversesAdjustmentId &&
            /^\d+$/.test(adj.amount.trim()) &&
            BigInt(adj.amount.trim()) > 0n
        )
      : [];

    if (linkedAdjustments.length > 0) {
      let dedTotal = 0n;
      const dedParts: string[] = [];
      for (const adj of linkedAdjustments) {
        const amt = BigInt(adj.amount.trim());
        dedTotal += amt;
        dedParts.push(`${formatAdjustmentCategoryLabel(adj.category)} ${formatIdr(adj.amount)}`);
      }
      const cashBig = /^-?\d+$/.test(cashAmountIdr) ? BigInt(cashAmountIdr) : 0n;
      const totalAmountIdr = (cashBig + dedTotal).toString();
      const formattedAmount = formatIdr(totalAmountIdr);
      const summaryLabel = `${receiptRef}${invoiceLabel} · kas ${formatIdr(
        cashAmountIdr
      )} + ${dedParts.join(" + ")}`;

      return {
        receiptRef,
        counterparty,
        invoiceRefs,
        amountIdr: totalAmountIdr,
        formattedAmount,
        summaryLabel,
        approveButtonLabel: `Approve reversal ${summaryLabel}`,
      };
    }

    const formattedAmount = formatIdr(cashAmountIdr);
    const summaryLabel = `${receiptRef}${invoiceLabel} · ${formattedAmount}`;

    return {
      receiptRef,
      counterparty,
      invoiceRefs,
      amountIdr: cashAmountIdr,
      formattedAmount,
      summaryLabel,
      approveButtonLabel: `Approve reversal ${summaryLabel}`,
    };
  }

  if (proposal.type === "AR_ADJUSTMENT") {
    const invoiceId =
      typeof proposal.payload?.invoiceId === "string"
        ? proposal.payload.invoiceId
        : "";
    const inv = invoiceId
      ? invoices.find((i) => i.id === invoiceId)
      : undefined;
    const invoiceRef = inv?.externalId ?? (invoiceId || proposal.id);
    const category =
      typeof proposal.payload?.category === "string"
        ? proposal.payload.category
        : "";
    const categoryLabel = formatAdjustmentCategoryLabel(category);
    const rawAmount =
      typeof proposal.payload?.amount === "string"
        ? proposal.payload.amount.trim()
        : "";
    const amountIdr = /^-?\d+$/.test(rawAmount) ? rawAmount : "0";
    const formattedAmount = formatIdr(amountIdr);
    const summaryLabel = `${invoiceRef} · ${categoryLabel} ${formattedAmount}`;

    return {
      receiptRef: invoiceRef,
      counterparty: inv?.customerKey ?? "—",
      invoiceRefs: invoiceId ? [invoiceRef] : [],
      amountIdr,
      formattedAmount,
      summaryLabel,
      approveButtonLabel: `Approve ${summaryLabel}`,
    };
  }

  const paymentEventId =
    typeof proposal.payload?.paymentEventId === "string"
      ? proposal.payload.paymentEventId
      : "";
  const pmt = paymentEventId ? paymentById.get(paymentEventId) : undefined;
  const rawAllocs = Array.isArray(proposal.payload?.allocations)
    ? (proposal.payload.allocations as Array<Record<string, unknown>>)
    : [];

  const invoiceRefs = rawAllocs
    .map((a) => {
      const invId = typeof a.invoiceId === "string" ? a.invoiceId : "";
      if (!invId) return "";
      const serverInv = invoices.find((inv) => inv.id === invId);
      return serverInv?.externalId ?? invId;
    })
    .filter(Boolean);

  let cashTotal = 0n;
  for (const a of rawAllocs) {
    const raw = typeof a.amount === "string" ? a.amount.trim() : "";
    if (/^-?\d+$/.test(raw)) cashTotal += BigInt(raw);
  }
  const cashAmountIdr =
    cashTotal > 0n
      ? cashTotal.toString()
      : pmt?.amount ?? pmt?.unappliedAmount ?? "0";
  const receiptRef = pmt?.externalId ?? (paymentEventId || proposal.id);
  const counterparty = pmt?.payerName ?? pmt?.customerKey ?? "—";

  const rawDeduction =
    proposal.payload?.deduction &&
    typeof proposal.payload.deduction === "object" &&
    !Array.isArray(proposal.payload.deduction)
      ? (proposal.payload.deduction as Record<string, unknown>)
      : null;

  if (rawDeduction) {
    const deductionInvoiceId =
      typeof rawDeduction.invoiceId === "string" ? rawDeduction.invoiceId : "";
    const deductionInv = deductionInvoiceId
      ? invoices.find((inv) => inv.id === deductionInvoiceId)
      : undefined;
    const deductionInvRef =
      deductionInv?.externalId ?? (deductionInvoiceId || "");
    if (deductionInvRef && !invoiceRefs.includes(deductionInvRef)) {
      invoiceRefs.push(deductionInvRef);
    }

    const invoiceRef = invoiceRefs.length > 0 ? invoiceRefs.join(", ") : "—";
    const category =
      typeof rawDeduction.category === "string" ? rawDeduction.category : "";
    const categoryLabel = formatAdjustmentCategoryLabel(category);
    const rawDedAmt =
      typeof rawDeduction.amount === "string" ? rawDeduction.amount.trim() : "";
    const deductionAmountIdr = /^-?\d+$/.test(rawDedAmt) ? rawDedAmt : "0";
    const totalAmountIdr = (
      BigInt(/^-?\d+$/.test(cashAmountIdr) ? cashAmountIdr : "0") +
      BigInt(deductionAmountIdr)
    ).toString();
    const formattedAmount = formatIdr(totalAmountIdr);
    const summaryLabel = `${receiptRef} → ${invoiceRef} · kas ${formatIdr(
      cashAmountIdr
    )} + ${categoryLabel} ${formatIdr(deductionAmountIdr)}`;

    return {
      receiptRef,
      counterparty,
      invoiceRefs,
      amountIdr: totalAmountIdr,
      formattedAmount,
      summaryLabel,
      approveButtonLabel: `Approve ${summaryLabel}`,
    };
  }

  const formattedAmount = formatIdr(cashAmountIdr);
  const summaryLabel = `${receiptRef} · ${formattedAmount}`;

  return {
    receiptRef,
    counterparty,
    invoiceRefs,
    amountIdr: cashAmountIdr,
    formattedAmount,
    summaryLabel,
    approveButtonLabel: `Approve ${summaryLabel}`,
  };
}

// ============================================================================
// PG Proposal Helpers
// ============================================================================

export function findPgProposalForBatch(
  proposals: ProposalRecord[],
  batchId: string
): { pending: ProposalRecord | null; approved: ProposalRecord | null } {
  const matching = proposals.filter(
    (p) =>
      p.type === "PG_SETTLEMENT_LINK" &&
      typeof p.payload?.batchId === "string" &&
      p.payload.batchId === batchId
  );
  return {
    pending: matching.find((p) => isPendingProposalStatus(p.status)) ?? null,
    approved: matching.find((p) => p.status === "APPROVED") ?? null,
  };
}

export interface PgProposalSummary {
  batchRef: string;
  counterparty: string;
  bankCreditRef: string;
  amountIdr: string;
  formattedAmount: string;
  approveButtonLabel: string;
}

export function formatPgProposalSummary(
  proposal: ProposalRecord,
  batches: GatewaySettlementBatch[],
  evaluations: PgBatchEvaluation[],
  bankCredits: PgBankCredit[]
): PgProposalSummary {
  const batchId =
    typeof proposal.payload?.batchId === "string"
      ? proposal.payload.batchId
      : "";
  const bankCreditId =
    typeof proposal.payload?.bankCreditId === "string"
      ? proposal.payload.bankCreditId
      : "";

  const batch = batches.find((b) => b.id === batchId);
  const ev = evaluations.find((e) => e.batchId === batchId);
  const bank = bankCredits.find((b) => b.id === bankCreditId);

  const batchRef = ev?.batchRef ?? batch?.batchRef ?? (batchId || proposal.id);
  const counterparty = batch
    ? `${batch.providerKey} · ${batch.merchantKey}`
    : "—";
  const bankCreditRef = bank?.externalId ?? (bankCreditId || "—");
  const amountIdr =
    ev?.computedNet ?? batch?.reportedNetAmount ?? bank?.amount ?? "0";
  const formattedAmount = formatIdr(amountIdr);

  return {
    batchRef,
    counterparty,
    bankCreditRef,
    amountIdr,
    formattedAmount,
    approveButtonLabel: `Approve ${batchRef} · ${formattedAmount}`,
  };
}

// ============================================================================
// Contracts (CR) Proposal Helpers
// ============================================================================

export function findContractProposalForVersion(
  proposals: ProposalRecord[],
  contractVersionId: string
): { pending: ProposalRecord | null; approved: ProposalRecord | null } {
  const matching = proposals.filter(
    (p) =>
      typeof p.payload?.contractVersionId === "string" &&
      p.payload.contractVersionId === contractVersionId
  );
  return {
    pending: matching.find((p) => isPendingProposalStatus(p.status)) ?? null,
    approved: matching.find((p) => p.status === "APPROVED") ?? null,
  };
}

export interface ContractProposalSummary {
  contractLabel: string;
  counterparty: string;
  effectiveRange: string;
  amountIdr: string;
  formattedAmount: string;
  approveButtonLabel: string;
}

export function formatContractProposalSummary(
  proposal: ProposalRecord,
  contracts: ContractVersion[]
): ContractProposalSummary {
  const contractVersionId =
    typeof proposal.payload?.contractVersionId === "string"
      ? proposal.payload.contractVersionId
      : "";
  const cv = contracts.find((c) => c.id === contractVersionId);

  const contractLabel = cv
    ? `${cv.contractRef} v${cv.versionNumber}`
    : contractVersionId || proposal.id;
  const counterparty = cv?.counterpartyKey ?? "—";
  const effectiveRange = cv ? `${cv.effectiveFrom} – ${cv.effectiveTo}` : "—";

  let total = 0n;
  for (const term of cv?.terms ?? []) {
    const raw = (term.priceIdr ?? "").trim();
    if (/^-?\d+$/.test(raw)) total += BigInt(raw);
  }
  const amountIdr = total.toString();
  const formattedAmount = formatIdr(amountIdr);

  return {
    contractLabel,
    counterparty,
    effectiveRange,
    amountIdr,
    formattedAmount,
    approveButtonLabel: `Approve ${contractLabel} · ${formattedAmount}`,
  };
}
