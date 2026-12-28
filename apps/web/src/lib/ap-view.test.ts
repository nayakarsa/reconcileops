import assert from "node:assert/strict";
import test from "node:test";
import {
  deriveApActiveInvoiceView,
  formatApProposalDisplay,
} from "./ap-view";
import type {
  ApEvaluation,
  ApStateResponse,
  PoLine,
  ProposalRecord,
  PurchaseInvoiceLine,
  ReceiptLine,
} from "./api";

function makeFixture(invCStatus: "ELIGIBLE" | "HOLD" = "ELIGIBLE"): ApStateResponse {
  const poLines: PoLine[] = [
    {
      id: "po-a",
      poRef: "PO-2026-001",
      vendorKey: "VENDOR-ALPHA",
      itemKey: "ITEM-A",
      orderedQty: 100,
      unit: "DUS",
      unitPrice: "100000",
      currency: "IDR",
      taxBasis: "EXCLUSIVE",
    },
    {
      id: "po-b",
      poRef: "PO-2026-002",
      vendorKey: "VENDOR-BETA",
      itemKey: "ITEM-B",
      orderedQty: 50,
      unit: "BOX",
      unitPrice: "200000",
      currency: "IDR",
      taxBasis: "EXCLUSIVE",
    },
    {
      id: "po-c",
      poRef: "PO-2026-003",
      vendorKey: "VENDOR-GAMMA",
      itemKey: "ITEM-C",
      orderedQty: 40,
      unit: "UNIT",
      unitPrice: "300000",
      currency: "IDR",
      taxBasis: "EXCLUSIVE",
    },
  ];

  const receiptLines: ReceiptLine[] = [
    {
      id: "gr-a",
      receiptRef: "SJ-2026-001",
      poLineId: "po-a",
      acceptedQty: 100,
      returnedQty: 0,
      qtyBasis: "NET",
      unit: "DUS",
      approved: true,
    },
    {
      id: "gr-b",
      receiptRef: "SJ-2026-002",
      poLineId: "po-b",
      acceptedQty: 45,
      returnedQty: 5,
      qtyBasis: "NET",
      unit: "BOX",
      approved: true,
    },
    {
      id: "gr-c",
      receiptRef: "SJ-2026-003",
      poLineId: "po-c",
      acceptedQty: 35,
      returnedQty: 5,
      qtyBasis: "NET",
      unit: "UNIT",
      approved: true,
    },
  ];

  const invoiceLines: PurchaseInvoiceLine[] = [
    {
      id: "inv-line-a",
      purchaseInvoiceId: "INV-A",
      vendorKey: "VENDOR-ALPHA",
      poLineId: "po-a",
      itemKey: "ITEM-A",
      billedQty: 100,
      unit: "DUS",
      billedUnitPrice: "100000",
      billedAmount: "10000000",
      currency: "IDR",
      taxBasis: "EXCLUSIVE",
    },
    {
      id: "inv-line-b",
      purchaseInvoiceId: "INV-B",
      vendorKey: "VENDOR-BETA",
      poLineId: "po-b",
      itemKey: "ITEM-B",
      billedQty: 45,
      unit: "BOX",
      billedUnitPrice: "200000",
      billedAmount: "9000000",
      currency: "IDR",
      taxBasis: "EXCLUSIVE",
    },
    {
      id: "inv-line-c",
      purchaseInvoiceId: "INV-C",
      vendorKey: "VENDOR-GAMMA",
      poLineId: "po-c",
      itemKey: "ITEM-C",
      billedQty: invCStatus === "HOLD" ? 40 : 35,
      unit: "UNIT",
      billedUnitPrice: "300000",
      billedAmount: invCStatus === "HOLD" ? "12000000" : "10500000",
      currency: "IDR",
      taxBasis: "EXCLUSIVE",
    },
  ];

  const evaluations: ApEvaluation[] = [
    {
      purchaseInvoiceLineId: "inv-line-a",
      poLineId: "po-a",
      status: "ELIGIBLE",
      orderedQty: 100,
      acceptedNetQty: 100,
      previouslyApprovedBilledQty: 0,
      availableQty: 100,
      billedQty: 100,
      excessQty: 0,
      eligibleAmount: "10000000",
      billedAmount: "10000000",
      excessAmount: "0",
      explanation: "Matched 100 DUS",
    },
    {
      purchaseInvoiceLineId: "inv-line-b",
      poLineId: "po-b",
      status: "ELIGIBLE",
      orderedQty: 50,
      acceptedNetQty: 45,
      previouslyApprovedBilledQty: 0,
      availableQty: 45,
      billedQty: 45,
      excessQty: 0,
      eligibleAmount: "9000000",
      billedAmount: "9000000",
      excessAmount: "0",
      explanation: "Matched 45 BOX",
    },
    {
      purchaseInvoiceLineId: "inv-line-c",
      poLineId: "po-c",
      status: invCStatus,
      reasonCode: invCStatus === "HOLD" ? "AP_QTY_EXCESS" : undefined,
      orderedQty: 40,
      acceptedNetQty: 35,
      previouslyApprovedBilledQty: 0,
      availableQty: 35,
      billedQty: invCStatus === "HOLD" ? 40 : 35,
      excessQty: invCStatus === "HOLD" ? 5 : 0,
      eligibleAmount: "10500000",
      billedAmount: invCStatus === "HOLD" ? "12000000" : "10500000",
      excessAmount: invCStatus === "HOLD" ? "1500000" : "0",
      explanation:
        invCStatus === "HOLD"
          ? "Billed 40 UNIT exceeds 35 UNIT accepted"
          : "Matched 35 UNIT",
    },
  ];

  const proposals: ProposalRecord[] = [
    {
      id: "prop-a",
      type: "AP_ELIGIBILITY",
      status: "APPROVED",
      payload: {
        purchaseInvoiceLineId: "inv-line-a",
        poLineId: "po-a",
        eligibleAmount: "10000000",
        billedQty: 100,
      },
      rationale: "Approved INV-A",
      proposerName: "alice.analyst",
      decidedByName: "bob.reviewer",
      decidedAt: "2026-12-26T10:00:00.000Z",
      createdAt: "2026-12-26T09:00:00.000Z",
    },
    {
      id: "prop-b",
      type: "AP_ELIGIBILITY",
      status: "PENDING_APPROVAL",
      payload: {
        purchaseInvoiceLineId: "inv-line-b",
        poLineId: "po-b",
        eligibleAmount: "9000000",
        billedQty: 45,
      },
      rationale: "Pending INV-B",
      proposerName: "alice.analyst",
      createdAt: "2026-12-26T09:30:00.000Z",
    },
  ];

  return { poLines, receiptLines, invoiceLines, evaluations, proposals };
}

