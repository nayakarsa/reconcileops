import type { TenantPolicy } from "@reconcileops/domain";
import type { BankPaymentEventInput, OpenSalesInvoice } from "./ar-engine.js";
import type {
  ApprovedGoodsReceiptLineInput,
  PoLineInput,
  PurchaseInvoiceLineInput,
} from "./ap-engine.js";
import type {
  GatewaySettlementBatchInput,
  GatewaySettlementItemInput,
  PgBankCreditCandidate,
  StoreTransactionInput,
} from "./pg-engine.js";
import type { ContractVersionInput, CrInvoiceLineInput } from "./cr-engine.js";

export const DEFAULT_DEMO_POLICY: TenantPolicy = {
  tenantId: "tenant-prod-01",
  enabledDomains: ["AR", "AP", "CR", "PG"],
  amountToleranceIdr: "0",
  roundingPolicy: "QUARANTINE_FRACTIONAL",
  apiBatchMode: "QUARANTINE_INVALID",
  pph23SuggestionEnabled: true,
  bankFeeMinIdr: "2500",
  bankFeeMaxIdr: "35000",
};

/**
 * Official Synthetic AR Fixtures from PRD §4 & SRS T-10 / T-41
 */
export const SYNTHETIC_AR_INVOICES: OpenSalesInvoice[] = [
  {
    id: "inv-001",
    externalId: "INV-001",
    customerKey: "PT-CONTOH-A",
    issueDate: "2026-12-01",
    dueDate: "2026-12-31",
    currency: "IDR",
    faceValue: "50000000",
    outstanding: "50000000",
    version: 1,
  },
  {
    id: "inv-002",
    externalId: "INV-002",
    customerKey: "PT-CONTOH-A",
    issueDate: "2026-12-05",
    dueDate: "2027-01-04",
    currency: "IDR",
    faceValue: "30000000",
    outstanding: "30000000",
    version: 1,
  },
  {
    id: "inv-003",
    externalId: "INV-003",
    customerKey: "PT-CONTOH-A",
    issueDate: "2026-12-10",
    dueDate: "2027-01-09",
    currency: "IDR",
    faceValue: "20000000",
    outstanding: "20000000",
    version: 1,
  },
  {
    id: "inv-004",
    externalId: "INV-004",
    customerKey: "PT-JASA-B",
    issueDate: "2026-12-12",
    dueDate: "2027-01-11",
    currency: "IDR",
    faceValue: "10000000",
    outstanding: "10000000",
    version: 1,
  },
];

export const SYNTHETIC_BANK_PAYMENTS: BankPaymentEventInput[] = [
  {
    id: "pe-001",
    externalId: "T-001",
    customerKey: "PT-CONTOH-A",
    bookingDate: "2026-12-20",
    currency: "IDR",
    unappliedAmount: "78000000",
    reference: "TRF PEMBAYARAN INV-001 DAN INV-002 PT CONTOH A",
    payerName: "PT CONTOH A",
    version: 1,
  },
  {
    id: "pe-002",
    externalId: "T-002",
    customerKey: "PT-JASA-B",
    bookingDate: "2026-12-22",
    currency: "IDR",
    unappliedAmount: "9800000",
    reference: "BAYAR INV-004 POTONG PPH 23",
    payerName: "PT JASA B",
    version: 1,
  },
];

/**
 * Official Synthetic AP Short Shipment Fixture (50 dus ordered, 45 accepted, 50 billed -> HOLD Rp1m)
 */
export const SYNTHETIC_AP_PO_LINE: PoLineInput = {
  id: "po-line-001",
  poRef: "PO-2026-088",
  vendorKey: "VENDOR-BOX-A",
  itemKey: "KARTON-PACKAGING-DUS",
  orderedQty: 50,
  unit: "dus",
  unitPrice: "200000",
  currency: "IDR",
  taxBasis: "EXCLUSIVE",
};

export const SYNTHETIC_AP_GR_LINE: ApprovedGoodsReceiptLineInput = {
  id: "gr-line-001",
  receiptRef: "SJ-2026-088-REV1",
  poLineId: "po-line-001",
  acceptedQty: 50,
  returnedQty: 5,
  qtyBasis: "GROSS",
  unit: "dus",
  approved: true,
};

