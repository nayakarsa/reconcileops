import {
  absIdr,
  computeApAvailableQty,
  parseIdr,
  toIdrString,
  type ApEligibilityStatus,
  type ReasonCode,
  type TaxBasis,
} from "@reconcileops/domain";

export interface PoLineInput {
  id: string;
  poRef: string;
  vendorKey: string;
  itemKey: string;
  orderedQty: number;
  unit: string;
  unitPrice: string; // BigInt string IDR
  currency: string;
  taxBasis: TaxBasis;
}

export interface ApprovedGoodsReceiptLineInput {
  id: string;
  receiptRef: string;
  poLineId: string;
  acceptedQty: number;
  returnedQty: number;
  qtyBasis: "GROSS" | "NET";
  unit: string;
  approved: boolean;
}

export interface PurchaseInvoiceLineInput {
  id: string;
  purchaseInvoiceId: string;
  vendorKey: string;
  poLineId: string;
  itemKey: string;
  billedQty: number;
  unit: string;
  billedUnitPrice: string; // BigInt string IDR
  billedAmount: string; // BigInt string IDR
  currency: string;
  taxBasis: TaxBasis;
  supersedesInvoiceId?: string;
}

export interface ApThreeWayResult {
  purchaseInvoiceLineId: string;
  poLineId: string;
  status: ApEligibilityStatus;
  reasonCode?: ReasonCode;
  orderedQty: number;
  acceptedNetQty: number;
  previouslyApprovedBilledQty: number;
  availableQty: number;
  billedQty: number;
  excessQty: number;
  eligibleAmount: string; // BigInt string
  billedAmount: string; // BigInt string
  excessAmount: string; // BigInt string
  explanation: string;
}