test("3-invoice isolation: selecting INV-C when INV-B has PENDING_APPROVAL never targets INV-B", () => {
  const state = makeFixture("ELIGIBLE");

  // Select INV-C (no proposal yet)
  const viewC = deriveApActiveInvoiceView(state, state.invoiceLines, "inv-line-c");
  assert.equal(viewC.activeInvoice?.purchaseInvoiceId, "INV-C");
  assert.equal(viewC.activePendingProposal, null);
  assert.equal(viewC.canApprove, false);
  assert.equal(viewC.approveTarget, null);

  // Select INV-B (has PENDING_APPROVAL proposal)
  const viewB = deriveApActiveInvoiceView(state, state.invoiceLines, "inv-line-b");
  assert.equal(viewB.activeInvoice?.purchaseInvoiceId, "INV-B");
  assert.equal(viewB.activePendingProposal?.id, "prop-b");
  assert.equal(viewB.canApprove, true);
  assert.equal(viewB.approveTarget?.proposalId, "prop-b");
  assert.equal(viewB.approveTarget?.invoiceNo, "INV-B");
  assert.equal(viewB.approveTarget?.vendorKey, "VENDOR-BETA");
  assert.equal(viewB.approveTarget?.formattedAmount, "Rp9.000.000");
  assert.match(
    viewB.approveTarget?.approveButtonLabel ?? "",
    /INV-B.*VENDOR-BETA.*Rp9\.000\.000/
  );
});

test("3-invoice isolation: after INV-A is APPROVED, selecting eligible non-revised INV-C still allows Propose", () => {
  const state = makeFixture("ELIGIBLE");

  // INV-A is APPROVED -> cannot propose again
  const viewA = deriveApActiveInvoiceView(state, state.invoiceLines, "inv-line-a");
  assert.equal(viewA.canPropose, false);
  assert.equal(viewA.canApprove, false);

  // INV-B has PENDING_APPROVAL -> cannot propose again
  const viewB = deriveApActiveInvoiceView(state, state.invoiceLines, "inv-line-b");
  assert.equal(viewB.canPropose, false);
  assert.equal(viewB.canApprove, true);

  // INV-C is ELIGIBLE, non-revised (supersedesInvoiceId is undefined), no proposal yet -> canPropose MUST be true
  const viewC = deriveApActiveInvoiceView(state, state.invoiceLines, "inv-line-c");
  assert.equal(viewC.activeInvoice?.supersedesInvoiceId, undefined);
  assert.equal(viewC.canPropose, true);
  assert.equal(viewC.canSubmitRevised, false);
});

