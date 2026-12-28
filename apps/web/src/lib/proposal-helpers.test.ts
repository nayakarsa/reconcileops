import assert from "node:assert/strict";
import test from "node:test";
import {
  canProposeArCandidate,
  findArProposalForPayment,
  findContractProposalForVersion,
  findPendingArProposalForPayment,
  findPgProposalForBatch,
  formatArProposalSummary,
  formatContractProposalSummary,
  formatPgProposalSummary,
} from "./proposal-helpers";
import type {
  AllocationEntry,
  BankPaymentEvent,
  ContractVersion,
  GatewaySettlementBatch,
  PgBankCredit,
  PgBatchEvaluation,
  ProposalRecord,
  SalesInvoice,
} from "./api";

test("AR proposal helpers strictly match paymentEventId and resolve invoice refs from server invoices (ignoring fake payload externalId)", () => {
  const proposals: ProposalRecord[] = [
    {
      id: "ar-prop-1",
      type: "AR_ALLOCATION",
      status: "SUBMITTED",
      payload: {
        paymentEventId: "pmt-1",
        allocations: [
          {
            invoiceId: "i1",
            externalId: "FAKE-INVOICE-999",
            amount: "50000000",
          },
        ],
      },
      rationale: "Match pmt-1",
      proposerName: "alice",
      createdAt: "2026-12-26T09:00:00.000Z",
    },
  ];
  const paymentById = new Map<string, BankPaymentEvent>([
    [
      "pmt-1",
      {
        id: "pmt-1",
        externalId: "BCA-001",
        customerKey: "CUST-A",
        bookingDate: "2026-12-26",
        currency: "IDR",
        amount: "50000000",
        unappliedAmount: "50000000",
        reference: "INV-001",
        payerName: "PT CONTOH A",
        version: 1,
      },
    ],
  ]);
  const invoices: SalesInvoice[] = [
    {
      id: "i1",
      externalId: "INV-001",
      customerKey: "CUST-A",
      issueDate: "2026-12-01",
      dueDate: "2026-12-31",
      currency: "IDR",
      faceValue: "50000000",
      outstanding: "50000000",
      version: 1,
    },
  ];

  assert.equal(findArProposalForPayment(proposals, "pmt-1").pending?.id, "ar-prop-1");
  assert.equal(findArProposalForPayment(proposals, "pmt-2").pending, null);
  assert.equal(findPendingArProposalForPayment(proposals, "pmt-1")?.id, "ar-prop-1");

  const summary = formatArProposalSummary(proposals[0], paymentById, invoices);
  assert.equal(summary.receiptRef, "BCA-001");
  assert.equal(summary.counterparty, "PT CONTOH A");
  assert.deepEqual(summary.invoiceRefs, ["INV-001"]);
  assert.equal(summary.formattedAmount, "Rp50.000.000");
});

test("AR_REVERSAL summary resolves receipt ref, invoice ref, and reversed allocation amount (never Rp0)", () => {
  const paymentById = new Map<string, BankPaymentEvent>([
    [
      "pmt-1",
      {
        id: "pmt-1",
        externalId: "BCA-REV-001",
        customerKey: "CUST-A",
        bookingDate: "2026-12-26",
        currency: "IDR",
        amount: "25000000",
        unappliedAmount: "0",
        reference: "INV-REV-001",
        payerName: "PT CONTOH A",
        version: 2,
      },
    ],
  ]);
  const invoices: SalesInvoice[] = [
    {
      id: "inv-1",
      externalId: "INV-REV-001",
      customerKey: "CUST-A",
      issueDate: "2026-12-01",
      dueDate: "2026-12-31",
      currency: "IDR",
      faceValue: "25000000",
      outstanding: "0",
      version: 2,
    },
  ];
  const allocations: AllocationEntry[] = [
    {
      id: "alloc-1",
      paymentEventId: "pmt-1",
      invoiceId: "inv-1",
      amount: "25000000",
      entryKind: "ALLOCATION",
      proposalId: "ar-prop-1",
      approvedBy: "reviewer-1",
      createdAt: "2026-12-26T10:00:00.000Z",
    },
  ];
  const reversalProposal: ProposalRecord = {
    id: "ar-rev-prop-1",
    type: "AR_REVERSAL",
    status: "PENDING_APPROVAL",
    targetEntityId: "alloc-1",
    payload: {
      allocationEntryId: "alloc-1",
    },
    rationale: "Wrong invoice allocated; reversing to re-allocate",
    proposerName: "Finance Analyst",
    createdAt: "2026-12-26T11:00:00.000Z",
  };

  const summary = formatArProposalSummary(
    reversalProposal,
    paymentById,
    invoices,
    allocations
  );
  assert.equal(summary.receiptRef, "BCA-REV-001");
  assert.equal(summary.counterparty, "PT CONTOH A");
  assert.deepEqual(summary.invoiceRefs, ["INV-REV-001"]);
  assert.equal(summary.amountIdr, "25000000");
  assert.equal(summary.formattedAmount, "Rp25.000.000");
  assert.notEqual(summary.formattedAmount, "Rp0");
  assert.match(
    summary.approveButtonLabel,
    /BCA-REV-001.*INV-REV-001.*Rp25\.000\.000/
  );
});