export const SYNTHETIC_AP_INVOICE_HELD: PurchaseInvoiceLineInput = {
  id: "pinv-line-001",
  purchaseInvoiceId: "PINV-VENDOR-001",
  vendorKey: "VENDOR-BOX-A",
  poLineId: "po-line-001",
  itemKey: "KARTON-PACKAGING-DUS",
  billedQty: 50,
  unit: "dus",
  billedUnitPrice: "200000",
  billedAmount: "10000000",
  currency: "IDR",
  taxBasis: "EXCLUSIVE",
};

export const SYNTHETIC_AP_INVOICE_REVISED: PurchaseInvoiceLineInput = {
  id: "pinv-line-002",
  purchaseInvoiceId: "PINV-VENDOR-001-REV1",
  vendorKey: "VENDOR-BOX-A",
  poLineId: "po-line-001",
  itemKey: "KARTON-PACKAGING-DUS",
  billedQty: 45,
  unit: "dus",
  billedUnitPrice: "200000",
  billedAmount: "9000000",
  currency: "IDR",
  taxBasis: "EXCLUSIVE",
  supersedesInvoiceId: "PINV-VENDOR-001",
};

/**
 * Official Synthetic PG Settlement Fixtures (PRD §4 & SRS T-22..T-25)
 * Batch 1: Gross 1m, Fee 25k, Net 975k -> exact match bank credit 975k
 * Batch 2: Gross 500k, Fee 12.5k, Net 487.5k -> bank credit 477.5k (residual -10k PG_NET_VARIANCE)
 */
export const SYNTHETIC_PG_STORE_TXS: StoreTransactionInput[] = [
  {
    id: "stx-001",
    merchantKey: "MERCH-TOKO-01",
    providerKey: "GW-DEMO",
    orderId: "ORD-2026-101",
    paymentId: "PAY-GW-101",
    status: "CAPTURED",
    grossAmount: "600000",
    currency: "IDR",
    captureDate: "2026-12-20",
  },
  {
    id: "stx-002",
    merchantKey: "MERCH-TOKO-01",
    providerKey: "GW-DEMO",
    orderId: "ORD-2026-102",
    paymentId: "PAY-GW-102",
    status: "CAPTURED",
    grossAmount: "400000",
    currency: "IDR",
    captureDate: "2026-12-20",
  },
  {
    id: "stx-003",
    merchantKey: "MERCH-TOKO-01",
    providerKey: "GW-DEMO",
    orderId: "ORD-2026-103",
    paymentId: "PAY-GW-103",
    status: "CAPTURED",
    grossAmount: "500000",
    currency: "IDR",
    captureDate: "2026-12-21",
  },
];

export const SYNTHETIC_PG_BATCHES: GatewaySettlementBatchInput[] = [
  {
    id: "pg-batch-001",
    batchRef: "SET-20261220-01",
    merchantKey: "MERCH-TOKO-01",
    providerKey: "GW-DEMO",
    expectedPayoutDate: "2026-12-22",
    payoutReference: "PAYOUT-SET-001",
    reportedNetAmount: "975000",
    currency: "IDR",
  },
  {
    id: "pg-batch-002",
    batchRef: "SET-20261221-02",
    merchantKey: "MERCH-TOKO-01",
    providerKey: "GW-DEMO",
    expectedPayoutDate: "2026-12-23",
    payoutReference: "PAYOUT-SET-002",
    reportedNetAmount: "487500",
    currency: "IDR",
  },
];

export const SYNTHETIC_PG_ITEMS: GatewaySettlementItemInput[] = [
  {
    id: "pg-item-001",
    batchId: "pg-batch-001",
    merchantKey: "MERCH-TOKO-01",
    providerKey: "GW-DEMO",
    paymentId: "PAY-GW-101",
    gatewayTxId: "GW-TX-9001",
    grossAmount: "600000",
    feeAmount: "15000",
    adjustmentAmount: "0",
    netAmount: "585000",
    currency: "IDR",
  },
  {
    id: "pg-item-002",
    batchId: "pg-batch-001",
    merchantKey: "MERCH-TOKO-01",
    providerKey: "GW-DEMO",
    paymentId: "PAY-GW-102",
    gatewayTxId: "GW-TX-9002",
    grossAmount: "400000",
    feeAmount: "10000",
    adjustmentAmount: "0",
    netAmount: "390000",
    currency: "IDR",
  },
  {
    id: "pg-item-003",
    batchId: "pg-batch-002",
    merchantKey: "MERCH-TOKO-01",
    providerKey: "GW-DEMO",
    paymentId: "PAY-GW-103",
    gatewayTxId: "GW-TX-9003",
    grossAmount: "500000",
    feeAmount: "12500",
    adjustmentAmount: "0",
    netAmount: "487500",
    currency: "IDR",
  },
];

