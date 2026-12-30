import type { StepCatalogItem } from "./types";

export const STEP_CATALOG: StepCatalogItem[] = [
  {
    id: "send-webhook",
    category: "NOTIFY",
    kind: "ACTION",
    title: "Send signed webhook",
    subtitle: "HMAC-SHA256 to an HTTPS endpoint",
    description: "HMAC-SHA256 to an HTTPS endpoint",
  },
  {
    id: "email-reviewer",
    category: "NOTIFY",
    kind: "ACTION",
    title: "Email reviewer",
    subtitle: "Ask reviewer-1 to approve",
    description: "Ask reviewer-1 to approve",
  },
  {
    id: "condition-branch",
    category: "LOGIC",
    kind: "CONDITION",
    title: "Condition",
    subtitle: "Branch on a field or result",
    description: "Branch on a field or result",
  },
  {
    id: "wait-approval",
    category: "LOGIC",
    kind: "ACTION",
    title: "Wait for approval",
    subtitle: "Pause until a Reviewer signs off",
    description: "Pause until a Reviewer signs off",
  },
  {
    id: "run-ap-match",
    category: "RECONCILE",
    kind: "ACTION",
    title: "Run AP 3-way match",
    subtitle: "PO vs GR vs invoice",
    description: "PO vs GR vs invoice",
  },
  {
    id: "run-pg-clearing",
    category: "RECONCILE",
    kind: "ACTION",
    title: "Run PG clearing",
    subtitle: "Gross - fees = bank credit",
    description: "Gross - fees = bank credit",
  },
];

export const FLOW_TRIGGER_LABELS: Record<string, string> = {
  "api.batch.received": "API Batch Received",
  "csv.uploaded": "Spreadsheet Uploaded (CSV / Excel)",
  "settlement.file.received": "Gateway Settlement Received",
  "document.extracted": "PDF / Document Extracted",
  "contract.approved": "Contract Version Approved",
  "case.opened": "Exception Case Opened",
};

export function formatFlowTriggerLabel(trigger?: string | null): string {
  if (!trigger) return "—";
  if (FLOW_TRIGGER_LABELS[trigger]) return FLOW_TRIGGER_LABELS[trigger];
  return trigger
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export const CANONICAL_WEBHOOK_EVENTS = [
  "resolution.approved",
  "ingestion.batch.committed",
  "ingestion.batch.rejected",
  "reconciliation.run.completed",
  "case.opened",
  "case.resolved",
  "contract.version.approved",
  "settlement.reconciled",
] as const;

export const DEFAULT_BATCH_JSON = JSON.stringify(
  {
    sourceNamespace: "erp-open-api",
    recordType: "BANK_CREDIT",
    records: [
      {
        externalId: "API-BK-20261226-01",
        bookingDate: "2026-12-26",
        amount: "25000000",
        currency: "IDR",
        reference: "OPEN API TRANSFER INV-API-001",
        payerName: "PT API SANDBOX",
      },
    ],
  },
  null,
  2
);
