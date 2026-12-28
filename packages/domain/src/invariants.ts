import { parseIdr, type IdrAmount } from "./money.js";
import type { InvoiceBalanceStatus } from "./types.js";

export interface ArBalanceComputation {
  faceValue: IdrAmount;
  appliedCash: IdrAmount;
  appliedNonCash: IdrAmount;
  outstanding: IdrAmount;
  status: InvoiceBalanceStatus;
}

export function computeArInvoiceBalance(
  faceValueInput: IdrAmount | string,
  approvedCashInput: IdrAmount | string,
  approvedNonCashInput: IdrAmount | string
): ArBalanceComputation {
  const faceValue = parseIdr(faceValueInput);
  const appliedCash = parseIdr(approvedCashInput);
  const appliedNonCash = parseIdr(approvedNonCashInput);

  if (faceValue <= 0n) {
    throw new Error("Invoice face value must be > 0");
  }
  if (appliedCash < 0n || appliedNonCash < 0n) {
    throw new Error("Approved cash and non-cash adjustments cannot be negative");
  }

  const outstanding = faceValue - appliedCash - appliedNonCash;
  if (outstanding < 0n) {
    throw new Error(
      `INVARIANT_VIOLATION: Over-allocation detected (outstanding=${outstanding.toString()})`
    );
  }

  let status: InvoiceBalanceStatus = "OPEN";
  if (outstanding === 0n) {
    status = "SETTLED";
  } else if (appliedCash > 0n || appliedNonCash > 0n) {
    status = "PARTIAL";
  }

  return { faceValue, appliedCash, appliedNonCash, outstanding, status };
}

export function computeApAvailableQty(params: {
  orderedQty: number;
  acceptedQty: number;
  returnedQty: number;
  qtyBasis: "GROSS" | "NET";
  previouslyApprovedBilledQty: number;
}): { acceptedNetQty: number; availableQty: number } {
  const acceptedNetQty =
    params.qtyBasis === "GROSS"
      ? params.acceptedQty - params.returnedQty
      : params.acceptedQty;

  if (acceptedNetQty < 0) {
    throw new Error("Accepted net quantity cannot be negative");
  }

  const ceiling = Math.min(params.orderedQty, acceptedNetQty);
  const availableQty = Math.max(0, ceiling - params.previouslyApprovedBilledQty);
  return { acceptedNetQty, availableQty };
}

/**
 * Canonical cross-channel deduplication key.
 * Channel (API vs MANUAL) is intentionally excluded to prevent cross-channel duplicates.
 */
export function buildCanonicalIdentityKey(params: {
  tenantId: string;
  sourceNamespace: string;
  entityKind: string;
  externalId: string;
}): string {
  return [
    params.tenantId.trim(),
    params.sourceNamespace.trim().toLowerCase(),
    params.entityKind.trim().toUpperCase(),
    params.externalId.trim(),
  ].join("::");
}

/**
 * Escape CSV cell to prevent Excel/Sheets formula injection (=, +, -, @, tab, CR).
 */
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}
