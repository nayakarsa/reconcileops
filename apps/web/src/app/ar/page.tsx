"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  X,
  XCircle,
} from "lucide-react";
import {
  ApiError,
  apiFetch,
  formatEnumLabel,
  formatIdr,
  formatJakartaTime,
  uploadDatasetCsv,
  type AdjustmentCategory,
  type ArMatchCandidate,
  type ArStateResponse,
  type ProposalRecord,
} from "@/lib/api";
import { isPendingProposalStatus } from "@/lib/ap-view";
import {
  findPendingArProposalForPayment,
  formatAdjustmentCategoryLabel,
  formatArProposalSummary,
} from "@/lib/proposal-helpers";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { GovernanceBadge, Sheet, governanceRowClass } from "@/components/ui/primitives";
import { ReconcileFlowBar } from "@/components/ui/ReconcileFlowBar";
import { KpiStripSkeleton, TableCardSkeleton } from "@/components/Skeleton";

type ArTab = "candidates" | "receipts" | "invoices" | "proposals";

const ADJUSTMENT_CATEGORIES: Array<{
  value: AdjustmentCategory;
  label: string;
  proofRequired: boolean;
}> = [
  { value: "PPH23", label: "PPh 23", proofRequired: true },
  { value: "BANK_FEE", label: "Bank Fee", proofRequired: false },
  { value: "CREDIT_NOTE", label: "Credit Note", proofRequired: true },
  { value: "OTHER", label: "Other", proofRequired: true },
];

function isProofRequiredForCategory(category: AdjustmentCategory): boolean {
  return category !== "BANK_FEE";
}

function resolveCandidateDeductionCategory(
  cand: ArMatchCandidate
): AdjustmentCategory | null {
  const rawCat =
    cand.suggestedDeduction?.category ?? cand.deductionCategory ?? null;
  if (
    rawCat === "PPH23" ||
    rawCat === "BANK_FEE" ||
    rawCat === "CREDIT_NOTE" ||
    rawCat === "OTHER"
  ) {
    return rawCat;
  }
  const codes = [
    ...(cand.reasonCodes ?? []),
    ...(cand.reasonCode ? [cand.reasonCode] : []),
    ...(cand.suggestedDeduction?.reasonCode
      ? [cand.suggestedDeduction.reasonCode]
      : []),
  ];
  if (codes.includes("AR_SUGGESTED_PPH23")) return "PPH23";
  if (codes.includes("AR_SUGGESTED_BANK_FEE")) return "BANK_FEE";
  if (cand.evidenceTier === "SUGGESTED_DEDUCTION") return "OTHER";
  return null;
}

function sumBigIntStrings(values: Array<string | number | null | undefined>): string {
  let total = BigInt(0);
  for (const v of values) {
    if (v === null || v === undefined || v === "") continue;
    const raw = String(v).trim();
    if (/^-?\d+$/.test(raw)) {
      total += BigInt(raw);
    }
  }
  return total.toString();
}

