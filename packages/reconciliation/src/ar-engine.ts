import {
  isExactPercentOf,
  parseIdr,
  toIdrString,
  type AdjustmentCategory,
  type MatchEvidenceTier,
  type ReasonCode,
  type TenantPolicy,
} from "@reconcileops/domain";

export interface OpenSalesInvoice {
  id: string;
  externalId: string;
  customerKey: string;
  issueDate: string; // YYYY-MM-DD
  dueDate: string; // YYYY-MM-DD
  currency: string;
  faceValue: string; // BigInt string
  outstanding: string; // BigInt string
  version: number;
}

export interface BankPaymentEventInput {
  id: string;
  externalId: string;
  customerKey: string | null;
  bookingDate: string;
  currency: string;
  unappliedAmount: string; // BigInt string
  reference: string;
  payerName: string;
  version: number;
}

export interface ArCandidateAllocationLine {
  invoiceId: string;
  externalId: string;
  amount: string; // BigInt string
  expectedVersion: number;
}

export interface SuggestedDeduction {
  category: AdjustmentCategory;
  amount: string; // BigInt string
  reasonCode: ReasonCode;
  explanation: string;
}

export interface ArMatchResult {
  paymentEventId: string;
  outcome: "CANDIDATE" | "EXCEPTION";
  tier?: MatchEvidenceTier;
  reasonCode?: ReasonCode;
  explanation: string;
  allocations: ArCandidateAllocationLine[];
  suggestedDeduction?: SuggestedDeduction;
  subsetTruncated?: boolean;
}

const MAX_SUBSET_INVOICES = 12;
const MAX_COMBO_SIZE = 6;

function extractReferencedInvoices(
  reference: string,
  invoices: OpenSalesInvoice[]
): OpenSalesInvoice[] {
  const refUpper = reference.toUpperCase();
  return invoices.filter(
    (inv) => inv.externalId.length > 0 && refUpper.includes(inv.externalId.toUpperCase())
  );
}

/**
 * Deterministic bounded subset sum over at most 12 sorted open invoices,
 * up to 6 invoices per combination. Stops once 2 solutions are found (AMBIGUOUS).
 */
function findUniqueSubsetMatch(
  sortedInvoices: OpenSalesInvoice[],
  target: bigint
): { matches: OpenSalesInvoice[][] } {
  const matches: OpenSalesInvoice[][] = [];

  function dfs(startIdx: number, current: OpenSalesInvoice[], currentSum: bigint) {
    if (matches.length >= 2) return;
    if (currentSum === target && current.length > 0) {
      matches.push([...current]);
      return;
    }
    if (currentSum > target || current.length >= MAX_COMBO_SIZE) return;

    for (let i = startIdx; i < sortedInvoices.length; i++) {
      const inv = sortedInvoices[i];
      const invAmt = parseIdr(inv.outstanding);
      if (currentSum + invAmt > target) continue;
      current.push(inv);
      dfs(i + 1, current, currentSum + invAmt);
      current.pop();
      if (matches.length >= 2) return;
    }
  }

  dfs(0, [], 0n);
  return { matches };
}

