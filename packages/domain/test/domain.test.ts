import test from "node:test";
import assert from "node:assert/strict";
import {
  parseIdr,
  formatIdrDisplay,
  isExactPercentOf,
  assertCanApprove,
  hasPermission,
  computeArInvoiceBalance,
  computeApAvailableQty,
  buildCanonicalIdentityKey,
  escapeCsvCell,
} from "../src/index.js";

test("BigInt IDR money parsing, formatting, and exact percentage", () => {
  const amt = parseIdr("50000000");
  assert.equal(amt, 50_000_000n);
  assert.equal(formatIdrDisplay(amt), "Rp50.000.000");
  assert.throws(() => parseIdr("50000.50"));
  assert.equal(isExactPercentOf(200_000n, 10_000_000n, 2), true);
  assert.equal(isExactPercentOf(200_001n, 10_000_000n, 2), false);
});

test("AR conservation invariants and status transitions", () => {
  const open = computeArInvoiceBalance(80_000_000n, 0n, 0n);
  assert.equal(open.status, "OPEN");
  assert.equal(open.outstanding, 80_000_000n);

  const partial = computeArInvoiceBalance(80_000_000n, 78_000_000n, 0n);
  assert.equal(partial.status, "PARTIAL");
  assert.equal(partial.outstanding, 2_000_000n);

  const settled = computeArInvoiceBalance(80_000_000n, 78_000_000n, 2_000_000n);
  assert.equal(settled.status, "SETTLED");
  assert.equal(settled.outstanding, 0n);

  assert.throws(() => computeArInvoiceBalance(80_000_000n, 81_000_000n, 0n));
});

test("AP available quantity with GROSS vs NET basis", () => {
  const gross = computeApAvailableQty({
    orderedQty: 50,
    acceptedQty: 50,
    returnedQty: 5,
    qtyBasis: "GROSS",
    previouslyApprovedBilledQty: 0,
  });
  assert.equal(gross.acceptedNetQty, 45);
  assert.equal(gross.availableQty, 45);

  const net = computeApAvailableQty({
    orderedQty: 50,
    acceptedQty: 45,
    returnedQty: 5,
    qtyBasis: "NET",
    previouslyApprovedBilledQty: 30,
  });
  assert.equal(net.acceptedNetQty, 45);
  assert.equal(net.availableQty, 15);
});

test("RBAC separation of duties and Developer production isolation", () => {
  const analystReviewer = {
    tenantId: "t1",
    environment: "PRODUCTION" as const,
    userId: "u1",
    userName: "Budi",
    roles: ["ANALYST" as const, "REVIEWER" as const],
  };
  // Self-approval must fail even with multi-role
  assert.throws(() => assertCanApprove(analystReviewer, "u1"), /Self-approval/);
  assert.doesNotThrow(() => assertCanApprove(analystReviewer, "u2"));

  const dev = {
    tenantId: "t1",
    environment: "PRODUCTION" as const,
    userId: "dev1",
    userName: "Dev",
    roles: ["DEVELOPER" as const],
  };
  assert.equal(hasPermission(dev, "financial:read"), false);
  assert.equal(hasPermission(dev, "proposal:approve"), false);
});

test("Canonical dedup excludes channel and CSV escaping neutralizes formulas", () => {
  const k1 = buildCanonicalIdentityKey({
    tenantId: "t1",
    sourceNamespace: "ERP-Main",
    entityKind: "sales_invoice",
    externalId: "INV-001",
  });
  const k2 = buildCanonicalIdentityKey({
    tenantId: "t1",
    sourceNamespace: "erp-main",
    entityKind: "SALES_INVOICE",
    externalId: "INV-001",
  });
  assert.equal(k1, k2);
  assert.equal(escapeCsvCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
  assert.equal(escapeCsvCell("+1000"), "'+1000");
});