export default function ArWorkbenchPage() {
  const { demoUser, demoEnv, authUser, contextVersion } = useDemoContext();
  const [state, setState] = useState<ArStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<BannerNotice | null>(null);
  const [activeTab, setActiveTab] = useState<ArTab>("candidates");
  const [searchQuery, setSearchQuery] = useState("");
  const [candidateProofByPaymentId, setCandidateProofByPaymentId] = useState<
    Record<string, string>
  >({});

  // Standalone AR_ADJUSTMENT form state (Sales invoices tab)
  const [showAdjustmentForm, setShowAdjustmentForm] = useState(false);
  const [showQuickEntry, setShowQuickEntry] = useState(false);
  const [quickEntryKind, setQuickEntryKind] = useState<"SALES_INVOICE" | "DIRECT_BANK_CREDIT">("SALES_INVOICE");
  const [entryRef, setEntryRef] = useState("");
  const [entryCounterparty, setEntryCounterparty] = useState("");
  const [entryAmount, setEntryAmount] = useState("");
  const [entryDate, setEntryDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [entryDueOrNote, setEntryDueOrNote] = useState("");
  const [adjInvoiceId, setAdjInvoiceId] = useState("");
  const [adjCategory, setAdjCategory] = useState<AdjustmentCategory>("PPH23");
  const [adjAmount, setAdjAmount] = useState("");
  const [adjProofArtifactId, setAdjProofArtifactId] = useState("");
  const [adjNote, setAdjNote] = useState("");

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("q") ?? "";
    if (q) setSearchQuery(q);
  }, []);

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<ArStateResponse>("/internal/v1/ar/state", {
        demoUser,
        demoEnv,
      });
      setState(res);
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to load AR Workbench",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setLoading(false);
    }
  }, [demoUser, demoEnv]);

  useEffect(() => {
    void loadState();
  }, [loadState, contextVersion]);

  const handleRunMatch = async () => {
    setBusyKey("run-match");
    setNotice(null);
    try {
      const res = await apiFetch<{ candidates: ArMatchCandidate[]; openCasesCount: number }>(
        "/internal/v1/ar/run-match",
        {
          method: "POST",
          demoUser,
          demoEnv,
        }
      );
      setNotice({
        type: "success",
        title: "Deterministic AR Match Completed",
        message: `Generated ${res.candidates.length} match evaluation(s). Open exception cases: ${res.openCasesCount}.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission Denied (HTTP 403)"
            : "Match Run Failed",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleProposeCandidate = async (candidate: ArMatchCandidate) => {
    const key = `propose-${candidate.paymentEventId}`;
    const deductionCategory = resolveCandidateDeductionCategory(candidate);
    const proofArtifactId = (
      candidateProofByPaymentId[candidate.paymentEventId] ?? ""
    ).trim();

    if (
      deductionCategory &&
      isProofRequiredForCategory(deductionCategory) &&
      !proofArtifactId
    ) {
      setNotice({
        type: "error",
        title: "Proof Reference Required",
        message: `Enter a proof reference (e.g. BUKTI-PPH23-001) before proposing a ${formatAdjustmentCategoryLabel(
          deductionCategory
        )} deduction.`,
      });
      return;
    }

    setBusyKey(key);
    setNotice(null);
    try {
      const strictAllocations = candidate.allocations.map((a) => ({
        invoiceId: a.invoiceId,
        amount: a.amount,
      }));
      const deductionInvoiceId = candidate.allocations[0]?.invoiceId ?? "";
      const payload: Record<string, unknown> = {
        paymentEventId: candidate.paymentEventId,
        allocations: strictAllocations,
        ...(deductionCategory && deductionInvoiceId
          ? {
              deduction: {
                invoiceId: deductionInvoiceId,
                category: deductionCategory,
                ...(proofArtifactId ? { proofArtifactId } : {}),
              },
            }
          : {}),
      };
      const reason = deductionCategory
        ? `Propose atomic AR allocation with ${formatAdjustmentCategoryLabel(
            deductionCategory
          )} deduction${proofArtifactId ? ` (proof ${proofArtifactId})` : ""}`
        : `Propose deterministic AR allocation (${candidate.tier ?? "MATCH"}) for ${candidate.allocations.map((a) => a.externalId).join(", ")}`;

      const res = await apiFetch<{ proposal: ProposalRecord }>("/internal/v1/proposals", {
        method: "POST",
        body: JSON.stringify({
          type: "AR_ALLOCATION",
          targetEntityId: candidate.paymentEventId,
          payload,
          reason,
        }),
        demoUser,
        demoEnv,
      });

      if (deductionCategory) {
        setCandidateProofByPaymentId((prev) => {
          const next = { ...prev };
          delete next[candidate.paymentEventId];
          return next;
        });
      }

      const actorName =
        authUser?.userName ||
        authUser?.email ||
        res.proposal.proposerName ||
        demoUser;
      setNotice({
        type: "success",
        title: `Proposal ${res.proposal.id} Submitted`,
        message: `Submitted by ${actorName}. Switch role to Finance Reviewer in the top bar to approve, or try clicking Approve as ${actorName} to verify 403 Maker-Checker enforcement.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Action Blocked by RBAC (HTTP 403)"
            : "Proposal Submission Failed",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleProposeAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedAmount = adjAmount.replace(/[^\d]/g, "");
    const proof = adjProofArtifactId.trim();
    const note = adjNote.trim();
    const requiresProof = isProofRequiredForCategory(adjCategory);

    if (!adjInvoiceId) {
      setNotice({
        type: "error",
        title: "Invoice Required",
        message: "Select a sales invoice to adjust.",
      });
      return;
    }
    if (!cleanedAmount || BigInt(cleanedAmount) <= 0n) {
      setNotice({
        type: "error",
        title: "Invalid Amount",
        message: "Enter a positive integer IDR amount.",
      });
      return;
    }
    if (requiresProof && !proof) {
      setNotice({
        type: "error",
        title: "Proof Reference Required",
        message: `${formatAdjustmentCategoryLabel(
          adjCategory
        )} adjustments require a proof reference (e.g. Bukti Potong or Credit Note ID).`,
      });
      return;
    }

    setBusyKey("propose-adjustment");
    setNotice(null);
    try {
      const inv = invoiceById.get(adjInvoiceId);
      const payload: Record<string, unknown> = {
        invoiceId: adjInvoiceId,
        category: adjCategory,
        amount: cleanedAmount,
        ...(proof ? { proofArtifactId: proof } : {}),
        ...(note ? { note } : {}),
      };
      const reason =
        note ||
        `Propose ${formatAdjustmentCategoryLabel(adjCategory)} adjustment (${formatIdr(
          cleanedAmount
        )}) for ${inv?.externalId ?? adjInvoiceId}${
          proof ? ` · proof ${proof}` : ""
        }`;

      const res = await apiFetch<{ proposal: ProposalRecord }>(
        "/internal/v1/proposals",
        {
          method: "POST",
          body: JSON.stringify({
            type: "AR_ADJUSTMENT",
            targetEntityId: adjInvoiceId,
            payload,
            reason,
          }),
          demoUser,
          demoEnv,
        }
      );

      const actorName =
        authUser?.userName ||
        authUser?.email ||
        res.proposal.proposerName ||
        demoUser;
      setNotice({
        type: "success",
        title: `AR Adjustment Proposal ${res.proposal.id} Submitted`,
        message: `Submitted by ${actorName}. Switch role to Finance Reviewer to approve.`,
      });
      setShowAdjustmentForm(false);
      setAdjAmount("");
      setAdjProofArtifactId("");
      setAdjNote("");
      await loadState();
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Action Blocked by RBAC (HTTP 403)"
            : "Adjustment Proposal Failed",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDecision = async (
    proposalId: string,
    decision: "APPROVE" | "REJECT"
  ) => {
    const key = `${decision}-${proposalId}`;
    setBusyKey(key);
    setNotice(null);
    const actorDisplay = authUser?.userName || authUser?.email || demoUser;
    try {
      const res = await apiFetch<{ proposal: ProposalRecord }>(
        `/internal/v1/proposals/${proposalId}/decision`,
        {
          method: "POST",
          body: JSON.stringify({
            decision,
            reason:
              decision === "APPROVE"
                ? `Approved by ${actorDisplay} after verifying deterministic match evidence`
                : `Rejected by ${actorDisplay} — requires further review`,
          }),
          demoUser,
          demoEnv,
        }
      );

      const deciderName =
        authUser?.userName ||
        authUser?.email ||
        res.proposal.decidedByName ||
        demoUser;
      setNotice({
        type: "success",
        title: `Proposal ${res.proposal.id} ${decision === "APPROVE" ? "Approved" : "Rejected"}`,
        message: `Ledger updated atomically by ${deciderName}. Status: ${res.proposal.status}.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Maker-Checker / RBAC Violation (HTTP 403)"
            : `Failed to ${decision.toLowerCase()} proposal`,
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const stats = useMemo(() => {
    const payments = state?.payments ?? [];
    const invoices = state?.invoices ?? [];
    const candidates = state?.candidates ?? [];
    const proposals = state?.proposals ?? [];

    const unappliedCash = sumBigIntStrings(payments.map((p) => p.unappliedAmount));
    const openInvoicesTotal = sumBigIntStrings(invoices.map((i) => i.outstanding));
    const openInvoicesList = invoices.filter((i) => i.outstanding !== "0");
    const uniqueCustomers = Array.from(
      new Set(openInvoicesList.map((i) => i.customerKey))
    ).slice(0, 2);
    const awaitingReview = proposals.filter((p) =>
      isPendingProposalStatus(p.status)
    ).length;

    return {
      unappliedCash,
      receiptsCount: payments.length,
      openInvoicesTotal,
      openInvoicesCount: openInvoicesList.length,
      customerSummary: uniqueCustomers.join(", ") || "All settled",
      candidatesCount: candidates.length,
      awaitingReview,
      proposalsCount: proposals.length,
      invoicesCount: invoices.length,
    };
  }, [state]);

  const paymentById = useMemo(() => {
    const map = new Map<string, ArStateResponse["payments"][number]>();
    for (const p of state?.payments ?? []) {
      map.set(p.id, p);
      map.set(p.externalId, p);
    }
    return map;
  }, [state]);

  const invoiceById = useMemo(() => {
    const map = new Map<string, ArStateResponse["invoices"][number]>();
    for (const inv of state?.invoices ?? []) {
      map.set(inv.id, inv);
      map.set(inv.externalId, inv);
    }
    return map;
  }, [state]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredCandidates = useMemo(() => {
    const list = state?.candidates ?? [];
    if (!normalizedQuery) return list;
    return list.filter((cand) => {
      const pmt = paymentById.get(cand.paymentEventId);
      const haystack = [
        cand.paymentEventId,
        pmt?.externalId,
        pmt?.payerName,
        pmt?.customerKey,
        pmt?.reference,
        cand.tier,
        cand.reasonCode,
        cand.explanation,
        ...cand.allocations.map((a) => `${a.externalId} ${a.invoiceId}`),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [state, paymentById, normalizedQuery]);

  const filteredPayments = useMemo(() => {
    const list = state?.payments ?? [];
    if (!normalizedQuery) return list;
    return list.filter((p) =>
      [p.id, p.externalId, p.payerName, p.customerKey, p.reference, p.bookingDate]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [state, normalizedQuery]);

  const filteredInvoices = useMemo(() => {
    const list = state?.invoices ?? [];
    if (!normalizedQuery) return list;
    return list.filter((inv) =>
      [inv.id, inv.externalId, inv.customerKey, inv.issueDate, inv.dueDate, inv.status]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [state, normalizedQuery]);

  const filteredProposals = useMemo(() => {
    const list = state?.proposals ?? [];
    if (!normalizedQuery) return list;
    return list.filter((prop) =>
      [prop.id, prop.type, prop.proposerName, prop.rationale, prop.decidedByName, prop.status]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [state, normalizedQuery]);

  const tabs: Array<{ id: ArTab; label: string; count: number }> = [
    { id: "candidates", label: "Match candidates", count: filteredCandidates.length },
    { id: "receipts", label: "Bank receipts", count: filteredPayments.length },
    { id: "invoices", label: "Sales invoices", count: filteredInvoices.length },
    { id: "proposals", label: "Proposals", count: filteredProposals.length },
  ];

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
            AR Workbench
          </h1>
          <p className="text-[14px] text-muted mt-0.5">
            Match bank receipts to sales invoices — including PPh 23 withholding and bank fees — with independent Reviewer approval.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadState()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-muted ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowQuickEntry(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
          >
            <Plus className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
            Record entry
          </button>
          <button
            type="button"
            onClick={() => void handleRunMatch()}
            disabled={busyKey === "run-match"}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50 transition-colors"
          >
            <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            {busyKey === "run-match" ? "Running match…" : "Run deterministic match"}
          </button>
        </div>
      </div>

      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* Slide-over Sheet: Quick Record Entry (Sales Invoice or Bank Receipt) */}
      <Sheet
        open={showQuickEntry}
        onClose={() => setShowQuickEntry(false)}
        title="Record AR entry"
        description="Add a single sales invoice or incoming bank receipt directly into the AR ledger."
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const cleanAmt = entryAmount.replace(/[^\d]/g, "");
            if (!entryRef.trim() || !entryCounterparty.trim() || !cleanAmt) return;
            setBusyKey("quick-entry");
            setNotice(null);
            try {
              const csvText =
                quickEntryKind === "SALES_INVOICE"
                  ? `external_id,customer_key,face_value,issue_date,due_date,currency\n${entryRef.trim()},${entryCounterparty.trim()},${cleanAmt},${entryDate},${entryDueOrNote.trim() || entryDate},IDR`
                  : `external_id,booking_date,amount,currency,reference,payer_name\n${entryRef.trim()},${entryDate},${cleanAmt},IDR,"${(entryDueOrNote.trim() || `TRANSFER ${entryCounterparty.trim()}`).replace(/"/g, '""')}",${entryCounterparty.trim()}`;
              await uploadDatasetCsv(
                {
                  dataset: quickEntryKind,
                  csvText,
                  sourceNamespace:
                    quickEntryKind === "SALES_INVOICE" ? "ar-manual-ui" : "bank-manual-ui",
                  batchMode: "STRICT",
                },
                { demoUser, demoEnv }
              );
              setShowQuickEntry(false);
              setEntryRef("");
              setEntryCounterparty("");
              setEntryAmount("");
              setEntryDueOrNote("");
              setNotice({
                type: "success",
                title:
                  quickEntryKind === "SALES_INVOICE"
                    ? "Sales invoice recorded"
                    : "Bank receipt recorded",
                message: `${entryRef.trim()} (${formatIdr(cleanAmt)}) committed to ${demoEnv}. Run deterministic match to pair it.`,
              });
              await loadState();
            } catch (err) {
              setNotice({
                type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
                title: "Could not record entry",
                message: err instanceof Error ? err.message : "Unknown error",
              });
            } finally {
              setBusyKey(null);
            }
          }}
          className="flex flex-col h-full"
        >
          <div className="p-6 space-y-5 flex-1">
            <div className="grid grid-cols-2 bg-sunken p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => setQuickEntryKind("SALES_INVOICE")}
                className={`h-8 rounded-md text-[13px] font-medium transition-colors ${
                  quickEntryKind === "SALES_INVOICE"
                    ? "bg-white text-ink shadow-sm"
                    : "text-muted hover:text-ink"
                }`}
              >
                Sales invoice
              </button>
              <button
                type="button"
                onClick={() => setQuickEntryKind("DIRECT_BANK_CREDIT")}
                className={`h-8 rounded-md text-[13px] font-medium transition-colors ${
                  quickEntryKind === "DIRECT_BANK_CREDIT"
                    ? "bg-white text-ink shadow-sm"
                    : "text-muted hover:text-ink"
                }`}
              >
                Bank receipt
              </button>
            </div>

            <div className="space-y-3.5">
              <div>
                <label htmlFor="ar-entry-ref" className="block text-[13px] font-medium text-ink mb-1">
                  {quickEntryKind === "SALES_INVOICE" ? "Invoice number" : "Bank reference ID"}
                </label>
                <input
                  id="ar-entry-ref"
                  type="text"
                  required
                  value={entryRef}
                  onChange={(e) => setEntryRef(e.target.value)}
                  placeholder={quickEntryKind === "SALES_INVOICE" ? "e.g. INV-2026-099" : "e.g. BCA-20261230-01"}
                  className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                />
              </div>
              <div>
                <label htmlFor="ar-entry-cp" className="block text-[13px] font-medium text-ink mb-1">
                  {quickEntryKind === "SALES_INVOICE" ? "Customer key" : "Payer name"}
                </label>
                <input
                  id="ar-entry-cp"
                  type="text"
                  required
                  value={entryCounterparty}
                  onChange={(e) => setEntryCounterparty(e.target.value)}
                  placeholder="e.g. PT-CONTOH-A"
                  className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ar-entry-amt" className="block text-[13px] font-medium text-ink mb-1">
                    Amount (whole IDR)
                  </label>
                  <input
                    id="ar-entry-amt"
                    type="text"
                    inputMode="numeric"
                    required
                    value={entryAmount}
                    onChange={(e) => setEntryAmount(e.target.value)}
                    placeholder="e.g. 15000000"
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                  />
                </div>
                <div>
                  <label htmlFor="ar-entry-date" className="block text-[13px] font-medium text-ink mb-1">
                    {quickEntryKind === "SALES_INVOICE" ? "Issue date" : "Booking date"}
                  </label>
                  <input
                    id="ar-entry-date"
                    type="date"
                    required
                    value={entryDate}
                    onChange={(e) => setEntryDate(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="ar-entry-extra" className="block text-[13px] font-medium text-ink mb-1">
                  {quickEntryKind === "SALES_INVOICE" ? "Due date (optional)" : "Bank narration / invoice hint"}
                </label>
                <input
                  id="ar-entry-extra"
                  type={quickEntryKind === "SALES_INVOICE" ? "date" : "text"}
                  value={entryDueOrNote}
                  onChange={(e) => setEntryDueOrNote(e.target.value)}
                  placeholder={quickEntryKind === "SALES_INVOICE" ? "" : "e.g. TRF PEMBAYARAN INV-2026-099"}
                  className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                />
              </div>
            </div>
          </div>

          <div className="px-6 py-4 border-t border-line bg-subtle/50 flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowQuickEntry(false)}
              className="h-9 px-3.5 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyKey === "quick-entry"}
              className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              {busyKey === "quick-entry" ? "Saving…" : "Commit entry"}
            </button>
          </div>
        </form>
      </Sheet>

      {/* Slide-over Sheet: New AR Adjustment Proposal */}
      <Sheet
        open={showAdjustmentForm}
        onClose={() => setShowAdjustmentForm(false)}
        title="New AR adjustment proposal"
        description="Non-cash deduction (PPh 23, bank fee, credit note) applied to a sales invoice upon Reviewer approval."
      >
        <form onSubmit={handleProposeAdjustment} className="flex flex-col h-full">
          <div className="p-6 space-y-4 flex-1">
            <div>
              <label htmlFor="adj-invoice" className="block text-[13px] font-medium text-ink mb-1">
                Sales invoice
              </label>
              <select
                id="adj-invoice"
                value={adjInvoiceId}
                onChange={(e) => setAdjInvoiceId(e.target.value)}
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                required
              >
                <option value="">Select open invoice…</option>
                {(state?.invoices ?? [])
                  .filter((i) => i.outstanding !== "0")
                  .map((inv) => (
                    <option key={inv.id} value={inv.id}>
                      {inv.externalId} ({formatIdr(inv.outstanding)} open)
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label htmlFor="adj-category" className="block text-[13px] font-medium text-ink mb-1">
                Category
              </label>
              <select
                id="adj-category"
                value={adjCategory}
                onChange={(e) =>
                  setAdjCategory(e.target.value as AdjustmentCategory)
                }
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                required
              >
                {ADJUSTMENT_CATEGORIES.map((cat) => (
                  <option key={cat.value} value={cat.value}>
                    {cat.label} ({cat.proofRequired ? "Proof required" : "Optional proof"})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="adj-amount" className="block text-[13px] font-medium text-ink mb-1">
                Amount (IDR)
              </label>
              <input
                id="adj-amount"
                type="text"
                inputMode="numeric"
                value={adjAmount}
                onChange={(e) => setAdjAmount(e.target.value)}
                placeholder="e.g. 200000"
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                required
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="adj-proof" className="text-[13px] font-medium text-ink">
                  Proof reference
                </label>
                <span
                  className={`text-[11.5px] font-medium ${
                    isProofRequiredForCategory(adjCategory)
                      ? "text-bad"
                      : "text-muted"
                  }`}
                >
                  {isProofRequiredForCategory(adjCategory) ? "Required" : "Optional"}
                </span>
              </div>
              <input
                id="adj-proof"
                type="text"
                value={adjProofArtifactId}
                onChange={(e) => setAdjProofArtifactId(e.target.value)}
                placeholder={
                  adjCategory === "PPH23"
                    ? "e.g. BUKTI-PPH23-001"
                    : adjCategory === "CREDIT_NOTE"
                    ? "e.g. CN-2026-001"
                    : "e.g. REF-PROOF-001"
                }
                required={isProofRequiredForCategory(adjCategory)}
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>

            <div>
              <label htmlFor="adj-note" className="block text-[13px] font-medium text-ink mb-1">
                Audit note (optional)
              </label>
              <textarea
                id="adj-note"
                rows={3}
                value={adjNote}
                onChange={(e) => setAdjNote(e.target.value)}
                placeholder="Context for Reviewer and audit trail…"
                className="w-full rounded-lg border border-line-strong bg-white px-3 py-2 text-[13px] text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>
          </div>

          <div className="px-6 py-4 border-t border-line bg-subtle/50 flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowAdjustmentForm(false)}
              className="h-9 px-3.5 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                busyKey === "propose-adjustment" ||
                !adjInvoiceId ||
                !adjAmount.replace(/[^\d]/g, "") ||
                (isProofRequiredForCategory(adjCategory) &&
                  !adjProofArtifactId.trim())
              }
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50 transition-colors"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              {busyKey === "propose-adjustment" ? "Submitting…" : "Submit adjustment"}
            </button>
          </div>
        </form>
      </Sheet>

      {loading && !state ? (
        <div className="space-y-6">
          <KpiStripSkeleton cols={4} />
          <TableCardSkeleton rows={4} cols={5} />
        </div>
      ) : (
        <>
          {/* KPI Stats Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 py-1">
        <div className="pr-4 lg:border-r border-line">
          <div className="text-[13px] font-medium text-muted">Unapplied cash</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink">
            {formatIdr(stats.unappliedCash)}
          </div>
          <div className="mt-0.5 text-[13px] text-muted">
            {stats.receiptsCount} bank receipt{stats.receiptsCount === 1 ? "" : "s"}
          </div>
        </div>

        <div className="pr-4 lg:border-r border-line">
          <div className="text-[13px] font-medium text-muted">Open invoices</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink">
            {formatIdr(stats.openInvoicesTotal)}
          </div>
          <div className="mt-0.5 text-[13px] text-muted truncate">
            {stats.openInvoicesCount} invoice{stats.openInvoicesCount === 1 ? "" : "s"} ·{" "}
            {stats.customerSummary}
          </div>
        </div>

        <div className="pr-4 lg:border-r border-line">
          <div className="text-[13px] font-medium text-muted">Match candidates</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink">
            {stats.candidatesCount}
          </div>
          <div className="mt-0.5 text-[13px] text-muted truncate">
            {stats.candidatesCount === 0
              ? "Run match after ingesting receipts"
              : `${(state?.candidates ?? []).filter((c) => /1/.test(String(c.tier ?? c.evidenceTier ?? ""))).length} exact · ${(state?.candidates ?? []).filter((c) => !/1/.test(String(c.tier ?? c.evidenceTier ?? ""))).length} heuristic/deduction`}
          </div>
        </div>

        <div>
          <div className="text-[13px] font-medium text-muted">Awaiting review</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink">
            {stats.awaitingReview}
          </div>
          <div className="mt-0.5 text-[13px] text-muted">
            {stats.awaitingReview === 0
              ? "No proposals submitted"
              : `${stats.awaitingReview} pending reviewer sign-off`}
          </div>
        </div>
      </div>

      {/* Dynamic Live Reconciliation Flow Bar */}
      <ReconcileFlowBar
        steps={[
          {
            id: "ar-source",
            stepNumber: 1,
            label: "Source ledger",
            metric: `${stats.openInvoicesCount} inv`,
            detail: `${stats.receiptsCount} bank receipt${stats.receiptsCount === 1 ? "" : "s"} ingested`,
            state: stats.receiptsCount > 0 && stats.openInvoicesCount > 0 ? "done" : "active",
            onClick: () => setActiveTab("invoices"),
          },
          {
            id: "ar-match",
            stepNumber: 2,
            label: "Deterministic match",
            metric: `${stats.candidatesCount}`,
            detail: stats.candidatesCount > 0 ? "Candidates ready to propose" : "Run engine to generate matches",
            state: stats.candidatesCount > 0 ? "active" : "idle",
            onClick: () => setActiveTab("candidates"),
          },
          {
            id: "ar-review",
            stepNumber: 3,
            label: "Pending review",
            metric: `${stats.awaitingReview}`,
            detail: stats.awaitingReview > 0 ? "Awaiting Checker sign-off" : "No proposals waiting",
            state: stats.awaitingReview > 0 ? "active" : "idle",
            onClick: () => setActiveTab("proposals"),
          },
          {
            id: "ar-approved",
            stepNumber: 4,
            label: "Tied out",
            metric: `${(state?.proposals ?? []).filter((p) => p.status === "APPROVED").length}`,
            detail: "Approved ledger allocations",
            state: (state?.proposals ?? []).some((p) => p.status === "APPROVED") ? "done" : "idle",
            onClick: () => setActiveTab("proposals"),
          },
        ]}
      />

      {/* Underline Page Tabs + Compact Search Filter */}
      <div className="border-b border-line flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-6 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`pb-3 text-[14px] inline-flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap ${
                  isActive
                    ? "border-accent text-ink font-medium"
                    : "border-transparent text-muted hover:text-ink font-medium"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`text-[12px] font-mono px-2 py-0.5 rounded-full ${
                    isActive
                      ? "bg-accent-soft text-accent"
                      : "bg-sunken text-body"
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative pb-2 w-full sm:w-64">
          <Search className="h-3.5 w-3.5 text-muted absolute left-2.5 top-[10px] pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Filter AR invoices, receipts, and candidates"
            placeholder="Filter invoices, receipts…"
            className="w-full h-8 pl-8 pr-7 rounded-lg border border-line-strong bg-white text-[13px] text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear AR search"
              className="absolute right-2 top-[9px] text-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: Match Candidates */}
      {activeTab === "candidates" && (
        <section className="rounded-2xl border border-line bg-white divide-y divide-line">
          {loading && !state ? (
            <div className="p-8 text-center text-[13px] text-muted">
              Loading deterministic match candidates…
            </div>
          ) : !filteredCandidates.length ? (
            <div className="p-8 text-center space-y-2">
              <div className="text-sm font-medium text-ink">
                {normalizedQuery
                  ? `No match candidates matching "${searchQuery}"`
                  : "No active match candidates"}
              </div>
              <p className="text-[13px] text-muted">
                {normalizedQuery ? (
                  "Try clearing the search filter to view all candidates."
                ) : (
                  <>
                    Click{" "}
                    <span className="font-medium text-ink">
                      Run deterministic match
                    </span>{" "}
                    above to evaluate unapplied bank receipts against open sales invoices.
                  </>
                )}
              </p>
            </div>
          ) : (
            filteredCandidates.map((cand) => {
              const pmt = paymentById.get(cand.paymentEventId);
              const deductionCategory = resolveCandidateDeductionCategory(cand);
              const isPph23 = deductionCategory === "PPH23";
              const isBankFee = deductionCategory === "BANK_FEE";
              const isMultiSplit = cand.allocations.length > 1;
              const proposeKey = `propose-${cand.paymentEventId}`;
              const proofValue =
                candidateProofByPaymentId[cand.paymentEventId] ?? "";
              const requiresProof = deductionCategory
                ? isProofRequiredForCategory(deductionCategory)
                : false;
              const missingRequiredProof = requiresProof && !proofValue.trim();
              const pendingProposal = findPendingArProposalForPayment(
                state?.proposals ?? [],
                cand.paymentEventId
              );

              return (
                <div
                  key={`${cand.paymentEventId}-${cand.outcome}`}
                  className="p-5 flex flex-col lg:flex-row lg:items-start gap-5"
                >
                  {/* Left: Bank Receipt Summary */}
                  <div className="lg:w-52 shrink-0 space-y-1">
                    <div className="text-[11px] font-medium text-muted">
                      Bank receipt
                    </div>
                    <div className="font-mono text-[13px] font-medium text-ink">
                      {pmt?.externalId ?? cand.paymentEventId}
                    </div>
                    <div className="font-mono text-lg font-medium text-ink pt-0.5">
                      {formatIdr(pmt?.unappliedAmount ?? pmt?.amount ?? "0")}
                    </div>
                    <div className="text-[13px] text-muted">
                      {pmt
                        ? `${pmt.payerName} · ${pmt.bookingDate}`
                        : "Unapplied bank credit"}
                    </div>
                  </div>

                  {/* Arrow */}
                  <div className="hidden lg:flex items-center pt-7 text-faint shrink-0">
                    <ArrowRight className="h-4 w-4" />
                  </div>

                  {/* Middle: Badges + Allocation Lines + Explanation */}
                  <div className="flex-1 min-w-0 space-y-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {deductionCategory ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[12px] font-medium bg-warn-soft text-warn">
                          Suggested deduction
                        </span>
                      ) : cand.tier === "HIGH" || cand.outcome === "CANDIDATE" ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[12px] font-medium bg-good-soft text-good">
                          High confidence
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[12px] font-medium bg-bad-soft text-bad">
                          Exception
                        </span>
                      )}

                      {isMultiSplit && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[12px] font-medium bg-accent-soft text-accent">
                          Tier 1: multi-invoice split
                        </span>
                      )}
                      {isPph23 && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[12px] font-medium bg-accent-soft text-accent">
                          Tier 4: PPh 23 (2%)
                        </span>
                      )}
                      {isBankFee && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[12px] font-medium bg-accent-soft text-accent">
                          Tier 4: Bank Fee
                        </span>
                      )}
                      {!isMultiSplit && !isPph23 && !isBankFee && cand.tier && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[12px] font-medium bg-sunken text-body">
                          {cand.tier}
                        </span>
                      )}
                    </div>

                    {/* Allocation Lines Table Box */}
                    {cand.allocations.length > 0 && (
                      <div className="rounded-lg border border-line divide-y divide-line bg-white">
                        {cand.allocations.map((line) => {
                          const inv =
                            invoiceById.get(line.invoiceId) ??
                            invoiceById.get(line.externalId);
                          const invOutstanding = inv ? BigInt(inv.outstanding || "0") : null;
                          const allocAmt = BigInt(line.amount || "0");
                          const isFullSettlement =
                            invOutstanding !== null &&
                            !deductionCategory &&
                            allocAmt >= invOutstanding;
                          const remaining =
                            invOutstanding !== null && invOutstanding > allocAmt
                              ? (invOutstanding - allocAmt).toString()
                              : null;

                          return (
                            <div
                              key={line.invoiceId}
                              className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-[13px]"
                            >
                              <div className="flex items-center gap-4 min-w-0">
                                <span className="font-mono font-medium text-ink w-24 shrink-0">
                                  {inv?.externalId ?? line.externalId}
                                </span>
                                <span
                                  className={
                                    isFullSettlement
                                      ? "text-good font-medium"
                                      : deductionCategory
                                      ? "text-muted"
                                      : remaining
                                      ? "text-warn font-medium"
                                      : "text-muted"
                                  }
                                >
                                  {deductionCategory
                                    ? "Cash applied"
                                    : isFullSettlement
                                    ? "Settles invoice in full"
                                    : remaining && inv
                                    ? `${formatIdr(remaining)} of ${formatIdr(inv.outstanding)} stays open`
                                    : `Version v${line.expectedVersion}`}
                                </span>
                              </div>
                              <span className="font-mono font-medium text-ink">
                                {formatIdr(line.amount)}
                              </span>
                            </div>
                          );
                        })}

                        {deductionCategory && (
                          <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-[13px]">
                            <div className="flex items-center gap-4 min-w-0">
                              <span className="font-mono font-medium text-ink w-24 shrink-0">
                                {formatAdjustmentCategoryLabel(deductionCategory)}
                              </span>
                              <span className="text-warn font-medium">
                                {requiresProof
                                  ? "Non-cash withholding · proof reference required"
                                  : "Non-cash bank fee · optional proof reference"}
                              </span>
                            </div>
                            <span className="font-mono font-medium text-ink">
                              {cand.suggestedDeduction?.amount
                                ? formatIdr(cand.suggestedDeduction.amount)
                                : "Server-computed"}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Proof reference input for suggested deduction candidates */}
                    {deductionCategory &&
                      cand.outcome === "CANDIDATE" &&
                      cand.allocations.length > 0 &&
                      !pendingProposal && (
                        <div className="rounded-lg border border-line bg-subtle px-3.5 py-2.5 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor={`proof-${cand.paymentEventId}`}
                              className="text-[12px] font-medium text-ink"
                            >
                              {isPph23
                                ? "Bukti Potong PPh 23 reference"
                                : `${formatAdjustmentCategoryLabel(
                                    deductionCategory
                                  )} proof reference`}
                            </label>
                            <span
                              className={`text-[11px] font-medium ${
                                requiresProof
                                  ? "text-bad"
                                  : "text-muted"
                              }`}
                            >
                              {requiresProof ? "Required" : "Optional"}
                            </span>
                          </div>
                          <input
                            id={`proof-${cand.paymentEventId}`}
                            type="text"
                            value={proofValue}
                            onChange={(e) =>
                              setCandidateProofByPaymentId((prev) => ({
                                ...prev,
                                [cand.paymentEventId]: e.target.value,
                              }))
                            }
                            placeholder={
                              isPph23
                                ? "e.g. BUKTI-PPH23-001"
                                : "e.g. REF-PROOF-001"
                            }
                            className="w-full h-8 px-2.5 rounded-md border border-line-strong bg-white text-[13px] font-mono text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                          />
                          {missingRequiredProof && (
                            <p className="text-[12px] text-warn">
                              Enter proof reference before proposing atomic{" "}
                              {formatAdjustmentCategoryLabel(deductionCategory)}{" "}
                              allocation.
                            </p>
                          )}
                        </div>
                      )}

                    <p className="text-[13px] text-muted leading-relaxed">
                      {cand.explanation}
                    </p>
                  </div>

                  {/* Right: Propose Action */}
                  <div className="lg:pt-6 shrink-0">
                    {cand.outcome === "CANDIDATE" && cand.allocations.length > 0 && (() => {
                      if (pendingProposal) {
                        return (
                          <span className="inline-flex items-center px-3 py-1.5 rounded-lg bg-warn-soft text-warn text-[13px] font-medium">
                            Pending review
                          </span>
                        );
                      }
                      return (
                        <button
                          type="button"
                          onClick={() => void handleProposeCandidate(cand)}
                          disabled={
                            busyKey === proposeKey || missingRequiredProof
                          }
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50 transition-colors"
                        >
                          <Send className="h-3.5 w-3.5" />
                          {busyKey === proposeKey ? "Submitting…" : "Propose"}
                        </button>
                      );
                    })()}
                  </div>
                </div>
              );
            })
          )}
        </section>
      )}

      {/* TAB 2: Bank Receipts */}
      {activeTab === "receipts" && (
        <section className="rounded-2xl border border-line bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line text-[12px] font-medium text-muted">
                  <th className="py-3 px-4">Receipt ID</th>
                  <th className="py-3 px-4">Payer</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Reference</th>
                  <th className="py-3 px-4">Booking Date</th>
                  <th className="py-3 px-4 text-right">Unapplied</th>
                  <th className="py-3 px-4 text-right">Ver</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[13px]">
                {!filteredPayments.length ? (
                  <tr>
                    <td colSpan={7} className="py-8 px-4 text-center text-muted">
                      {normalizedQuery
                        ? `No bank receipts matching "${searchQuery}".`
                        : "No bank receipts found."}
                    </td>
                  </tr>
                ) : (
                  filteredPayments.map((pmt) => (
                    <tr key={pmt.id} className="hover:bg-subtle">
                      <td className="py-3 px-4 font-mono font-medium text-ink">
                        {pmt.externalId}
                      </td>
                      <td className="py-3 px-4 text-ink font-medium">
                        {pmt.payerName}
                      </td>
                      <td className="py-3 px-4">
                        {pmt.customerKey ? (
                          <span className="font-mono text-[12px] px-2 py-0.5 rounded-full bg-sunken text-body">
                            {pmt.customerKey}
                          </span>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-muted max-w-xs truncate">
                        {pmt.reference}
                      </td>
                      <td className="py-3 px-4 font-mono text-muted">
                        {pmt.bookingDate}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono font-medium ${
                          pmt.unappliedAmount === "0"
                            ? "text-good"
                            : "text-ink"
                        }`}
                      >
                        {formatIdr(pmt.unappliedAmount)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-muted">
                        v{pmt.version}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 3: Sales Invoices */}
      {activeTab === "invoices" && (
        <div className="space-y-4">
          {/* AR Adjustment Composer Panel */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] text-muted">
              Submit non-cash AR adjustments (PPh 23, Bank Fee, Credit Note) for Reviewer approval.
            </span>
            <button
              type="button"
              onClick={() => {
                setShowAdjustmentForm((v) => {
                  const next = !v;
                  if (next && !adjInvoiceId) {
                    const firstOpen = (state?.invoices ?? []).find(
                      (i) => i.outstanding !== "0"
                    );
                    if (firstOpen) setAdjInvoiceId(firstOpen.id);
                  }
                  return next;
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
            >
              <Send className="h-3.5 w-3.5 text-accent" />
              {showAdjustmentForm ? "Close adjustment form" : "Propose AR adjustment"}
            </button>
          </div>

          <section className="rounded-2xl border border-line bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium text-muted">
                    <th className="py-3 px-4">Invoice</th>
                    <th className="py-3 px-4">Customer</th>
                    <th className="py-3 px-4">Issue / Due</th>
                    <th className="py-3 px-4 text-right">Face Value</th>
                    <th className="py-3 px-4 text-right">Outstanding</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Ver</th>
                    <th className="py-3 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[13px]">
                  {!filteredInvoices.length ? (
                    <tr>
                      <td colSpan={8} className="py-8 px-4 text-center text-muted">
                        {normalizedQuery
                          ? `No sales invoices matching "${searchQuery}".`
                          : "No sales invoices found."}
                      </td>
                    </tr>
                  ) : (
                    filteredInvoices.map((inv) => {
                      const derivedStatus =
                        inv.status ??
                        (inv.outstanding === "0"
                          ? "SETTLED"
                          : inv.outstanding === inv.faceValue
                          ? "OPEN"
                          : "PARTIAL");
                      return (
                        <tr key={inv.id} className="hover:bg-subtle">
                          <td className="py-3 px-4 font-mono font-medium text-ink">
                            {inv.externalId}
                          </td>
                          <td className="py-3 px-4 font-mono text-muted">
                            {inv.customerKey}
                          </td>
                          <td className="py-3 px-4 font-mono text-muted">
                            {inv.issueDate} → {inv.dueDate}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-muted">
                            {formatIdr(inv.faceValue)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-medium text-ink">
                            {formatIdr(inv.outstanding)}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium ${
                                derivedStatus === "SETTLED"
                                  ? "bg-good-soft text-good"
                                  : derivedStatus === "PARTIAL"
                                  ? "bg-warn-soft text-warn"
                                  : "bg-sunken text-body"
                              }`}
                            >
                              {derivedStatus}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-muted">
                            v{inv.version}
                          </td>
                          <td className="py-3 px-4 text-right">
                            {inv.outstanding !== "0" ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setAdjInvoiceId(inv.id);
                                  setShowAdjustmentForm(true);
                                }}
                                className="px-2.5 py-1 rounded-md border border-line-strong bg-white text-[12px] font-medium text-accent hover:bg-accent-soft transition-colors"
                              >
                                Adjust
                              </button>
                            ) : (
                              <span className="text-faint">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: Proposals */}
      {activeTab === "proposals" && (
        <section className="rounded-2xl border border-line bg-white overflow-hidden">
          <div className="px-4 py-3 border-b border-line bg-subtle flex items-center justify-between">
            <span className="text-[13px] font-medium text-muted">
              Analyst submits proposals; Reviewer approves or rejects. Self-approval is blocked (HTTP 403).
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line text-[12px] font-medium text-muted">
                  <th className="py-3 px-4">Proposal ID</th>
                  <th className="py-3 px-4">Receipt / Counterparty</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4">Proposer</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[13px]">
                {!filteredProposals.length ? (
                  <tr>
                    <td colSpan={7} className="py-8 px-4 text-center text-muted">
                      {normalizedQuery
                        ? `No AR proposals matching "${searchQuery}".`
                        : "No AR proposals yet. Propose a deterministic candidate from the Match candidates tab."}
                    </td>
                  </tr>
                ) : (
                  filteredProposals.map((prop) => {
                    const isPending = isPendingProposalStatus(prop.status);
                    const summary = formatArProposalSummary(
                      prop,
                      paymentById,
                      state?.invoices ?? [],
                      state?.allocations ?? [],
                      state?.adjustments ?? []
                    );
                    const rowTone = isPending
                      ? "proposed"
                      : prop.status === "APPROVED"
                      ? "approved"
                      : prop.status === "REJECTED"
                      ? "variance"
                      : "neutral";
                    return (
                      <tr
                        key={prop.id}
                        className={`${governanceRowClass(rowTone)} ${
                          isPending ? "surface-proposed" : "hover:bg-subtle"
                        }`}
                      >
                        <td className="py-3 px-4 font-mono font-medium text-ink">
                          {prop.id}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-mono font-medium text-ink">
                            {summary.summaryLabel}
                          </div>
                          <div className="text-[12px] text-muted mt-0.5">
                            {summary.counterparty}
                            {summary.invoiceRefs.length > 0
                              ? ` · ${summary.invoiceRefs.join(", ")}`
                              : ""}
                          </div>
                          {prop.rationale && (
                            <div className="text-[12px] text-body mt-1 max-w-sm">
                              {prop.rationale}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-medium text-ink whitespace-nowrap">
                          {summary.formattedAmount}
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-mono text-[12px] px-2 py-0.5 rounded-full bg-sunken text-body">
                            {formatEnumLabel(prop.type)}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono text-ink">
                          {prop.proposerName}
                          {prop.createdAt && (
                            <div className="text-[12px] text-muted font-sans mt-0.5">
                              {formatJakartaTime(prop.createdAt)}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <GovernanceBadge tone={rowTone} showDot={isPending}>
                            {isPending
                              ? "Pending review"
                              : formatEnumLabel(prop.status)}
                          </GovernanceBadge>
                          {prop.decidedByName && (
                            <div className="text-[12px] text-muted mt-0.5">
                              by <span className="font-mono">{prop.decidedByName}</span>
                              {prop.decidedAt ? ` · ${formatJakartaTime(prop.decidedAt)}` : ""}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {isPending ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleDecision(prop.id, "APPROVE")}
                                disabled={busyKey === `APPROVE-${prop.id}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                {summary.approveButtonLabel}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDecision(prop.id, "REJECT")}
                                disabled={busyKey === `REJECT-${prop.id}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line-strong bg-white text-bad hover:bg-bad-soft text-[13px] font-medium disabled:opacity-50"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                Reject
                              </button>
                            </div>
                          ) : (
                            <span className="text-muted">
                              Finalized{prop.decidedByName ? ` by ${prop.decidedByName}` : ""}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
        </>
      )}
    </div>
  );
}

function ProposalStatusBadge({ status }: { status: string }) {
  const cls =
    status === "APPROVED"
      ? "bg-good-soft text-good"
      : status === "REJECTED" || status === "STALE"
      ? "bg-bad-soft text-bad"
      : "bg-warn-soft text-warn";
  return (
    <span className={`inline-flex text-[12px] font-medium px-2 py-0.5 rounded-full ${cls}`}>
      {status}
    </span>
  );
}
