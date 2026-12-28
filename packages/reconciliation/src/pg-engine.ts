import {
  parseIdr,
  toIdrString,
  type BankCreditUsageClass,
  type PgBatchStatus,
  type ReasonCode,
} from "@reconcileops/domain";

export interface StoreTransactionInput {
  id: string;
  merchantKey: string;
  providerKey: string;
  orderId: string;
  paymentId: string;
  status: "CAPTURED" | "PENDING" | "REFUNDED";
  grossAmount: string; // BigInt string IDR
  currency: string;
  captureDate: string; // YYYY-MM-DD
}

export interface GatewaySettlementItemInput {
  id: string;
  batchId: string;
  merchantKey: string;
  providerKey: string;
  paymentId: string;
  gatewayTxId: string;
  grossAmount: string;
  feeAmount: string | null; // null = missing fee evidence -> PG_FEE_UNVERIFIED
  adjustmentAmount: string; // signed BigInt string, default "0"
  netAmount: string;
  currency: string;
}

export interface GatewaySettlementBatchInput {
  id: string;
  batchRef: string;
  merchantKey: string;
  providerKey: string;
  expectedPayoutDate: string | null; // YYYY-MM-DD
  payoutReference: string;
  reportedNetAmount: string;
  currency: string;
  reconciledBankCreditId?: string;
}

export interface PgBankCreditCandidate {
  id: string;
  externalId: string;
  bookingDate: string;
  amount: string;
  reference: string;
  usageClass: BankCreditUsageClass;
}

export interface PgBatchEvaluation {
  batchId: string;
  batchRef: string;
  status: PgBatchStatus;
  reasonCode?: ReasonCode;
  matchedItemCount: number;
  missingStoreTxPaymentIds: string[];
  sumGross: string;
  sumDocumentedFee: string;
  sumAdjustment: string;
  computedNet: string;
  reportedNet: string;
  matchedBankCreditId?: string;
  bankCreditAmount?: string;
  residualVariance: string; // bank - computedNet (signed)
  explanation: string;
}

