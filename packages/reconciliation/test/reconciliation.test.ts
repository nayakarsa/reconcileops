import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DEMO_POLICY,
  SYNTHETIC_AR_INVOICES,
  SYNTHETIC_BANK_PAYMENTS,
  SYNTHETIC_AP_PO_LINE,
  SYNTHETIC_AP_GR_LINE,
  SYNTHETIC_AP_INVOICE_HELD,
  SYNTHETIC_AP_INVOICE_REVISED,
  runArMatchingForPayment,
  evaluateApThreeWayMatch,
  parseBankCreditsCsv,
  type OpenSalesInvoice,
} from "../src/index.js";

test("AR T-06/T-10: Referenced multi-invoice split T-001 (Rp78m -> INV-001 Rp50m + INV-002 Rp28m)", () => {
  const res = runArMatchingForPayment(
    SYNTHETIC_BANK_PAYMENTS[0],
    SYNTHETIC_AR_INVOICES,
    DEFAULT_DEMO_POLICY
  );
  assert.equal(res.outcome, "CANDIDATE");
  assert.equal(res.tier, "HIGH");
  assert.equal(res.allocations.length, 2);
  assert.equal(res.allocations[0].externalId, "INV-001");
  assert.equal(res.allocations[0].amount, "50000000");
  assert.equal(res.allocations[1].externalId, "INV-002");
  assert.equal(res.allocations[1].amount, "28000000");
});

test("AR T-41: Exact 2% PPh 23 deduction suggestion (Rp9.8m against Rp10m)", () => {
  const res = runArMatchingForPayment(
    SYNTHETIC_BANK_PAYMENTS[1],
    SYNTHETIC_AR_INVOICES,
    DEFAULT_DEMO_POLICY
  );
  assert.equal(res.outcome, "CANDIDATE");
  assert.equal(res.tier, "SUGGESTED_DEDUCTION");
  assert.equal(res.suggestedDeduction?.category, "PPH23");
  assert.equal(res.suggestedDeduction?.amount, "200000");
});

test("AR T-07: Subset sum truncation flag when >12 eligible invoices", () => {
  const manyInvoices: OpenSalesInvoice[] = Array.from({ length: 14 }, (_, idx) => ({
    id: `inv-many-${idx + 1}`,
    externalId: `INV-M-${idx + 1}`,
    customerKey: "CUST-MANY",
    issueDate: "2026-12-01",
    dueDate: `2026-12-${String(idx + 1).padStart(2, "0")}`,
    currency: "IDR",
    faceValue: "100000",
    outstanding: "100000",
    version: 1,
  }));

  const res = runArMatchingForPayment(
    {
      id: "pe-many",
      externalId: "T-MANY",
      customerKey: "CUST-MANY",
      bookingDate: "2026-12-25",
      currency: "IDR",
      unappliedAmount: "750000",
      reference: "TRANSFER BULK",
      payerName: "CUST MANY",
      version: 1,
    },
    manyInvoices,
    DEFAULT_DEMO_POLICY
  );
  assert.equal(res.outcome, "EXCEPTION");
  assert.equal(res.reasonCode, "AR_SUBSET_TRUNCATED");
  assert.equal(res.subsetTruncated, true);
});

test("AP T-19/T-21: Short shipment 50 ordered / 45 accepted / 50 billed -> HOLD Rp1m, revised 45 -> ELIGIBLE", () => {
  const held = evaluateApThreeWayMatch({
    poLine: SYNTHETIC_AP_PO_LINE,
    receiptLines: [SYNTHETIC_AP_GR_LINE],
    invoiceLine: SYNTHETIC_AP_INVOICE_HELD,
    previouslyApprovedBilledQty: 0,
  });
  assert.equal(held.status, "HOLD");
  assert.equal(held.reasonCode, "AP_QTY_EXCESS");
  assert.equal(held.excessQty, 5);
  assert.equal(held.eligibleAmount, "9000000");
  assert.equal(held.excessAmount, "1000000");

  const revised = evaluateApThreeWayMatch({
    poLine: SYNTHETIC_AP_PO_LINE,
    receiptLines: [SYNTHETIC_AP_GR_LINE],
    invoiceLine: SYNTHETIC_AP_INVOICE_REVISED,
    previouslyApprovedBilledQty: 0,
  });
  assert.equal(revised.status, "ELIGIBLE");
  assert.equal(revised.eligibleAmount, "9000000");
  assert.equal(revised.excessAmount, "0");
});

test("CSV T-03/T-40: STRICT vs QUARANTINE_INVALID mode and formula cell rejection", () => {
  const csv = [
    "transaction_id,booking_date,amount,currency,reference,payer",
    "TX-1,2026-12-20,50000000,IDR,INV-001,PT CONTOH A",
    "TX-2,2026-12-21,=SUM(1+1),IDR,INV-002,PT BAD",
  ].join("\n");

  const strictRes = parseBankCreditsCsv(csv, "GENERIC_BANK", "STRICT");
  assert.equal(strictRes.status, "REJECTED");
  assert.equal(strictRes.validRows.length, 0);
  assert.equal(strictRes.errors.length, 1);

  const quarantineRes = parseBankCreditsCsv(csv, "GENERIC_BANK", "QUARANTINE_INVALID");
  assert.equal(quarantineRes.status, "PARTIALLY_COMMITTED");
  assert.equal(quarantineRes.validRows.length, 1);
  assert.equal(quarantineRes.errors.length, 1);
});