test("Steps 1-3 reflect each selected invoice independently (INV-A approved, INV-B pending, INV-C eligible or hold)", () => {
  const stateEligible = makeFixture("ELIGIBLE");

  // INV-A: APPROVED
  const viewA = deriveApActiveInvoiceView(
    stateEligible,
    stateEligible.invoiceLines,
    "inv-line-a"
  );
  assert.equal(viewA.steps[0].state, "DONE");
  assert.equal(viewA.steps[1].state, "DONE");
  assert.equal(viewA.steps[2].state, "DONE");
  assert.match(viewA.steps[2].detail, /bob\.reviewer/);

  // INV-B: PENDING_APPROVAL
  const viewB = deriveApActiveInvoiceView(
    stateEligible,
    stateEligible.invoiceLines,
    "inv-line-b"
  );
  assert.equal(viewB.steps[0].state, "DONE");
  assert.equal(viewB.steps[1].state, "DONE");
  assert.equal(viewB.steps[2].state, "ACTIVE");
  assert.match(viewB.steps[2].detail, /alice\.analyst/);

  // INV-C: ELIGIBLE (no proposal yet)
  const viewCEligible = deriveApActiveInvoiceView(
    stateEligible,
    stateEligible.invoiceLines,
    "inv-line-c"
  );
  assert.equal(viewCEligible.steps[0].state, "DONE");
  assert.equal(viewCEligible.steps[1].state, "ACTIVE");
  assert.equal(viewCEligible.steps[2].state, "PENDING");

  // INV-C: HOLD (not yet superseded) -> Step 2 is HOLD, canSubmitRevised is true with INV-C prefill
  const stateHold = makeFixture("HOLD");
  const viewCHold = deriveApActiveInvoiceView(
    stateHold,
    stateHold.invoiceLines,
    "inv-line-c"
  );
  assert.equal(viewCHold.steps[0].state, "DONE");
  assert.equal(viewCHold.steps[1].state, "HOLD");
  assert.equal(viewCHold.steps[2].state, "PENDING");
  assert.equal(viewCHold.canPropose, false);
  assert.equal(viewCHold.canSubmitRevised, true);
  assert.deepEqual(viewCHold.revisedPrefill, {
    supersedesInvoiceId: "INV-C",
    poLineId: "po-c",
    unitPriceIdr: "300000",
    unit: "UNIT",
    netAvailableQty: 35,
    proposedRevisionInvoiceId: "INV-C-REV1",
  });
});

test("formatApProposalDisplay resolves invoice number, vendor, and formatted IDR amount", () => {
  const state = makeFixture("ELIGIBLE");
  const display = formatApProposalDisplay(
    state.proposals[1],
    state.invoiceLines,
    state.evaluations
  );
  assert.equal(display.invoiceNo, "INV-B");
  assert.equal(display.vendorKey, "VENDOR-BETA");
  assert.equal(display.formattedAmount, "Rp9.000.000");
});

test("formatApProposalDisplay derives amount from server evaluation and ignores tampered payload.eligibleAmount", () => {
  const state = makeFixture("ELIGIBLE");
  const tamperedProposal: ProposalRecord = {
    ...state.proposals[1],
    payload: {
      purchaseInvoiceLineId: "inv-line-b",
      poLineId: "po-b",
      eligibleAmount: "1000",
      billedQty: 45,
    },
  };

  const display = formatApProposalDisplay(
    tamperedProposal,
    state.invoiceLines,
    state.evaluations
  );
  assert.equal(display.amountIdr, "9000000");
  assert.equal(display.formattedAmount, "Rp9.000.000");
  assert.match(display.approveButtonLabel, /INV-B.*VENDOR-BETA.*Rp9\.000\.000/);

  // Fallback to server invoice billedAmount when evaluation is missing (still never payload.eligibleAmount)
  const fallbackDisplay = formatApProposalDisplay(
    tamperedProposal,
    state.invoiceLines,
    []
  );
  assert.equal(fallbackDisplay.amountIdr, "9000000");
  assert.equal(fallbackDisplay.formattedAmount, "Rp9.000.000");
});