export const SYNTHETIC_PG_BANK_CREDITS: PgBankCreditCandidate[] = [
  {
    id: "pg-bank-001",
    externalId: "BNK-PG-001",
    bookingDate: "2026-12-22",
    amount: "975000",
    reference: "SETTLEMENT PAYOUT-SET-001 MERCH-TOKO-01",
    usageClass: "UNCLASSIFIED",
  },
  {
    id: "pg-bank-002",
    externalId: "BNK-PG-002",
    bookingDate: "2026-12-23",
    amount: "477500",
    reference: "SETTLEMENT PAYOUT-SET-002 MERCH-TOKO-01",
    usageClass: "UNCLASSIFIED",
  },
];

/**
 * Official Synthetic CR Contract Fixtures (PRD §4 & SRS T-13..T-14)
 * INV-001 Rp50m == Contract Rp50m (COMPLIANT)
 * INV-002 Rp30m vs Contract Rp32m (MISMATCH -2m possible underbilling)
 * INV-003 missing service_date (INSUFFICIENT_EVIDENCE)
 */
export const SYNTHETIC_CONTRACTS: ContractVersionInput[] = [
  {
    id: "ctr-ver-001",
    contractRef: "CTR-2026-CONTOH-A",
    counterpartyKey: "PT-CONTOH-A",
    versionNumber: 1,
    effectiveFrom: "2026-01-01",
    effectiveTo: "2026-12-31",
    status: "APPROVED",
    terms: [
      {
        id: "term-001",
        itemKey: "RETAINER-CORE",
        kind: "FIXED_FEE",
        priceIdr: "50000000",
        discountIdr: "0",
        currency: "IDR",
        taxBasis: "EXCLUSIVE",
        page: 2,
        quote: "Pasal 4.1: Biaya retainer bulanan paket Core sebesar Rp50.000.000 (belum termasuk PPN).",
      },
      {
        id: "term-002",
        itemKey: "MANAGED-OPS",
        kind: "FIXED_FEE",
        priceIdr: "32000000",
        discountIdr: "0",
        currency: "IDR",
        taxBasis: "EXCLUSIVE",
        page: 3,
        quote: "Pasal 4.2: Biaya Managed Operations bulanan ditetapkan sebesar Rp32.000.000 eksklusif pajak.",
      },
    ],
  },
  {
    id: "ctr-ver-002-draft",
    contractRef: "CTR-2026-CONTOH-A",
    counterpartyKey: "PT-CONTOH-A",
    versionNumber: 2,
    effectiveFrom: "2027-01-01",
    effectiveTo: "2027-12-31",
    status: "REVIEW_REQUIRED",
    terms: [
      {
        id: "term-003",
        itemKey: "RETAINER-CORE",
        kind: "FIXED_FEE",
        priceIdr: "55000000",
        discountIdr: "0",
        currency: "IDR",
        taxBasis: "EXCLUSIVE",
        page: 1,
        quote: "Addendum 2027: Penyesuaian tarif Retainer Core menjadi Rp55.000.000 per bulan.",
      },
    ],
  },
];

export const SYNTHETIC_CR_INVOICE_LINES: CrInvoiceLineInput[] = [
  {
    invoiceId: "inv-001",
    externalInvoiceId: "INV-001",
    counterpartyKey: "PT-CONTOH-A",
    itemKey: "RETAINER-CORE",
    serviceDate: "2026-12-01",
    qty: 1,
    billedAmount: "50000000",
    currency: "IDR",
    taxBasis: "EXCLUSIVE",
  },
  {
    invoiceId: "inv-002",
    externalInvoiceId: "INV-002",
    counterpartyKey: "PT-CONTOH-A",
    itemKey: "MANAGED-OPS",
    serviceDate: "2026-12-05",
    qty: 1,
    billedAmount: "30000000",
    currency: "IDR",
    taxBasis: "EXCLUSIVE",
  },
  {
    invoiceId: "inv-003",
    externalInvoiceId: "INV-003",
    counterpartyKey: "PT-CONTOH-A",
    itemKey: "RETAINER-CORE",
    serviceDate: null,
    qty: 1,
    billedAmount: "20000000",
    currency: "IDR",
    taxBasis: "EXCLUSIVE",
  },
];