import {
  SYNTHETIC_PG_BATCHES,
  SYNTHETIC_PG_ITEMS,
  SYNTHETIC_PG_STORE_TXS,
  SYNTHETIC_PG_BANK_CREDITS,
  SYNTHETIC_CONTRACTS,
  SYNTHETIC_CR_INVOICE_LINES,
  evaluatePgSettlementBatch,
  evaluateContractReconciliation,
  hasOverlappingApprovedPeriod,
} from "../src/index.js";

test("PG T-22/T-23/T-25: Waterfall exact match Rp975k, residual variance -Rp10k, and DIRECT bank exclusivity block", () => {
  const ok = evaluatePgSettlementBatch({
    batch: SYNTHETIC_PG_BATCHES[0],
    items: SYNTHETIC_PG_ITEMS,
    storeTransactions: SYNTHETIC_PG_STORE_TXS,
    bankCredits: SYNTHETIC_PG_BANK_CREDITS,
    asOfDate: "2026-12-26",
  });
  assert.equal(ok.status, "BANK_MATCH_PROPOSED");
  assert.equal(ok.sumGross, "1000000");
  assert.equal(ok.sumDocumentedFee, "25000");
  assert.equal(ok.computedNet, "975000");

  const variance = evaluatePgSettlementBatch({
    batch: SYNTHETIC_PG_BATCHES[1],
    items: SYNTHETIC_PG_ITEMS,
    storeTransactions: SYNTHETIC_PG_STORE_TXS,
    bankCredits: SYNTHETIC_PG_BANK_CREDITS,
    asOfDate: "2026-12-26",
  });
  assert.equal(variance.status, "EXCEPTION");
  assert.equal(variance.reasonCode, "PG_NET_VARIANCE");
  assert.equal(variance.residualVariance, "-10000");

  const doubleUse = evaluatePgSettlementBatch({
    batch: SYNTHETIC_PG_BATCHES[0],
    items: SYNTHETIC_PG_ITEMS,
    storeTransactions: SYNTHETIC_PG_STORE_TXS,
    bankCredits: [{ ...SYNTHETIC_PG_BANK_CREDITS[0], usageClass: "DIRECT" }],
    asOfDate: "2026-12-26",
  });
  assert.equal(doubleUse.status, "EXCEPTION");
  assert.equal(doubleUse.reasonCode, "PG_DOUBLE_USE");
});

test("CR T-13/T-14: Compliant Rp50m, underbilling mismatch -Rp2m, missing service_date, and overlap check", () => {
  const f1 = evaluateContractReconciliation(SYNTHETIC_CR_INVOICE_LINES[0], SYNTHETIC_CONTRACTS);
  assert.equal(f1.status, "COMPLIANT");
  assert.equal(f1.deltaAmount, "0");

  const f2 = evaluateContractReconciliation(SYNTHETIC_CR_INVOICE_LINES[1], SYNTHETIC_CONTRACTS);
  assert.equal(f2.status, "MISMATCH");
  assert.equal(f2.deltaAmount, "-2000000");

  const f3 = evaluateContractReconciliation(SYNTHETIC_CR_INVOICE_LINES[2], SYNTHETIC_CONTRACTS);
  assert.equal(f3.status, "INSUFFICIENT_EVIDENCE");

  assert.equal(
    hasOverlappingApprovedPeriod(SYNTHETIC_CONTRACTS, {
      id: "new-overlap",
      contractRef: "CTR-2026-CONTOH-A",
      counterpartyKey: "PT-CONTOH-A",
      effectiveFrom: "2026-06-01",
      effectiveTo: "2027-06-01",
    }),
    true
  );
  assert.equal(hasOverlappingApprovedPeriod(SYNTHETIC_CONTRACTS, SYNTHETIC_CONTRACTS[1]), false);
});

test("AP Security: Spoofed vendorKey or itemKey is placed on HOLD, never ELIGIBLE", () => {
  const spoofed = evaluateApThreeWayMatch({
    poLine: SYNTHETIC_AP_PO_LINE,
    receiptLines: [SYNTHETIC_AP_GR_LINE],
    invoiceLine: {
      ...SYNTHETIC_AP_INVOICE_REVISED,
      vendorKey: "VENDOR-EVIL",
    },
    previouslyApprovedBilledQty: 0,
  });
  assert.equal(spoofed.status, "HOLD");
  assert.equal(spoofed.reasonCode, "AP_REVISION_REQUIRED");
  assert.equal(spoofed.eligibleAmount, "0");
});

test("CSV Security: Missing ref_no uses content fingerprint (not row number) so different files do not collide", () => {
  const file1 = [
    "ref_no,tanggal,kredit,mata_uang,keterangan,pengirim",
    ",2026-12-20,5000000,IDR,BAYAR INV-100,PT ALPHA",
  ].join("\n");
  const file2 = [
    "ref_no,tanggal,kredit,mata_uang,keterangan,pengirim",
    ",2026-12-21,7500000,IDR,BAYAR INV-200,PT BETA",
  ].join("\n");

  const r1 = parseBankCreditsCsv(file1, "BCA_MUTASI", "STRICT");
  const r2 = parseBankCreditsCsv(file2, "BCA_MUTASI", "STRICT");
  assert.equal(r1.status, "COMMITTED");
  assert.equal(r2.status, "COMMITTED");
  assert.notEqual(r1.validRows[0].externalId, r2.validRows[0].externalId);
  assert.ok(r1.validRows[0].externalId.startsWith("FP-"));
});