test("AR full lifecycle: allocation proposed -> approved -> reversal proposed -> reversal approved -> Propose allowed again on CANDIDATE", () => {
  const candidate = {
    paymentEventId: "pmt-1",
    outcome: "CANDIDATE" as const,
    allocations: [
      {
        invoiceId: "inv-1",
        externalId: "INV-001",
        amount: "50000000",
        expectedVersion: 3,
      },
    ],
  };

  // Step 1: Allocation proposed (PENDING_APPROVAL) -> cannot propose again
  const step1Proposals: ProposalRecord[] = [
    {
      id: "prop-alloc-1",
      type: "AR_ALLOCATION",
      status: "PENDING_APPROVAL",
      payload: { paymentEventId: "pmt-1", allocations: candidate.allocations },
      rationale: "Initial allocation",
      proposerName: "Finance Analyst",
      createdAt: "2026-12-26T09:00:00.000Z",
    },
  ];
  assert.equal(findPendingArProposalForPayment(step1Proposals, "pmt-1")?.id, "prop-alloc-1");
  assert.equal(canProposeArCandidate(step1Proposals, candidate), false);

  // Step 2: Allocation approved, reversal proposed, then reversal approved -> engine emits CANDIDATE again
  const afterReversalApprovedProposals: ProposalRecord[] = [
    {
      id: "prop-alloc-1",
      type: "AR_ALLOCATION",
      status: "APPROVED",
      payload: { paymentEventId: "pmt-1", allocations: candidate.allocations },
      rationale: "Initial allocation",
      proposerName: "Finance Analyst",
      decidedByName: "Finance Reviewer",
      decidedAt: "2026-12-26T09:15:00.000Z",
      createdAt: "2026-12-26T09:00:00.000Z",
    },
    {
      id: "prop-rev-1",
      type: "AR_REVERSAL",
      status: "APPROVED",
      targetEntityId: "alloc-1",
      payload: { allocationEntryId: "alloc-1" },
      rationale: "Reverse allocation for re-matching",
      proposerName: "Finance Analyst",
      decidedByName: "Finance Reviewer",
      decidedAt: "2026-12-26T10:15:00.000Z",
      createdAt: "2026-12-26T10:00:00.000Z",
    },
  ];

  // No pending proposal exists for pmt-1 -> Propose MUST be allowed again even though an older APPROVED proposal exists
  assert.equal(findPendingArProposalForPayment(afterReversalApprovedProposals, "pmt-1"), null);
  assert.equal(canProposeArCandidate(afterReversalApprovedProposals, candidate), true);
});

