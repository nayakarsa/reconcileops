"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Play,
  Plus,
  Quote,
  RefreshCw,
  Search,
  X,
  XCircle,
} from "lucide-react";
import {
  ApiError,
  apiFetch,
  formatEnumLabel,
  formatIdr,
  formatJakartaTime,
  type ContractVersion,
  type CrStateResponse,
  type ProposalRecord,
} from "@/lib/api";
import { isPendingProposalStatus } from "@/lib/ap-view";
import {
  findContractProposalForVersion,
  formatContractProposalSummary,
} from "@/lib/proposal-helpers";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { GovernanceBadge, Sheet, governanceRowClass } from "@/components/ui/primitives";
import { ReconcileFlowBar } from "@/components/ui/ReconcileFlowBar";
import { KpiStripSkeleton, TableCardSkeleton } from "@/components/Skeleton";

type CrTab = "findings" | "versions" | "proposals";

export default function ContractsCrPage() {
  const { demoUser, demoEnv, authUser, contextVersion } = useDemoContext();
  const [state, setState] = useState<CrStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<BannerNotice | null>(null);
  const [activeTab, setActiveTab] = useState<CrTab>("findings");
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("q") ?? "";
    if (q) setSearchQuery(q);
  }, []);

  // New Draft Contract Form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [contractRef, setContractRef] = useState("MSA-CONTOH-A-2026");
  const [counterpartyKey, setCounterpartyKey] = useState("CUST-CONTOH-A");
  const [effectiveFrom, setEffectiveFrom] = useState("2026-01-01");
  const [effectiveTo, setEffectiveTo] = useState("2026-12-31");
  const [itemKey, setItemKey] = useState("SAAS-ENTERPRISE-MONTHLY");
  const [priceIdr, setPriceIdr] = useState("50000000");
  const [pageNum, setPageNum] = useState("2");
  const [quoteText, setQuoteText] = useState(
    "Biaya langganan bulanan ditetapkan sebesar Rp50.000.000 (belum termasuk PPN)."
  );

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<CrStateResponse>("/internal/v1/cr/state", {
        demoUser,
        demoEnv,
      });
      setState(res);
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to load Contracts",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setLoading(false);
    }
  }, [demoUser, demoEnv]);

  useEffect(() => {
    void loadState();
  }, [loadState, contextVersion]);

  const handleRunCheck = async () => {
    setBusyKey("run-check");
    setNotice(null);
    try {
      const res = await apiFetch<{ findings?: unknown[]; mismatchCount?: number }>(
        "/internal/v1/cr/run-check",
        {
          method: "POST",
          demoUser,
          demoEnv,
        }
      );
      setNotice({
        type: "success",
        title: "Contract Reconciliation Check Completed",
        message: `Evaluated billed invoice lines against APPROVED contract versions${
          Array.isArray(res.findings) ? ` (${res.findings.length} finding(s))` : ""
        }. Findings never auto-mutate AR balances.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission Denied (HTTP 403)"
            : "Contract Check Failed",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey("create-draft");
    setNotice(null);
    try {
      await apiFetch("/internal/v1/cr/contracts", {
        method: "POST",
        body: JSON.stringify({
          contractRef,
          counterpartyKey,
          effectiveFrom,
          effectiveTo,
          terms: [
            {
              itemKey,
              kind: "FIXED_FEE",
              priceIdr,
              discountIdr: "0",
              currency: "IDR",
              taxBasis: "EXCLUSIVE",
              page: Number(pageNum) || 1,
              quote: quoteText,
            },
          ],
        }),
        demoUser,
        demoEnv,
      });
      setNotice({
        type: "success",
        title: `Draft Contract Version Created (${contractRef})`,
        message:
          "Created in REVIEW_REQUIRED status. Propose approval and let Reviewer approve (overlapping approved periods will be rejected by the overlap guard).",
      });
      setShowCreateForm(false);
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to Create Contract Draft",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleProposeApproval = async (cv: ContractVersion) => {
    const key = `propose-${cv.id}`;
    setBusyKey(key);
    setNotice(null);
    try {
      const res = await apiFetch<{ proposal: ProposalRecord }>(
        "/internal/v1/proposals",
        {
          method: "POST",
          body: JSON.stringify({
            type: "CONTRACT_VERSION_APPROVAL",
            targetEntityId: cv.id,
            payload: { contractVersionId: cv.id },
            reason: `Propose approval for contract ${cv.contractRef} v${cv.versionNumber} (${cv.effectiveFrom} to ${cv.effectiveTo})`,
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
        title: `Contract Approval Proposal ${res.proposal.id} Submitted`,
        message: `Submitted by ${actorName}. Switch to a Finance Reviewer to approve. If an approved contract already overlaps this period, approval will be blocked (HTTP 409).`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Action Blocked by RBAC (HTTP 403)"
            : "Failed to propose contract approval",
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
                ? `Approved contract version by ${actorDisplay} after verifying period & quote citations`
                : `Rejected contract version by ${actorDisplay}`,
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
        message: `Contract governance updated by ${deciderName}.`,
      });
      await loadState();
    } catch (err) {
      const isConflict = err instanceof ApiError && err.status === 409;
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: isConflict
          ? "Overlapping Approved Contract Period Blocked (HTTP 409)"
          : err instanceof ApiError && err.status === 403
          ? "Maker-Checker / RBAC Violation (HTTP 403)"
          : `Failed to ${decision.toLowerCase()} proposal`,
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const stats = useMemo(() => {
    const findings = state?.findings ?? [];
    const compliant = findings.filter((f) => f.status === "COMPLIANT");
    const mismatches = findings.filter((f) => f.status === "MISMATCH");
    const insufficient = findings.filter((f) => f.status === "INSUFFICIENT_EVIDENCE");

    let underbilling = BigInt(0);
    for (const f of mismatches) {
      if (f.deltaAmount && /^-?\d+$/.test(f.deltaAmount.trim())) {
        const val = BigInt(f.deltaAmount.trim());
        underbilling += val < BigInt(0) ? -val : val;
      }
    }

    return {
      compliantCount: compliant.length,
      compliantLabel: compliant.map((f) => f.externalInvoiceId).join(", ") || "None",
      mismatchCount: mismatches.length,
      mismatchLabel:
        mismatches.length > 0
          ? `${mismatches.map((f) => f.externalInvoiceId).join(", ")} · rate/price mismatch`
          : "None",
      insufficientCount: insufficient.length,
      insufficientLabel:
        insufficient.length > 0
          ? `${insufficient.map((f) => f.externalInvoiceId).join(", ")} · no approved version`
          : "None",
      underbilling: underbilling.toString(),
      findingsCount: findings.length,
      contractsCount: state?.contracts.length ?? 0,
      proposalsCount: state?.proposals.length ?? 0,
    };
  }, [state]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredFindings = useMemo(() => {
    const list = state?.findings ?? [];
    if (!normalizedQuery) return list;
    return list.filter((f) =>
      [
        f.invoiceId,
        f.externalInvoiceId,
        f.contractRef,
        f.status,
        f.reasonCode,
        f.evidenceQuote,
        f.explanation,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [state, normalizedQuery]);

  const filteredContracts = useMemo(() => {
    const list = state?.contracts ?? [];
    if (!normalizedQuery) return list;
    return list.filter((cv) =>
      [
        cv.id,
        cv.contractRef,
        cv.counterpartyKey,
        cv.status,
        cv.effectiveFrom,
        cv.effectiveTo,
        ...cv.terms.map((t) => `${t.itemKey} ${t.quote}`),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [state, normalizedQuery]);

  const filteredProposals = useMemo(() => {
    const list = state?.proposals ?? [];
    if (!normalizedQuery) return list;
    return list.filter((p) =>
      [p.id, p.proposerName, p.rationale, p.decidedByName, p.status]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [state, normalizedQuery]);

  const tabs: Array<{ id: CrTab; label: string; count: number }> = [
    { id: "findings", label: "Findings", count: filteredFindings.length },
    { id: "versions", label: "Contract versions", count: filteredContracts.length },
    { id: "proposals", label: "Approval proposals", count: filteredProposals.length },
  ];

  const counterpartySummary = useMemo(() => {
    const unique = Array.from(
      new Set(filteredContracts.map((c) => c.counterpartyKey).filter(Boolean))
    );
    return unique.length > 0 ? unique.join(", ") : "All counterparties";
  }, [filteredContracts]);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
            Contracts
          </h1>
          <p className="text-[14px] text-muted mt-0.5">
            Audit billed invoices against approved contract rates and effective periods — findings never mutate the AR ledger automatically.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadState()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle disabled:opacity-50 transition-colors"
            title="Refresh"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-muted ${loading ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => setShowCreateForm(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
          >
            <Plus className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
            New draft
          </button>
          <button
            type="button"
            onClick={() => void handleRunCheck()}
            disabled={busyKey === "run-check"}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50 transition-colors"
          >
            <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            {busyKey === "run-check" ? "Checking…" : "Run contract check"}
          </button>
        </div>
      </div>

      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {loading && !state ? (
        <div className="space-y-6">
          <KpiStripSkeleton cols={4} />
          <TableCardSkeleton rows={4} cols={5} />
        </div>
      ) : (
        <>
          {/* 4-Column KPI Stats Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 py-1">
        <div className="pr-4 lg:border-r border-line">
          <div className="text-[13px] font-medium text-muted">Compliant lines</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-good">
            {stats.compliantCount}
          </div>
          <div className="mt-0.5 text-[13px] text-muted font-mono truncate">
            {stats.compliantLabel}
          </div>
        </div>

        <div className="pr-4 lg:border-r border-line">
          <div className="text-[13px] font-medium text-muted">Mismatches</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-bad">
            {stats.mismatchCount}
          </div>
          <div className="mt-0.5 text-[13px] text-muted truncate">
            {stats.mismatchLabel}
          </div>
        </div>

        <div className="pr-4 lg:border-r border-line">
          <div className="text-[13px] font-medium text-muted">Insufficient evidence</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-warn">
            {stats.insufficientCount}
          </div>
          <div className="mt-0.5 text-[13px] text-muted truncate">
            {stats.insufficientLabel}
          </div>
        </div>

        <div>
          <div className="text-[13px] font-medium text-muted">Underbilling found</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink">
            {formatIdr(stats.underbilling)}
          </div>
          <div className="mt-0.5 text-[13px] text-muted">Audit finding, not AR</div>
        </div>
      </div>

      {/* Slide-Over Sheet for New Draft Contract */}
      <Sheet
        open={showCreateForm}
        onClose={() => setShowCreateForm(false)}
        title="New draft contract version"
        description="Created in Review required status. Overlapping approved effective periods are rejected automatically."
      >
        <form onSubmit={handleCreateDraft} className="flex flex-col h-full">
          <div className="p-6 space-y-6 flex-1">
            {/* Section 1: Contract Identity */}
            <div className="space-y-3">
              <h3 className="text-[12.5px] font-medium text-muted">
                Contract identity
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label
                    htmlFor="draft-contract-ref"
                    className="block text-[13px] font-medium text-ink mb-1"
                  >
                    Contract reference
                  </label>
                  <input
                    id="draft-contract-ref"
                    type="text"
                    value={contractRef}
                    onChange={(e) => setContractRef(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="draft-counterparty-key"
                    className="block text-[13px] font-medium text-ink mb-1"
                  >
                    Counterparty key
                  </label>
                  <input
                    id="draft-counterparty-key"
                    type="text"
                    value={counterpartyKey}
                    onChange={(e) => setCounterpartyKey(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                    required
                  />
                </div>
              </div>
            </div>

            {/* Section 2: Effective Period */}
            <div className="space-y-3 pt-4 border-t border-line">
              <h3 className="text-[12.5px] font-medium text-muted">
                Effective period
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label
                    htmlFor="draft-effective-from"
                    className="block text-[13px] font-medium text-ink mb-1"
                  >
                    Effective from
                  </label>
                  <input
                    id="draft-effective-from"
                    type="date"
                    value={effectiveFrom}
                    onChange={(e) => setEffectiveFrom(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="draft-effective-to"
                    className="block text-[13px] font-medium text-ink mb-1"
                  >
                    Effective to
                  </label>
                  <input
                    id="draft-effective-to"
                    type="date"
                    value={effectiveTo}
                    onChange={(e) => setEffectiveTo(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                    required
                  />
                </div>
              </div>
            </div>

            {/* Section 3: Pricing & Evidence */}
            <div className="space-y-3 pt-4 border-t border-line">
              <h3 className="text-[12.5px] font-medium text-muted">
                Pricing term &amp; source evidence
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label
                    htmlFor="draft-item-key"
                    className="block text-[13px] font-medium text-ink mb-1"
                  >
                    Item key
                  </label>
                  <input
                    id="draft-item-key"
                    type="text"
                    value={itemKey}
                    onChange={(e) => setItemKey(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="draft-fixed-fee"
                    className="block text-[13px] font-medium text-ink mb-1"
                  >
                    Fixed fee (IDR)
                  </label>
                  <input
                    id="draft-fixed-fee"
                    type="text"
                    inputMode="numeric"
                    value={priceIdr}
                    onChange={(e) => setPriceIdr(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                    required
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label
                    htmlFor="draft-evidence-page"
                    className="block text-[13px] font-medium text-ink mb-1"
                  >
                    Evidence page
                  </label>
                  <input
                    id="draft-evidence-page"
                    type="number"
                    min={1}
                    value={pageNum}
                    onChange={(e) => setPageNum(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                    required
                  />
                </div>
                <div className="sm:col-span-2">
                  <label
                    htmlFor="draft-verbatim-quote"
                    className="block text-[13px] font-medium text-ink mb-1"
                  >
                    Verbatim clause quote
                  </label>
                  <textarea
                    id="draft-verbatim-quote"
                    rows={3}
                    value={quoteText}
                    onChange={(e) => setQuoteText(e.target.value)}
                    className="w-full rounded-lg border border-line-strong bg-white px-3 py-2 text-[13px] text-ink leading-relaxed focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                    required
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="px-6 py-4 border-t border-line bg-subtle/50 flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="h-9 px-3.5 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyKey === "create-draft"}
              className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              {busyKey === "create-draft" ? "Creating…" : "Create draft contract"}
            </button>
          </div>
        </form>
      </Sheet>

      {/* Dynamic Live Contract Audit Flow Bar */}
      <ReconcileFlowBar
        steps={[
          {
            id: "cr-versions",
            stepNumber: 1,
            label: "Contract versions",
            metric: `${(state?.contracts ?? []).length}`,
            detail: `${(state?.contracts ?? []).filter((c) => c.status === "APPROVED").length} approved · ${(state?.contracts ?? []).filter((c) => c.status !== "APPROVED").length} draft`,
            state: (state?.contracts ?? []).some((c) => c.status === "APPROVED") ? "done" : "active",
            onClick: () => setActiveTab("versions"),
          },
          {
            id: "cr-audit",
            stepNumber: 2,
            label: "Billing audit",
            metric: `${stats.mismatchCount} mismatch`,
            detail: `${stats.compliantCount} compliant · ${stats.insufficientCount} missing evidence`,
            state: stats.mismatchCount > 0 ? "attention" : stats.compliantCount > 0 ? "done" : "idle",
            onClick: () => setActiveTab("findings"),
          },
          {
            id: "cr-review",
            stepNumber: 3,
            label: "Pending approval",
            metric: `${(state?.proposals ?? []).filter((p) => isPendingProposalStatus(p.status)).length}`,
            detail: "Draft terms awaiting Checker",
            state: (state?.proposals ?? []).some((p) => isPendingProposalStatus(p.status))
              ? "active"
              : "idle",
            onClick: () => setActiveTab("proposals"),
          },
          {
            id: "cr-approved",
            stepNumber: 4,
            label: "Approved terms",
            metric: `${(state?.proposals ?? []).filter((p) => p.status === "APPROVED").length}`,
            detail: "Active rate cards in effect",
            state: (state?.proposals ?? []).some((p) => p.status === "APPROVED")
              ? "done"
              : "idle",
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
            aria-label="Filter contracts and findings"
            placeholder="Filter contracts, findings…"
            className="w-full h-8 pl-8 pr-7 rounded-lg border border-line-strong bg-white text-[13px] text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear Contracts search"
              className="absolute right-2 top-[9px] text-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: Findings + Compact Contract Versions Strip */}
      {activeTab === "findings" && (
        <div className="space-y-6">
          <section className="rounded-2xl border border-line bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium text-muted">
                    <th className="py-3 px-4">Invoice</th>
                    <th className="py-3 px-4">Contract term</th>
                    <th className="py-3 px-4">Result</th>
                    <th className="py-3 px-4 text-right">Expected</th>
                    <th className="py-3 px-4 text-right">Billed</th>
                    <th className="py-3 px-4 text-right">Delta</th>
                    <th className="py-3 px-4">Evidence</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[13px]">
                  {loading && !state ? (
                    <tr>
                      <td colSpan={7} className="py-8 px-4 text-center text-muted">
                        Loading contract reconciliation findings…
                      </td>
                    </tr>
                  ) : !filteredFindings.length ? (
                    <tr>
                      <td colSpan={7} className="py-8 px-4 text-center text-muted">
                        {normalizedQuery
                          ? `No findings matching "${searchQuery}".`
                          : "No findings yet. Click \u201cRun contract check\u201d above."}
                      </td>
                    </tr>
                  ) : (
                    filteredFindings.map((f) => {
                      const hasDelta = Boolean(f.deltaAmount && f.deltaAmount !== "0");
                      return (
                        <tr
                          key={`${f.invoiceId}-${f.status}`}
                          className="hover:bg-subtle"
                        >
                          <td className="py-3.5 px-4 font-mono font-medium text-ink">
                            {f.externalInvoiceId}
                          </td>
                          <td className="py-3.5 px-4 font-mono text-ink">
                            {f.contractRef ?? (
                              <span className="font-sans text-muted">
                                No approved version
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            <CrResultPill status={f.status} />
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono text-ink">
                            {f.expectedAmount !== null
                              ? formatIdr(f.expectedAmount)
                              : "—"}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono text-ink">
                            {formatIdr(f.actualAmount)}
                          </td>
                          <td
                            className={`py-3.5 px-4 text-right font-mono font-medium ${
                              hasDelta ? "text-bad" : "text-ink"
                            }`}
                          >
                            {f.deltaAmount !== null ? formatIdr(f.deltaAmount) : "—"}
                          </td>
                          <td className="py-3.5 px-4 text-muted max-w-sm">
                            {f.evidenceQuote ? (
                              <span>
                                <span className="font-mono text-ink">
                                  p. {f.evidencePage ?? "?"}
                                </span>{" "}
                                · &ldquo;{f.evidenceQuote}&rdquo;
                              </span>
                            ) : (
                              <span>{f.explanation}</span>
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

      {/* TAB 2: Full Contract Versions with Verbatim Page/Quote Callouts */}
      {activeTab === "versions" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {!filteredContracts.length ? (
            <div className="rounded-2xl border border-line bg-white p-8 text-center text-[13px] text-muted lg:col-span-2">
              {normalizedQuery
                ? `No contract versions matching "${searchQuery}".`
                : "No contract versions found."}
            </div>
          ) : (
            filteredContracts.map((cv) => {
              const isDraft =
                cv.status === "REVIEW_REQUIRED" || cv.status === "UPLOADED";
              const cvProposal = findContractProposalForVersion(
                state?.proposals ?? [],
                cv.id
              );
              const alreadyPending = Boolean(cvProposal.pending);
              return (
                <div
                  key={cv.id}
                  className="rounded-2xl border border-line bg-white p-5 space-y-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-medium text-ink">
                          {cv.contractRef} v{cv.versionNumber}
                        </span>
                        <ContractStatusPill status={cv.status} />
                      </div>
                      <div className="text-[13px] text-muted font-mono mt-1">
                        {cv.counterpartyKey} · {cv.effectiveFrom} → {cv.effectiveTo}
                      </div>
                    </div>
                    {isDraft && (
                      <button
                        type="button"
                        onClick={() => void handleProposeApproval(cv)}
                        disabled={
                          busyKey === `propose-${cv.id}` || alreadyPending
                        }
                        className="px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50 shrink-0"
                      >
                        {alreadyPending
                          ? "Pending review"
                          : busyKey === `propose-${cv.id}`
                          ? "Proposing..."
                          : "Propose approval"}
                      </button>
                    )}
                  </div>

                  <div className="space-y-2.5">
                    {cv.terms.map((term) => (
                      <div
                        key={term.id}
                        className="rounded-lg border border-line bg-subtle p-3 text-[13px] space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-medium text-ink">
                              {term.itemKey}
                            </span>
                            <span className="text-[12px] font-mono px-2 py-0.5 rounded-full bg-white border border-line text-muted">
                              {term.kind} · {term.taxBasis}
                            </span>
                          </div>
                          <span className="font-mono font-medium text-ink">
                            {formatIdr(term.priceIdr)}
                            {term.discountIdr !== "0" && (
                              <span className="text-good ml-1">
                                (−{formatIdr(term.discountIdr)})
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="flex items-start gap-2 text-[13px] text-muted">
                          <Quote className="h-3.5 w-3.5 text-accent shrink-0 mt-0.5" />
                          <div>
                            <span className="inline-flex font-mono text-[11px] font-medium px-2 py-0.5 rounded-full bg-accent-soft text-accent mr-1.5">
                              p. {term.page}
                            </span>
                            <span className="italic">&ldquo;{term.quote}&rdquo;</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: Approval Proposals */}
      {activeTab === "proposals" && (
        <section className="rounded-2xl border border-line bg-white overflow-hidden">
          <div className="px-4 py-3 border-b border-line bg-subtle">
            <span className="text-[13px] text-muted">
              Approving a draft whose effective period overlaps an existing Approved contract triggers an overlap guard error (HTTP 409).
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line text-[12px] font-medium text-muted">
                  <th className="py-3 px-4">Proposal ID</th>
                  <th className="py-3 px-4">Contract / Counterparty</th>
                  <th className="py-3 px-4 text-right">Term Value</th>
                  <th className="py-3 px-4">Proposer</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[13px]">
                {!filteredProposals.length ? (
                  <tr>
                    <td colSpan={6} className="py-8 px-4 text-center text-muted">
                      {normalizedQuery
                        ? `No contract approval proposals matching "${searchQuery}".`
                        : "No contract approval proposals yet. Click \u201cPropose approval\u201d on a draft contract."}
                    </td>
                  </tr>
                ) : (
                  filteredProposals.map((prop) => {
                    const isPending = isPendingProposalStatus(prop.status);
                    const summary = formatContractProposalSummary(
                      prop,
                      state?.contracts ?? []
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
                            {summary.contractLabel}
                          </div>
                          <div className="text-[12px] font-mono text-muted mt-0.5">
                            {summary.counterparty} · {summary.effectiveRange}
                          </div>
                          {prop.rationale && (
                            <div className="text-[12px] text-body mt-1 max-w-xs">
                              {prop.rationale}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-medium text-ink whitespace-nowrap">
                          {summary.formattedAmount}
                        </td>
                        <td className="py-3 px-4 font-mono text-ink">
                          {prop.proposerName}
                          {prop.createdAt && (
                            <div className="text-[12px] font-sans text-muted mt-0.5">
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
                              Finalized {prop.decidedByName ? `by ${prop.decidedByName}` : ""}
                              {prop.decidedAt ? ` · ${formatJakartaTime(prop.decidedAt)}` : ""}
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

function CrResultPill({ status }: { status: string }) {
  if (status === "COMPLIANT") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-good-soft text-good">
        Compliant
      </span>
    );
  }
  if (status === "MISMATCH") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-bad-soft text-bad">
        Mismatch
      </span>
    );
  }
  if (status === "INSUFFICIENT_EVIDENCE") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-warn-soft text-warn">
        Insufficient evidence
      </span>
    );
  }
  return (
    <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-sunken text-body">
      {status}
    </span>
  );
}

function ContractStatusPill({ status }: { status: string }) {
  if (status === "APPROVED") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-good-soft text-good">
        Approved
      </span>
    );
  }
  if (status === "REVIEW_REQUIRED" || status === "UPLOADED") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-warn-soft text-warn">
        Review required
      </span>
    );
  }
  return (
    <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-bad-soft text-bad">
      {status}
    </span>
  );
}
