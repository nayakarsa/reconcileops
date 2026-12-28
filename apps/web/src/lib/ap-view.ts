import {
  formatIdr,
  type ApEvaluation,
  type ApStateResponse,
  type PoLine,
  type ProposalRecord,
  type PurchaseInvoiceLine,
  type ReceiptLine,
} from "./api";

export const PENDING_PROPOSAL_STATUSES = new Set([
  "PENDING_APPROVAL",
  "SUBMITTED",
  "PROPOSED_DRAFT",
]);

export function isPendingProposalStatus(
  status: string | undefined | null
): boolean {
  return Boolean(status && PENDING_PROPOSAL_STATUSES.has(status));
}

export interface ApProposalDisplayInfo {
  proposalId: string;
  purchaseInvoiceLineId: string | null;
  invoiceNo: string;
  vendorKey: string;
  amountIdr: string;
  formattedAmount: string;
  approveButtonLabel: string;
}

export interface ApStepStatus {
  step: 1 | 2 | 3;
  title: string;
  state: "DONE" | "ACTIVE" | "HOLD" | "PENDING";
  detail: string;
}

export interface ApRevisedInvoicePrefill {
  supersedesInvoiceId: string;
  poLineId: string;
  unitPriceIdr: string;
  unit: string;
  netAvailableQty: number;
  proposedRevisionInvoiceId: string;
}

export interface ApActiveInvoiceView {
  activeInvoice: PurchaseInvoiceLine | null;
  activeEval: ApEvaluation | null;
  poLine: PoLine | null;
  receiptLine: ReceiptLine | null;
  poAmount: string;
  netAcceptedQty: number;
  acceptedAmount: string;
  isSuperseded: boolean;
  activeProposals: ProposalRecord[];
  activePendingProposal: ProposalRecord | null;
  activeApprovedProposal: ProposalRecord | null;
  canSubmitRevised: boolean;
  revisedPrefill: ApRevisedInvoicePrefill | null;
  canPropose: boolean;
  canApprove: boolean;
  approveTarget: ApProposalDisplayInfo | null;
  steps: [ApStepStatus, ApStepStatus, ApStepStatus];
}

export function formatApProposalDisplay(
  proposal: ProposalRecord,
  invoiceLines: PurchaseInvoiceLine[],
  evaluations: ApEvaluation[]
): ApProposalDisplayInfo {
  const lineId =
    typeof proposal.payload?.purchaseInvoiceLineId === "string"
      ? proposal.payload.purchaseInvoiceLineId
      : null;
  const inv = lineId ? invoiceLines.find((l) => l.id === lineId) : undefined;
  const ev = lineId
    ? evaluations.find((e) => e.purchaseInvoiceLineId === lineId)
    : undefined;

  const invoiceNo = inv?.purchaseInvoiceId ?? lineId ?? proposal.id;
  const vendorKey = inv?.vendorKey ?? "—";
  const amountIdr = ev?.eligibleAmount ?? inv?.billedAmount ?? "0";
  const formattedAmount = formatIdr(amountIdr);

  return {
    proposalId: proposal.id,
    purchaseInvoiceLineId: lineId,
    invoiceNo,
    vendorKey,
    amountIdr,
    formattedAmount,
    approveButtonLabel: `Approve ${invoiceNo} · ${vendorKey} · ${formattedAmount}`,
  };
}