test("PG proposal helpers strictly match batchId and format batch/credit/amount", () => {
  const proposals: ProposalRecord[] = [
    {
      id: "pg-prop-1",
      type: "PG_SETTLEMENT_LINK",
      status: "PENDING_APPROVAL",
      payload: { batchId: "batch-1", bankCreditId: "bank-1" },
      rationale: "Link batch-1",
      proposerName: "alice",
      createdAt: "2026-12-26T09:00:00.000Z",
    },
  ];
  const batches: GatewaySettlementBatch[] = [
    {
      id: "batch-1",
      batchRef: "BATCH-2026-901",
      merchantKey: "MERCH-01",
      providerKey: "GW-DEMO",
      expectedPayoutDate: "2026-12-27",
      payoutReference: "PAYOUT-901",
      reportedNetAmount: "2450000",
      currency: "IDR",
    },
  ];
  const evals: PgBatchEvaluation[] = [
    {
      batchId: "batch-1",
      batchRef: "BATCH-2026-901",
      status: "BANK_MATCH_PROPOSED",
      matchedItemCount: 1,
      missingStoreTxPaymentIds: [],
      sumGross: "2500000",
      sumDocumentedFee: "50000",
      sumAdjustment: "0",
      computedNet: "2450000",
      reportedNet: "2450000",
      matchedBankCreditId: "bank-1",
      bankCreditAmount: "2450000",
      residualVariance: "0",
      explanation: "Exact match",
    },
  ];
  const bankCredits: PgBankCredit[] = [
    {
      id: "bank-1",
      externalId: "PGBANK-01",
      bookingDate: "2026-12-26",
      amount: "2450000",
      reference: "SETTLEMENT PAYOUT-901 GW-DEMO",
      usageClass: "UNCLASSIFIED",
    },
  ];

  assert.equal(findPgProposalForBatch(proposals, "batch-1").pending?.id, "pg-prop-1");
  assert.equal(findPgProposalForBatch(proposals, "batch-2").pending, null);

  const summary = formatPgProposalSummary(proposals[0], batches, evals, bankCredits);
  assert.equal(summary.batchRef, "BATCH-2026-901");
  assert.equal(summary.bankCreditRef, "PGBANK-01");
  assert.equal(summary.formattedAmount, "Rp2.450.000");
});

test("Contract proposal helpers strictly match contractVersionId and format summary", () => {
  const proposals: ProposalRecord[] = [
    {
      id: "cr-prop-1",
      type: "CONTRACT_VERSION_APPROVAL",
      status: "SUBMITTED",
      payload: { contractVersionId: "cv-1" },
      rationale: "Approve MSA v2",
      proposerName: "alice",
      createdAt: "2026-12-26T09:00:00.000Z",
    },
  ];
  const contracts: ContractVersion[] = [
    {
      id: "cv-1",
      contractRef: "MSA-CONTOH-A-2026",
      counterpartyKey: "CUST-CONTOH-A",
      versionNumber: 2,
      effectiveFrom: "2026-01-01",
      effectiveTo: "2026-12-31",
      status: "REVIEW_REQUIRED",
      terms: [
        {
          id: "t-1",
          itemKey: "SAAS-FEE",
          kind: "FIXED_FEE",
          priceIdr: "50000000",
          discountIdr: "0",
          currency: "IDR",
          taxBasis: "EXCLUSIVE",
          page: 2,
          quote: "Rp50.000.000",
        },
      ],
    },
  ];

  assert.equal(findContractProposalForVersion(proposals, "cv-1").pending?.id, "cr-prop-1");
  assert.equal(findContractProposalForVersion(proposals, "cv-2").pending, null);

  const summary = formatContractProposalSummary(proposals[0], contracts);
  assert.equal(summary.contractLabel, "MSA-CONTOH-A-2026 v2");
  assert.equal(summary.counterparty, "CUST-CONTOH-A");
  assert.equal(summary.formattedAmount, "Rp50.000.000");
});