export function runArMatchingForPayment(
  payment: BankPaymentEventInput,
  allOpenInvoices: OpenSalesInvoice[],
  policy: TenantPolicy
): ArMatchResult {
  if (payment.currency !== "IDR") {
    return {
      paymentEventId: payment.id,
      outcome: "EXCEPTION",
      reasonCode: "AR_UNMATCHED",
      explanation: `Unsupported currency: ${payment.currency} (IDR only in MVP)`,
      allocations: [],
    };
  }

  const payAmt = parseIdr(payment.unappliedAmount);
  if (payAmt <= 0n) {
    return {
      paymentEventId: payment.id,
      outcome: "EXCEPTION",
      reasonCode: "AR_UNMATCHED",
      explanation: "No unapplied cash remaining on payment event",
      allocations: [],
    };
  }

  const customerInvoices = allOpenInvoices.filter(
    (inv) =>
      inv.currency === "IDR" &&
      parseIdr(inv.outstanding) > 0n &&
      (payment.customerKey === null || inv.customerKey === payment.customerKey)
  );

  // Tier 1: Explicit invoice reference(s) in bank narration/reference
  const refMatches = extractReferencedInvoices(payment.reference, customerInvoices);
  if (refMatches.length === 1) {
    const inv = refMatches[0];
    const invOut = parseIdr(inv.outstanding);

    // Exact match
    if (payAmt === invOut) {
      return {
        paymentEventId: payment.id,
        outcome: "CANDIDATE",
        tier: "HIGH",
        explanation: `Exact reference and amount match for ${inv.externalId}`,
        allocations: [
          {
            invoiceId: inv.id,
            externalId: inv.externalId,
            amount: toIdrString(payAmt),
            expectedVersion: inv.version,
          },
        ],
      };
    }

    // Short payment with reference -> check PPh 23 (2%) or standard bank fee suggestion
    if (payAmt < invOut) {
      const delta = invOut - payAmt;
      const suggested = detectSuggestedDeduction(delta, parseIdr(inv.faceValue), policy);
      return {
        paymentEventId: payment.id,
        outcome: "CANDIDATE",
        tier: suggested ? "SUGGESTED_DEDUCTION" : "HIGH",
        reasonCode: suggested?.reasonCode,
        explanation: suggested
          ? `Reference matches ${inv.externalId} with ${suggested.explanation} (requires proof & Reviewer approval)`
          : `Explicit reference match for ${inv.externalId} (partial payment; Rp${delta.toString()} remaining)`,
        allocations: [
          {
            invoiceId: inv.id,
            externalId: inv.externalId,
            amount: toIdrString(payAmt),
            expectedVersion: inv.version,
          },
        ],
        suggestedDeduction: suggested,
      };
    }
  } else if (refMatches.length > 1) {
    // Multiple invoices explicitly referenced (e.g. "INV-001 INV-002" with Rp78m against Rp50m+Rp30m)
    const sortedRefs = [...refMatches].sort((a, b) =>
      a.dueDate.localeCompare(b.dueDate) || a.externalId.localeCompare(b.externalId)
    );
    let remaining = payAmt;
    const allocations: ArCandidateAllocationLine[] = [];
    for (const inv of sortedRefs) {
      if (remaining <= 0n) break;
      const invOut = parseIdr(inv.outstanding);
      const apply = remaining >= invOut ? invOut : remaining;
      allocations.push({
        invoiceId: inv.id,
        externalId: inv.externalId,
        amount: toIdrString(apply),
        expectedVersion: inv.version,
      });
      remaining -= apply;
    }
    const totalRefOutstanding = sortedRefs.reduce((acc, i) => acc + parseIdr(i.outstanding), 0n);
    if (remaining === 0n) {
      const shortDelta = totalRefOutstanding - payAmt;
      return {
        paymentEventId: payment.id,
        outcome: "CANDIDATE",
        tier: "HIGH",
        explanation:
          shortDelta === 0n
            ? `Exact multi-invoice reference match (${sortedRefs.map((i) => i.externalId).join(", ")})`
            : `Referenced multi-invoice split (${sortedRefs.map((i) => i.externalId).join(", ")}); residual Rp${shortDelta.toString()} remains open pending proof`,
        allocations,
      };
    }
  }

  // Require known customer for Tier 2, Tier 3, and Tier 4
  if (!payment.customerKey) {
    return {
      paymentEventId: payment.id,
      outcome: "EXCEPTION",
      reasonCode: "AR_UNMATCHED",
      explanation: "Unknown payer / customer mapping required before automatic matching",
      allocations: [],
    };
  }

  // Tier 2: Unique open invoice with exact amount for same customer
  const exactAmountInvoices = customerInvoices.filter(
    (inv) => parseIdr(inv.outstanding) === payAmt
  );
  if (exactAmountInvoices.length === 1) {
    const inv = exactAmountInvoices[0];
    return {
      paymentEventId: payment.id,
      outcome: "CANDIDATE",
      tier: "MEDIUM",
      explanation: `Unique open invoice amount match for customer ${payment.customerKey} (${inv.externalId})`,
      allocations: [
        {
          invoiceId: inv.id,
          externalId: inv.externalId,
          amount: toIdrString(payAmt),
          expectedVersion: inv.version,
        },
      ],
    };
  }
  if (exactAmountInvoices.length > 1) {
    return {
      paymentEventId: payment.id,
      outcome: "EXCEPTION",
      reasonCode: "AR_AMBIGUOUS",
      explanation: `Multiple open invoices (${exactAmountInvoices.map((i) => i.externalId).join(", ")}) have identical outstanding amount`,
      allocations: [],
    };
  }

  // Tier 3: Deterministic Bounded Subset Sum (Top 12 by dueDate ASC, issueDate ASC, id ASC)
  const eligibleForSubset = customerInvoices
    .filter((inv) => parseIdr(inv.outstanding) <= payAmt)
    .sort(
      (a, b) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.issueDate.localeCompare(b.issueDate) ||
        a.id.localeCompare(b.id)
    );

  const subsetTruncated = eligibleForSubset.length > MAX_SUBSET_INVOICES;
  const pruned = eligibleForSubset.slice(0, MAX_SUBSET_INVOICES);
  const { matches } = findUniqueSubsetMatch(pruned, payAmt);

  if (matches.length === 1) {
    const combo = matches[0];
    return {
      paymentEventId: payment.id,
      outcome: "CANDIDATE",
      tier: "MEDIUM",
      explanation: `Unique bounded multi-invoice sum match (${combo.map((i) => i.externalId).join(" + ")})`,
      allocations: combo.map((inv) => ({
        invoiceId: inv.id,
        externalId: inv.externalId,
        amount: inv.outstanding,
        expectedVersion: inv.version,
      })),
    };
  }

  if (matches.length > 1) {
    return {
      paymentEventId: payment.id,
      outcome: "EXCEPTION",
      reasonCode: "AR_AMBIGUOUS",
      explanation: "Multiple competing multi-invoice combinations match payment amount",
      allocations: [],
    };
  }

  if (subsetTruncated) {
    return {
      paymentEventId: payment.id,
      outcome: "EXCEPTION",
      reasonCode: "AR_SUBSET_TRUNCATED",
      explanation: `Customer has ${eligibleForSubset.length} eligible open invoices (> ${MAX_SUBSET_INVOICES} pruning cap); manual review required`,
      allocations: [],
      subsetTruncated: true,
    };
  }

  // Tier 4: Unique PPh 23 (2%) or Standard Bank Fee deduction suggestion on same customer
  if (policy.pph23SuggestionEnabled) {
    const deductionMatches: Array<{ inv: OpenSalesInvoice; suggested: SuggestedDeduction }> = [];
    for (const inv of customerInvoices) {
      const invOut = parseIdr(inv.outstanding);
      if (payAmt < invOut) {
        const delta = invOut - payAmt;
        const suggested = detectSuggestedDeduction(delta, parseIdr(inv.faceValue), policy);
        if (suggested) {
          deductionMatches.push({ inv, suggested });
        }
      }
    }
    if (deductionMatches.length === 1) {
      const { inv, suggested } = deductionMatches[0];
      return {
        paymentEventId: payment.id,
        outcome: "CANDIDATE",
        tier: "SUGGESTED_DEDUCTION",
        reasonCode: suggested.reasonCode,
        explanation: `Suggested match for ${inv.externalId} with ${suggested.explanation} (evidence & Reviewer approval required)`,
        allocations: [
          {
            invoiceId: inv.id,
            externalId: inv.externalId,
            amount: toIdrString(payAmt),
            expectedVersion: inv.version,
          },
        ],
        suggestedDeduction: suggested,
      };
    }
  }

  return {
    paymentEventId: payment.id,
    outcome: "EXCEPTION",
    reasonCode: "AR_UNMATCHED",
    explanation: "No deterministic match found within customer open invoices",
    allocations: [],
  };
}

function detectSuggestedDeduction(
  delta: bigint,
  invoiceFaceValue: bigint,
  policy: TenantPolicy
): SuggestedDeduction | undefined {
  if (!policy.pph23SuggestionEnabled) return undefined;

  if (isExactPercentOf(delta, invoiceFaceValue, 2)) {
    return {
      category: "PPH23",
      amount: toIdrString(delta),
      reasonCode: "AR_SUGGESTED_PPH23",
      explanation: `exact 2% PPh 23 withholding candidate (Rp${delta.toString()})`,
    };
  }

  const minFee = parseIdr(policy.bankFeeMinIdr);
  const maxFee = parseIdr(policy.bankFeeMaxIdr);
  if (delta >= minFee && delta <= maxFee) {
    return {
      category: "BANK_FEE",
      amount: toIdrString(delta),
      reasonCode: "AR_SUGGESTED_BANK_FEE",
      explanation: `standard bank transfer fee candidate (Rp${delta.toString()})`,
    };
  }

  return undefined;
}