export function evaluatePgSettlementBatch(params: {
  batch: GatewaySettlementBatchInput;
  items: GatewaySettlementItemInput[];
  storeTransactions: StoreTransactionInput[];
  bankCredits: PgBankCreditCandidate[];
  asOfDate: string; // YYYY-MM-DD
}): PgBatchEvaluation {
  const { batch, items, storeTransactions, bankCredits, asOfDate } = params;

  const batchItems = items.filter((i) => i.batchId === batch.id);
  const storeByPaymentId = new Map(
    storeTransactions
      .filter((t) => t.merchantKey === batch.merchantKey && t.status === "CAPTURED")
      .map((t) => [t.paymentId, t])
  );

  // Stage 1: Store Tx <-> Settlement Item matching & fee evidence validation
  let sumGross = 0n;
  let sumFee = 0n;
  let sumAdj = 0n;
  let sumItemNet = 0n;
  let matchedItemCount = 0;
  const missingStoreTxPaymentIds: string[] = [];
  const seenPayments = new Set<string>();

  for (const item of batchItems) {
    if (seenPayments.has(item.paymentId)) {
      return {
        batchId: batch.id,
        batchRef: batch.batchRef,
        status: "EXCEPTION",
        reasonCode: "PG_TX_MISSING",
        matchedItemCount,
        missingStoreTxPaymentIds,
        sumGross: toIdrString(sumGross),
        sumDocumentedFee: toIdrString(sumFee),
        sumAdjustment: toIdrString(sumAdj),
        computedNet: toIdrString(sumGross - sumFee + sumAdj),
        reportedNet: batch.reportedNetAmount,
        residualVariance: "0",
        explanation: `Duplicate settlement item detected for payment_id ${item.paymentId}`,
      };
    }
    seenPayments.add(item.paymentId);

    const storeTx = storeByPaymentId.get(item.paymentId);
    if (!storeTx || parseIdr(storeTx.grossAmount) !== parseIdr(item.grossAmount)) {
      missingStoreTxPaymentIds.push(item.paymentId);
    } else {
      matchedItemCount++;
    }

    if (item.feeAmount === null || item.feeAmount === "") {
      return {
        batchId: batch.id,
        batchRef: batch.batchRef,
        status: "EXCEPTION",
        reasonCode: "PG_FEE_UNVERIFIED",
        matchedItemCount,
        missingStoreTxPaymentIds,
        sumGross: toIdrString(sumGross),
        sumDocumentedFee: toIdrString(sumFee),
        sumAdjustment: toIdrString(sumAdj),
        computedNet: toIdrString(sumGross - sumFee + sumAdj),
        reportedNet: batch.reportedNetAmount,
        residualVariance: "0",
        explanation: `Missing explicit fee evidence on gateway item ${item.gatewayTxId}; fee is never inferred`,
      };
    }

    const g = parseIdr(item.grossAmount);
    const f = parseIdr(item.feeAmount);
    const a = parseIdr(item.adjustmentAmount);
    const n = parseIdr(item.netAmount);

    if (g - f + a !== n) {
      return {
        batchId: batch.id,
        batchRef: batch.batchRef,
        status: "EXCEPTION",
        reasonCode: "PG_NET_VARIANCE",
        matchedItemCount,
        missingStoreTxPaymentIds,
        sumGross: toIdrString(sumGross + g),
        sumDocumentedFee: toIdrString(sumFee + f),
        sumAdjustment: toIdrString(sumAdj + a),
        computedNet: toIdrString(sumGross + g - (sumFee + f) + (sumAdj + a)),
        reportedNet: batch.reportedNetAmount,
        residualVariance: toIdrString(n - (g - f + a)),
        explanation: `Item ${item.gatewayTxId} arithmetic mismatch: gross - fee + adj != net`,
      };
    }

    sumGross += g;
    sumFee += f;
    sumAdj += a;
    sumItemNet += n;
  }

  const computedNet = sumGross - sumFee + sumAdj;
  const reportedNet = parseIdr(batch.reportedNetAmount);

  if (missingStoreTxPaymentIds.length > 0) {
    return {
      batchId: batch.id,
      batchRef: batch.batchRef,
      status: "EXCEPTION",
      reasonCode: "PG_TX_MISSING",
      matchedItemCount,
      missingStoreTxPaymentIds,
      sumGross: toIdrString(sumGross),
      sumDocumentedFee: toIdrString(sumFee),
      sumAdjustment: toIdrString(sumAdj),
      computedNet: toIdrString(computedNet),
      reportedNet: toIdrString(reportedNet),
      residualVariance: "0",
      explanation: `Missing or mismatched captured store transactions: ${missingStoreTxPaymentIds.join(", ")}`,
    };
  }

  // Stage 2: Batch aggregate waterfall check
  if (computedNet !== reportedNet || sumItemNet !== reportedNet) {
    return {
      batchId: batch.id,
      batchRef: batch.batchRef,
      status: "EXCEPTION",
      reasonCode: "PG_NET_VARIANCE",
      matchedItemCount,
      missingStoreTxPaymentIds: [],
      sumGross: toIdrString(sumGross),
      sumDocumentedFee: toIdrString(sumFee),
      sumAdjustment: toIdrString(sumAdj),
      computedNet: toIdrString(computedNet),
      reportedNet: toIdrString(reportedNet),
      residualVariance: toIdrString(reportedNet - computedNet),
      explanation: `Batch net mismatch: computed Rp${computedNet.toString()} vs reported Rp${reportedNet.toString()}`,
    };
  }

  // Already reconciled
  if (batch.reconciledBankCreditId) {
    const linked = bankCredits.find((b) => b.id === batch.reconciledBankCreditId);
    return {
      batchId: batch.id,
      batchRef: batch.batchRef,
      status: "RECONCILED",
      matchedItemCount,
      missingStoreTxPaymentIds: [],
      sumGross: toIdrString(sumGross),
      sumDocumentedFee: toIdrString(sumFee),
      sumAdjustment: toIdrString(sumAdj),
      computedNet: toIdrString(computedNet),
      reportedNet: toIdrString(reportedNet),
      matchedBankCreditId: batch.reconciledBankCreditId,
      bankCreditAmount: linked?.amount ?? toIdrString(computedNet),
      residualVariance: "0",
      explanation: `Settlement batch ${batch.batchRef} reconciled to bank credit ${linked?.externalId ?? batch.reconciledBankCreditId} (clearing only, no AR double-count)`,
    };
  }

  // Stage 3: Match Batch Net <-> Unique Bank Credit by payoutReference
  const refMatches = bankCredits.filter((b) =>
    b.reference.toUpperCase().includes(batch.payoutReference.toUpperCase())
  );

  if (refMatches.length === 0) {
    const isOverdue = batch.expectedPayoutDate !== null && asOfDate > batch.expectedPayoutDate;
    return {
      batchId: batch.id,
      batchRef: batch.batchRef,
      status: isOverdue ? "EXCEPTION" : "BATCH_PENDING",
      reasonCode: isOverdue ? "PG_BANK_OVERDUE" : "PG_BANK_PENDING",
      matchedItemCount,
      missingStoreTxPaymentIds: [],
      sumGross: toIdrString(sumGross),
      sumDocumentedFee: toIdrString(sumFee),
      sumAdjustment: toIdrString(sumAdj),
      computedNet: toIdrString(computedNet),
      reportedNet: toIdrString(reportedNet),
      residualVariance: "0",
      explanation: isOverdue
        ? `Settlement payout ${batch.payoutReference} overdue past ${batch.expectedPayoutDate}`
        : `Settlement payout ${batch.payoutReference} in-transit (expected ${batch.expectedPayoutDate ?? "unknown"})`,
    };
  }

  const candidateBank = refMatches[0];

  // Exclusivity check: cannot use bank credit already allocated as DIRECT AR receipt
  if (candidateBank.usageClass === "DIRECT") {
    return {
      batchId: batch.id,
      batchRef: batch.batchRef,
      status: "EXCEPTION",
      reasonCode: "PG_DOUBLE_USE",
      matchedItemCount,
      missingStoreTxPaymentIds: [],
      sumGross: toIdrString(sumGross),
      sumDocumentedFee: toIdrString(sumFee),
      sumAdjustment: toIdrString(sumAdj),
      computedNet: toIdrString(computedNet),
      reportedNet: toIdrString(reportedNet),
      matchedBankCreditId: candidateBank.id,
      bankCreditAmount: candidateBank.amount,
      residualVariance: "0",
      explanation: `Bank credit ${candidateBank.externalId} is already classified as DIRECT AR receipt; blocked to prevent double-counting`,
    };
  }

  const bankAmt = parseIdr(candidateBank.amount);
  const residual = bankAmt - computedNet;

  if (residual !== 0n) {
    return {
      batchId: batch.id,
      batchRef: batch.batchRef,
      status: "EXCEPTION",
      reasonCode: "PG_NET_VARIANCE",
      matchedItemCount,
      missingStoreTxPaymentIds: [],
      sumGross: toIdrString(sumGross),
      sumDocumentedFee: toIdrString(sumFee),
      sumAdjustment: toIdrString(sumAdj),
      computedNet: toIdrString(computedNet),
      reportedNet: toIdrString(reportedNet),
      matchedBankCreditId: candidateBank.id,
      bankCreditAmount: candidateBank.amount,
      residualVariance: toIdrString(residual),
      explanation: `Bank credit Rp${bankAmt.toString()} differs from net settlement Rp${computedNet.toString()} (residual Rp${residual.toString()})`,
    };
  }

  return {
    batchId: batch.id,
    batchRef: batch.batchRef,
    status: "BANK_MATCH_PROPOSED",
    matchedItemCount,
    missingStoreTxPaymentIds: [],
    sumGross: toIdrString(sumGross),
    sumDocumentedFee: toIdrString(sumFee),
    sumAdjustment: toIdrString(sumAdj),
    computedNet: toIdrString(computedNet),
    reportedNet: toIdrString(reportedNet),
    matchedBankCreditId: candidateBank.id,
    bankCreditAmount: candidateBank.amount,
    residualVariance: "0",
    explanation: `Gross Rp${sumGross.toString()} - Fee Rp${sumFee.toString()} = Net Rp${computedNet.toString()} matches bank credit ${candidateBank.externalId}; ready for Reviewer approval`,
  };
}