export function evaluateApThreeWayMatch(params: {
  poLine: PoLineInput | null;
  receiptLines: ApprovedGoodsReceiptLineInput[];
  invoiceLine: PurchaseInvoiceLineInput;
  previouslyApprovedBilledQty: number;
  amountToleranceIdr?: string;
}): ApThreeWayResult {
  const { poLine, receiptLines, invoiceLine, previouslyApprovedBilledQty } = params;
  const tolerance = parseIdr(params.amountToleranceIdr ?? "0");
  const billedAmt = parseIdr(invoiceLine.billedAmount);

  if (!poLine) {
    return {
      purchaseInvoiceLineId: invoiceLine.id,
      poLineId: invoiceLine.poLineId,
      status: "HOLD",
      reasonCode: "AP_REVISION_REQUIRED",
      orderedQty: 0,
      acceptedNetQty: 0,
      previouslyApprovedBilledQty,
      availableQty: 0,
      billedQty: invoiceLine.billedQty,
      excessQty: invoiceLine.billedQty,
      eligibleAmount: "0",
      billedAmount: toIdrString(billedAmt),
      excessAmount: toIdrString(billedAmt),
      explanation: `Unknown PO line reference: ${invoiceLine.poLineId}`,
    };
  }

  // Vendor & item identity check (prevent vendor/item spoofing)
  if (
    invoiceLine.vendorKey.trim().toUpperCase() !== poLine.vendorKey.trim().toUpperCase() ||
    invoiceLine.itemKey.trim().toUpperCase() !== poLine.itemKey.trim().toUpperCase()
  ) {
    return {
      purchaseInvoiceLineId: invoiceLine.id,
      poLineId: poLine.id,
      status: "HOLD",
      reasonCode: "AP_REVISION_REQUIRED",
      orderedQty: poLine.orderedQty,
      acceptedNetQty: 0,
      previouslyApprovedBilledQty,
      availableQty: 0,
      billedQty: invoiceLine.billedQty,
      excessQty: invoiceLine.billedQty,
      eligibleAmount: "0",
      billedAmount: toIdrString(billedAmt),
      excessAmount: toIdrString(billedAmt),
      explanation: `Vendor or item mismatch against PO ${poLine.poRef} (PO: ${poLine.vendorKey}/${poLine.itemKey} vs Invoice: ${invoiceLine.vendorKey}/${invoiceLine.itemKey})`,
    };
  }

  // Basis & unit validation
  if (
    invoiceLine.currency !== "IDR" ||
    poLine.currency !== "IDR" ||
    invoiceLine.unit.toLowerCase() !== poLine.unit.toLowerCase() ||
    invoiceLine.taxBasis !== poLine.taxBasis
  ) {
    return {
      purchaseInvoiceLineId: invoiceLine.id,
      poLineId: poLine.id,
      status: "UNSUPPORTED",
      reasonCode: "AP_UNIT_MISMATCH",
      orderedQty: poLine.orderedQty,
      acceptedNetQty: 0,
      previouslyApprovedBilledQty,
      availableQty: 0,
      billedQty: invoiceLine.billedQty,
      excessQty: 0,
      eligibleAmount: "0",
      billedAmount: toIdrString(billedAmt),
      excessAmount: "0",
      explanation: `Cross-basis or unit mismatch (PO: ${poLine.unit}/${poLine.taxBasis}/${poLine.currency} vs Invoice: ${invoiceLine.unit}/${invoiceLine.taxBasis}/${invoiceLine.currency})`,
    };
  }

  const approvedReceipts = receiptLines.filter(
    (r) => r.poLineId === poLine.id && r.approved
  );

  if (approvedReceipts.length === 0) {
    return {
      purchaseInvoiceLineId: invoiceLine.id,
      poLineId: poLine.id,
      status: "INSUFFICIENT_EVIDENCE",
      reasonCode: "AP_RECEIPT_MISSING",
      orderedQty: poLine.orderedQty,
      acceptedNetQty: 0,
      previouslyApprovedBilledQty,
      availableQty: 0,
      billedQty: invoiceLine.billedQty,
      excessQty: invoiceLine.billedQty,
      eligibleAmount: "0",
      billedAmount: toIdrString(billedAmt),
      excessAmount: toIdrString(billedAmt),
      explanation: `No approved goods receipt found for PO ${poLine.poRef}`,
    };
  }

  let totalAcceptedNet = 0;
  for (const gr of approvedReceipts) {
    const { acceptedNetQty } = computeApAvailableQty({
      orderedQty: poLine.orderedQty,
      acceptedQty: gr.acceptedQty,
      returnedQty: gr.returnedQty,
      qtyBasis: gr.qtyBasis,
      previouslyApprovedBilledQty: 0,
    });
    totalAcceptedNet += acceptedNetQty;
  }

  const ceiling = Math.min(poLine.orderedQty, totalAcceptedNet);
  const availableQty = Math.max(0, ceiling - previouslyApprovedBilledQty);
  const poPrice = parseIdr(poLine.unitPrice);
  const billedPrice = parseIdr(invoiceLine.billedUnitPrice);

  // Quantity check (exact integer support for MVP IDR unit pricing)
  const eligibleQty = Math.min(invoiceLine.billedQty, availableQty);
  const eligibleAmount = BigInt(Math.round(eligibleQty)) * poPrice;

  if (invoiceLine.billedQty > availableQty) {
    const excessQty = invoiceLine.billedQty - availableQty;
    const excessAmount = billedAmt > eligibleAmount ? billedAmt - eligibleAmount : 0n;
    return {
      purchaseInvoiceLineId: invoiceLine.id,
      poLineId: poLine.id,
      status: "HOLD",
      reasonCode: "AP_QTY_EXCESS",
      orderedQty: poLine.orderedQty,
      acceptedNetQty: totalAcceptedNet,
      previouslyApprovedBilledQty,
      availableQty,
      billedQty: invoiceLine.billedQty,
      excessQty,
      eligibleAmount: toIdrString(eligibleAmount),
      billedAmount: toIdrString(billedAmt),
      excessAmount: toIdrString(excessAmount),
      explanation: `Short shipment / overbilling detected: billed ${invoiceLine.billedQty} ${poLine.unit} exceeds available ${availableQty} ${poLine.unit} (excess ${excessQty} ${poLine.unit}, Rp${excessAmount.toString()})`,
    };
  }

  // Unit price & total amount check
  const expectedAmount = BigInt(Math.round(invoiceLine.billedQty)) * poPrice;
  const priceDelta = absIdr(billedPrice - poPrice);
  const amountDelta = absIdr(billedAmt - expectedAmount);

  if (priceDelta > tolerance || amountDelta > tolerance) {
    const excessAmount = billedAmt > expectedAmount ? billedAmt - expectedAmount : 0n;
    return {
      purchaseInvoiceLineId: invoiceLine.id,
      poLineId: poLine.id,
      status: "HOLD",
      reasonCode: "AP_PRICE_MISMATCH",
      orderedQty: poLine.orderedQty,
      acceptedNetQty: totalAcceptedNet,
      previouslyApprovedBilledQty,
      availableQty,
      billedQty: invoiceLine.billedQty,
      excessQty: 0,
      eligibleAmount: toIdrString(expectedAmount),
      billedAmount: toIdrString(billedAmt),
      excessAmount: toIdrString(excessAmount),
      explanation: `Unit price or line amount mismatch (PO Rp${poPrice.toString()}/${poLine.unit} vs billed Rp${billedPrice.toString()}/${poLine.unit})`,
    };
  }

  return {
    purchaseInvoiceLineId: invoiceLine.id,
    poLineId: poLine.id,
    status: "ELIGIBLE",
    orderedQty: poLine.orderedQty,
    acceptedNetQty: totalAcceptedNet,
    previouslyApprovedBilledQty,
    availableQty,
    billedQty: invoiceLine.billedQty,
    excessQty: 0,
    eligibleAmount: toIdrString(expectedAmount),
    billedAmount: toIdrString(billedAmt),
    excessAmount: "0",
    explanation: `Three-way match passed (${invoiceLine.billedQty} ${poLine.unit} × Rp${poPrice.toString()} = Rp${expectedAmount.toString()}); ready for Reviewer approval`,
  };
}