test("AR_REVERSAL ignores payload.allocationId alias and targetEntityId fallback, requiring payload.allocationEntryId", () => {
  const paymentById = new Map<string, BankPaymentEvent>([
    [
      "pmt-1",
      {
        id: "pmt-1",
        externalId: "BCA-REV-001",
        customerKey: "CUST-A",
        bookingDate: "2026-12-26",
        currency: "IDR",
        amount: "25000000",
        unappliedAmount: "0",
        reference: "INV-REV-001",
        payerName: "PT CONTOH A",
        version: 2,
      },
    ],
  ]);
  const invoices: SalesInvoice[] = [
    {
      id: "inv-1",
      externalId: "INV-REV-001",
      customerKey: "CUST-A",
      issueDate: "2026-12-01",
      dueDate: "2026-12-31",
      currency: "IDR",
      faceValue: "25000000",
      outstanding: "0",
      version: 2,
    },
  ];
  const allocations: AllocationEntry[] = [
    {
      id: "alloc-1",
      paymentEventId: "pmt-1",
      invoiceId: "inv-1",
      amount: "25000000",
      entryKind: "ALLOCATION",
      proposalId: "ar-prop-1",
      approvedBy: "reviewer-1",
      createdAt: "2026-12-26T10:00:00.000Z",
    },
  ];

  // Legacy alias payload.allocationId + targetEntityId must NOT resolve alloc-1
  const aliasOnlyProposal: ProposalRecord = {
    id: "ar-rev-legacy",
    type: "AR_REVERSAL",
    status: "PENDING_APPROVAL",
    targetEntityId: "alloc-1",
    payload: {
      allocationId: "alloc-1",
    },
    rationale: "Legacy alias payload",
    proposerName: "Finance Analyst",
    createdAt: "2026-12-26T11:00:00.000Z",
  };
  const legacySummary = formatArProposalSummary(
    aliasOnlyProposal,
    paymentById,
    invoices,
    allocations
  );
  assert.equal(legacySummary.receiptRef, "ar-rev-legacy");
  assert.deepEqual(legacySummary.invoiceRefs, []);
  assert.equal(legacySummary.amountIdr, "0");

  // Canonical payload.allocationEntryId resolves alloc-1 cleanly
  const canonicalProposal: ProposalRecord = {
    id: "ar-rev-canonical",
    type: "AR_REVERSAL",
    status: "PENDING_APPROVAL",
    targetEntityId: "alloc-1",
    payload: {
      allocationEntryId: "alloc-1",
    },
    rationale: "Canonical reversal payload",
    proposerName: "Finance Analyst",
    createdAt: "2026-12-26T11:05:00.000Z",
  };
  const canonicalSummary = formatArProposalSummary(
    canonicalProposal,
    paymentById,
    invoices,
    allocations
  );
  assert.equal(canonicalSummary.receiptRef, "BCA-REV-001");
  assert.deepEqual(canonicalSummary.invoiceRefs, ["INV-REV-001"]);
  assert.equal(canonicalSummary.formattedAmount, "Rp25.000.000");
});

test("AR_ALLOCATION with PPH23 deduction formats exact cash + deduction label", () => {
  const paymentById = new Map<string, BankPaymentEvent>([
    [
      "pmt-pph",
      {
        id: "pmt-pph",
        externalId: "BC-PPH",
        customerKey: "CUST-B",
        bookingDate: "2026-12-26",
        currency: "IDR",
        amount: "9800000",
        unappliedAmount: "9800000",
        reference: "SI-PPH",
        payerName: "PT JASA B",
        version: 1,
      },
    ],
  ]);
  const invoices: SalesInvoice[] = [
    {
      id: "inv-pph",
      externalId: "SI-PPH",
      customerKey: "CUST-B",
      issueDate: "2026-12-01",
      dueDate: "2026-12-31",
      currency: "IDR",
      faceValue: "10000000",
      outstanding: "10000000",
      version: 1,
    },
  ];
  const deductionProposal: ProposalRecord = {
    id: "ar-prop-pph",
    type: "AR_ALLOCATION",
    status: "PENDING_APPROVAL",
    targetEntityId: "pmt-pph",
    payload: {
      paymentEventId: "pmt-pph",
      allocations: [{ invoiceId: "inv-pph", amount: "9800000" }],
      deduction: {
        invoiceId: "inv-pph",
        category: "PPH23",
        amount: "200000",
        proofArtifactId: "BUKTI-PPH23-001",
      },
    },
    rationale: "Atomic PPh 23 allocation",
    proposerName: "Finance Analyst",
    createdAt: "2026-12-26T12:00:00.000Z",
  };

  const summary = formatArProposalSummary(deductionProposal, paymentById, invoices);
  assert.equal(
    summary.summaryLabel,
    "BC-PPH → SI-PPH · kas Rp9.800.000 + PPh 23 Rp200.000"
  );
  assert.equal(
    summary.approveButtonLabel,
    "Approve BC-PPH → SI-PPH · kas Rp9.800.000 + PPh 23 Rp200.000"
  );
  assert.equal(summary.amountIdr, "10000000");
  assert.equal(summary.formattedAmount, "Rp10.000.000");
});