export function deriveApActiveInvoiceView(
  state: Pick<
    ApStateResponse,
    "poLines" | "receiptLines" | "invoiceLines" | "evaluations" | "proposals"
  > | null,
  filteredInvoiceLines: PurchaseInvoiceLine[],
  selectedInvoiceId: string | null
): ApActiveInvoiceView {
  const evaluations = state?.evaluations ?? [];
  const poLines = state?.poLines ?? [];
  const receiptLines = state?.receiptLines ?? [];
  const allInvoiceLines = state?.invoiceLines ?? [];
  const proposals = state?.proposals ?? [];

  let activeInvoice: PurchaseInvoiceLine | null = null;
  if (selectedInvoiceId) {
    activeInvoice =
      filteredInvoiceLines.find(
        (l) =>
          l.id === selectedInvoiceId ||
          l.purchaseInvoiceId === selectedInvoiceId
      ) ?? null;
  }

  if (!activeInvoice && filteredInvoiceLines.length > 0) {
    const revised = filteredInvoiceLines.find((inv) =>
      Boolean(inv.supersedesInvoiceId)
    );
    const held = filteredInvoiceLines.find((inv) => {
      const ev = evaluations.find((e) => e.purchaseInvoiceLineId === inv.id);
      return ev?.status === "HOLD";
    });
    activeInvoice = revised ?? held ?? filteredInvoiceLines[0] ?? null;
  }

  const activeEval = activeInvoice
    ? evaluations.find((e) => e.purchaseInvoiceLineId === activeInvoice.id) ??
      null
    : null;

  const poLine = activeInvoice
    ? poLines.find((p) => p.id === activeInvoice.poLineId) ?? null
    : null;

  const receiptLine = poLine
    ? receiptLines.find((r) => r.poLineId === poLine.id) ?? null
    : null;

  const poAmount = poLine
    ? (BigInt(poLine.orderedQty) * BigInt(poLine.unitPrice || "0")).toString()
    : "0";

  const netAcceptedQty = receiptLine
    ? receiptLine.qtyBasis === "GROSS"
      ? receiptLine.acceptedQty - receiptLine.returnedQty
      : receiptLine.acceptedQty
    : activeEval?.acceptedNetQty ?? 0;

  const acceptedAmount = poLine
    ? (BigInt(netAcceptedQty) * BigInt(poLine.unitPrice || "0")).toString()
    : activeEval?.eligibleAmount ?? "0";

  const isSuperseded = activeInvoice
    ? Boolean(activeInvoice.supersededBy) ||
      allInvoiceLines.some(
        (inv) => inv.supersedesInvoiceId === activeInvoice.purchaseInvoiceId
      )
    : false;

  const activeProposals = activeInvoice
    ? proposals.filter(
        (p) =>
          typeof p.payload?.purchaseInvoiceLineId === "string" &&
          p.payload.purchaseInvoiceLineId === activeInvoice.id
      )
    : [];

  const activePendingProposal =
    activeProposals.find((p) => isPendingProposalStatus(p.status)) ?? null;
  const activeApprovedProposal =
    activeProposals.find((p) => p.status === "APPROVED") ?? null;

  const canSubmitRevised = Boolean(
    activeInvoice && activeEval?.status === "HOLD" && !isSuperseded
  );

  const revisedPrefill: ApRevisedInvoicePrefill | null = activeInvoice
    ? {
        supersedesInvoiceId: activeInvoice.purchaseInvoiceId,
        poLineId: activeInvoice.poLineId,
        unitPriceIdr: activeInvoice.billedUnitPrice,
        unit: activeInvoice.unit,
        netAvailableQty:
          activeEval?.availableQty ??
          activeEval?.acceptedNetQty ??
          netAcceptedQty,
        proposedRevisionInvoiceId: `${activeInvoice.purchaseInvoiceId}-REV1`,
      }
    : null;

  const canPropose = Boolean(
    activeInvoice &&
      activeEval?.status === "ELIGIBLE" &&
      !activePendingProposal &&
      !activeApprovedProposal
  );

  const canApprove = Boolean(activeInvoice && activePendingProposal);

  const approveTarget =
    activeInvoice && activePendingProposal
      ? formatApProposalDisplay(
          activePendingProposal,
          allInvoiceLines,
          evaluations
        )
      : null;

  const hasPoAndApprovedGr = Boolean(
    poLine && receiptLine && receiptLine.approved
  );

  const step1: ApStepStatus = {
    step: 1,
    title: "PO & Goods receipt verified",
    state: hasPoAndApprovedGr ? "DONE" : "PENDING",
    detail:
      poLine && receiptLine
        ? `${poLine.poRef} · ${receiptLine.receiptRef} · ${netAcceptedQty} ${receiptLine.unit} net accepted`
        : poLine
        ? `${poLine.poRef} · awaiting approved goods receipt`
        : "Awaiting PO & goods receipt",
  };

  let step2: ApStepStatus;
  if (!activeInvoice) {
    step2 = {
      step: 2,
      title: "3-Way match & proposal",
      state: "PENDING",
      detail: "Select a vendor invoice to evaluate",
    };
  } else if (activeEval?.status === "ELIGIBLE") {
    step2 = {
      step: 2,
      title: "3-Way match & proposal",
      state: activePendingProposal || activeApprovedProposal ? "DONE" : "ACTIVE",
      detail: `ELIGIBLE · ${formatIdr(activeEval.eligibleAmount)} (${activeInvoice.billedQty} ${activeInvoice.unit})`,
    };
  } else if (activeEval?.status === "HOLD") {
    step2 = {
      step: 2,
      title: "3-Way match & proposal",
      state: "HOLD",
      detail: `HOLD · ${formatIdr(activeEval.excessAmount)} excess (${activeInvoice.billedQty} billed vs ${activeEval.acceptedNetQty} ${activeInvoice.unit} accepted)`,
    };
  } else {
    step2 = {
      step: 2,
      title: "3-Way match & proposal",
      state: "PENDING",
      detail: activeEval
        ? `${activeEval.status} · ${activeEval.explanation}`
        : "Pending 3-way evaluation",
    };
  }

  let step3: ApStepStatus;
  if (activeApprovedProposal) {
    const amountLabel = formatIdr(
      activeEval?.eligibleAmount ?? activeInvoice?.billedAmount ?? "0"
    );
    step3 = {
      step: 3,
      title: "Reviewer approves payout",
      state: "DONE",
      detail: `Approved${
        activeApprovedProposal.decidedByName
          ? ` by ${activeApprovedProposal.decidedByName}`
          : ""
      } · ${amountLabel}`,
    };
  } else if (activePendingProposal && approveTarget) {
    step3 = {
      step: 3,
      title: "Reviewer approves payout",
      state: "ACTIVE",
      detail: `Pending review · proposed by ${activePendingProposal.proposerName} · ${approveTarget.formattedAmount}`,
    };
  } else {
    step3 = {
      step: 3,
      title: "Reviewer approves payout",
      state: "PENDING",
      detail: "Finance Reviewer · self-approval blocked",
    };
  }

  return {
    activeInvoice,
    activeEval,
    poLine,
    receiptLine,
    poAmount,
    netAcceptedQty,
    acceptedAmount,
    isSuperseded,
    activeProposals,
    activePendingProposal,
    activeApprovedProposal,
    canSubmitRevised,
    revisedPrefill,
    canPropose,
    canApprove,
    approveTarget,
    steps: [step1, step2, step3],
  };
}