test("AR_ADJUSTMENT displays invoice number + category + payload.amount (never Rp0)", () => {
  const paymentById = new Map<string, BankPaymentEvent>();
  const invoices: SalesInvoice[] = [
    {
      id: "inv-004",
      externalId: "SI-004",
      customerKey: "CUST-C",
      issueDate: "2026-12-01",
      dueDate: "2026-12-31",
      currency: "IDR",
      faceValue: "10000000",
      outstanding: "200000",
      version: 2,
    },
  ];
  const adjProposal: ProposalRecord = {
    id: "ar-adj-1",
    type: "AR_ADJUSTMENT",
    status: "PENDING_APPROVAL",
    targetEntityId: "inv-004",
    payload: {
      invoiceId: "inv-004",
      category: "PPH23",
      amount: "200000",
      proofArtifactId: "BUKTI-PPH23-004",
    },
    rationale: "Standalone PPh 23 adjustment",
    proposerName: "Finance Analyst",
    createdAt: "2026-12-26T12:30:00.000Z",
  };

  const summary = formatArProposalSummary(adjProposal, paymentById, invoices);
  assert.equal(summary.receiptRef, "SI-004");
  assert.equal(summary.counterparty, "CUST-C");
  assert.deepEqual(summary.invoiceRefs, ["SI-004"]);
  assert.equal(summary.amountIdr, "200000");
  assert.equal(summary.formattedAmount, "Rp200.000");
  assert.notEqual(summary.formattedAmount, "Rp0");
  assert.equal(summary.summaryLabel, "SI-004 · PPh 23 Rp200.000");
  assert.equal(summary.approveButtonLabel, "Approve SI-004 · PPh 23 Rp200.000");
});

test("AR_REVERSAL with linked deduction (same proposalId) shows BOTH cash and deduction amounts on approve button", () => {
  const paymentById = new Map<string, BankPaymentEvent>([
    [
      "pe-pph",
      {
        id: "pe-pph",
        externalId: "BC-PPH",
        customerKey: "CUST-C",
        bookingDate: "2026-12-26",
        currency: "IDR",
        amount: "9800000",
        unappliedAmount: "0",
        reference: "SI-PPH",
        payerName: "PT CONTOH C",
        version: 2,
      },
    ],
  ]);
  const invoices: SalesInvoice[] = [
    {
      id: "inv-pph",
      externalId: "SI-PPH",
      customerKey: "CUST-C",
      issueDate: "2026-12-01",
      dueDate: "2026-12-31",
      currency: "IDR",
      faceValue: "10000000",
      outstanding: "0",
      version: 2,
    },
  ];
  const allocations: AllocationEntry[] = [
    {
      id: "alloc-pph-1",
      paymentEventId: "pe-pph",
      invoiceId: "inv-pph",
      amount: "9800000",
      entryKind: "ALLOCATION",
      proposalId: "prop-atomic-1",
      approvedBy: "reviewer-1",
      createdAt: "2026-12-26T10:00:00.000Z",
    },
  ];
  const adjustments = [
    {
      id: "adj-pph-1",
      invoiceId: "inv-pph",
      category: "PPH23",
      amount: "200000",
      entryKind: "ADJUSTMENT",
      proofArtifactId: "BP-PPH23-001",
      proposalId: "prop-atomic-1",
      approvedBy: "reviewer-1",
      createdAt: "2026-12-26T10:00:00.000Z",
    },
  ];
  const revProposal: ProposalRecord = {
    id: "prop-rev-atomic",
    type: "AR_REVERSAL",
    status: "SUBMITTED",
    targetEntityId: "alloc-pph-1",
    payload: { allocationEntryId: "alloc-pph-1" },
    rationale: "Reverse atomic cash + PPh 23",
    proposerName: "Finance Analyst",
    createdAt: "2026-12-26T11:00:00.000Z",
  };

  const summary = formatArProposalSummary(
    revProposal,
    paymentById,
    invoices,
    allocations,
    adjustments
  );
  assert.equal(summary.amountIdr, "10000000");
  assert.equal(summary.formattedAmount, "Rp10.000.000");
  assert.equal(
    summary.summaryLabel,
    "BC-PPH → SI-PPH · kas Rp9.800.000 + PPh 23 Rp200.000"
  );
  assert.equal(
    summary.approveButtonLabel,
    "Approve reversal BC-PPH → SI-PPH · kas Rp9.800.000 + PPh 23 Rp200.000"
  );
});
