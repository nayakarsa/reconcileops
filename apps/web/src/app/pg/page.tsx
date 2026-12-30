"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Plus,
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
  uploadDatasetCsv,
  type PgBatchEvaluation,
  type PgStateResponse,
  type ProposalRecord,
} from "@/lib/api";
import { isPendingProposalStatus } from "@/lib/ap-view";
import {
  findPgProposalForBatch,
  formatPgProposalSummary,
} from "@/lib/proposal-helpers";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { GovernanceBadge, Sheet, governanceRowClass } from "@/components/ui/primitives";
import { ReconcileFlowBar } from "@/components/ui/ReconcileFlowBar";
import { KpiStripSkeleton, TableCardSkeleton } from "@/components/Skeleton";

type PgTab = "batches" | "transactions" | "proposals";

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

export default function PgSettlementPage() {
  const { demoUser, demoEnv, authUser, contextVersion } = useDemoContext();
  const [state, setState] = useState<PgStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<BannerNotice | null>(null);
  const [activeTab, setActiveTab] = useState<PgTab>("batches");
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [showCreditSheet, setShowCreditSheet] = useState(false);
  const [creditRef, setCreditRef] = useState("");
  const [creditDate, setCreditDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [creditAmount, setCreditAmount] = useState("");
  const [creditMemo, setCreditMemo] = useState("");

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("q") ?? "";
    if (q) setSearchQuery(q);
  }, []);

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<PgStateResponse>("/internal/v1/pg/state", {
        demoUser,
        demoEnv,
      });
      setState(res);
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to load PG Settlement",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setLoading(false);
    }
  }, [demoUser, demoEnv]);

  useEffect(() => {
    void loadState();
  }, [loadState, contextVersion]);

  const handleProposeLink = async (ev: PgBatchEvaluation) => {
    if (!ev.matchedBankCreditId) return;
    const key = `propose-${ev.batchId}`;
    setBusyKey(key);
    setNotice(null);
    try {
      const res = await apiFetch<{ proposal: ProposalRecord }>(
        "/internal/v1/proposals",
        {
          method: "POST",
          body: JSON.stringify({
            type: "PG_SETTLEMENT_LINK",
            targetEntityId: ev.batchId,
            payload: {
              batchId: ev.batchId,
              bankCreditId: ev.matchedBankCreditId,
            },
            reason: `Propose PG settlement clearing link for batch ${ev.batchRef} (${formatIdr(ev.computedNet)}) to bank credit ${ev.matchedBankCreditId}`,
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
        title: `PG Settlement Proposal ${res.proposal.id} Submitted`,
        message: `Submitted by ${actorName}. Switch to a Finance Reviewer to approve clearing link and mark bank credit as GATEWAY.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Action Blocked by RBAC (HTTP 403)"
            : "Failed to propose PG settlement link",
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
                ? `Approved PG settlement link by ${actorDisplay} (clearing only, no AR double-count)`
                : `Rejected PG settlement link by ${actorDisplay}`,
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
        title: `Proposal ${res.proposal.id} ${decision === "APPROVE" ? "Approved (RECONCILED)" : "Rejected"}`,
        message: `Decision recorded by ${deciderName}. Status: ${res.proposal.status}.`,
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

  const getBatchProposalState = (batchId: string) =>
    findPgProposalForBatch(state?.proposals ?? [], batchId);

  const stats = useMemo(() => {
    const evals = state?.evaluations ?? [];
    const gross = sumBigIntStrings(evals.map((e) => e.sumGross));
    const fees = sumBigIntStrings(evals.map((e) => e.sumDocumentedFee));
    const net = sumBigIntStrings(evals.map((e) => e.computedNet));
    const bankCredits = sumBigIntStrings(evals.map((e) => e.bankCreditAmount ?? "0"));
    const variance = sumBigIntStrings(evals.map((e) => e.residualVariance));
    const varianceBatches = evals
      .filter((e) => e.residualVariance !== "0")
      .map((e) => e.batchRef);
    const bankIds = (state?.bankCredits ?? [])
      .slice(0, 2)
      .map((b) => b.externalId)
      .join(", ");

    return {
      gross,
      fees,
      net,
      bankCredits,
      variance,
      varianceBatchLabel: varianceBatches[0] ?? "Zero variance",
      bankIds: bankIds || "No bank credits",
      txCount: state?.storeTransactions.length ?? 0,
      batchCount: evals.length,
      proposalsCount: state?.proposals.length ?? 0,
    };
  }, [state]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredEvaluations = useMemo(() => {
    const list = state?.evaluations ?? [];
    if (!normalizedQuery) return list;
    return list.filter((ev) => {
      const batch = state?.batches.find((b) => b.id === ev.batchId);
      return [
        ev.batchId,
        ev.batchRef,
        ev.status,
        ev.reasonCode,
        ev.explanation,
        batch?.providerKey,
        batch?.merchantKey,
        batch?.payoutReference,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [state, normalizedQuery]);

  const filteredStoreTransactions = useMemo(() => {
    const list = state?.storeTransactions ?? [];
    if (!normalizedQuery) return list;
    return list.filter((tx) =>
      [tx.paymentId, tx.orderId, tx.providerKey, tx.merchantKey, tx.status]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [state, normalizedQuery]);

  const filteredItems = useMemo(() => {
    const list = state?.items ?? [];
    if (!normalizedQuery) return list;
    return list.filter((it) =>
      [it.gatewayTxId, it.paymentId, it.providerKey, it.batchId]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [state, normalizedQuery]);

  const filteredBankCredits = useMemo(() => {
    const list = state?.bankCredits ?? [];
    if (!normalizedQuery) return list;
    return list.filter((bk) =>
      [bk.id, bk.externalId, bk.reference, bk.usageClass]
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

  const inspectedEval = useMemo(() => {
    if (!filteredEvaluations.length) return null;
    if (selectedBatchId) {
      const found = filteredEvaluations.find((e) => e.batchId === selectedBatchId);
      if (found) return found;
    }
    return (
      filteredEvaluations.find(
        (e) => e.residualVariance !== "0" || e.status === "EXCEPTION"
      ) ?? filteredEvaluations[0]
    );
  }, [filteredEvaluations, selectedBatchId]);

  const inspectedBatch = inspectedEval
    ? state?.batches.find((b) => b.id === inspectedEval.batchId)
    : undefined;
  const inspectedBank = inspectedEval?.matchedBankCreditId
    ? state?.bankCredits.find((b) => b.id === inspectedEval.matchedBankCreditId)
    : undefined;
  const inspectedItems = inspectedEval
    ? (state?.items ?? []).filter((it) => it.batchId === inspectedEval.batchId)
    : [];

  const tabs: Array<{ id: PgTab; label: string; count: number }> = [
    { id: "batches", label: "Settlement batches", count: filteredEvaluations.length },
    {
      id: "transactions",
      label: "Store transactions",
      count: filteredStoreTransactions.length,
    },
    { id: "proposals", label: "Proposals", count: filteredProposals.length },
  ];

  // Waterfall bar percentage helper
  const calcBarPct = (amountStr: string, maxStr: string) => {
    const maxVal = Math.max(Math.abs(Number(maxStr) || 0), 1);
    const val = Math.abs(Number(amountStr) || 0);
    return Math.min(100, Math.max(2, Math.round((val / maxVal) * 100)));
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
            PG Settlement
          </h1>
          <p className="text-[14px] text-muted mt-0.5">
            Verify that gross gateway volume minus documented MDR fees equals the exact bank credit in IDR.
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
            onClick={() => setShowCreditSheet(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Record bank credit
          </button>
        </div>
      </div>

      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* Slide-over Sheet: Record PG Bank Payout Credit */}
      <Sheet
        open={showCreditSheet}
        onClose={() => setShowCreditSheet(false)}
        title="Record gateway bank credit"
        description="Log an incoming bank payout credit from your payment gateway to tie out against settlement batches."
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const cleanAmt = creditAmount.replace(/[^\d]/g, "");
            if (!creditRef.trim() || !cleanAmt) return;
            setBusyKey("pg-credit");
            setNotice(null);
            try {
              const memo = (creditMemo.trim() || `SETTLEMENT ${creditRef.trim()}`).replace(/"/g, '""');
              const csvText = `external_id,booking_date,amount,currency,reference\n${creditRef.trim()},${creditDate},${cleanAmt},IDR,"${memo}"`;
              await uploadDatasetCsv(
                {
                  dataset: "PG_BANK_CREDIT",
                  csvText,
                  sourceNamespace: "pg-manual-ui",
                  batchMode: "STRICT",
                },
                { demoUser, demoEnv }
              );
              setShowCreditSheet(false);
              setCreditRef("");
              setCreditAmount("");
              setCreditMemo("");
              setNotice({
                type: "success",
                title: "PG bank credit recorded",
                message: `${creditRef.trim()} (${formatIdr(cleanAmt)}) committed and evaluated against settlement batches.`,
              });
              await loadState();
            } catch (err) {
              setNotice({
                type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
                title: "Could not record bank credit",
                message: err instanceof Error ? err.message : "Unknown error",
              });
            } finally {
              setBusyKey(null);
            }
          }}
          className="flex flex-col h-full"
        >
          <div className="p-6 space-y-4 flex-1">
            <div>
              <label htmlFor="pg-credit-ref" className="block text-[13px] font-medium text-ink mb-1">
                Bank credit reference ID
              </label>
              <input
                id="pg-credit-ref"
                type="text"
                required
                value={creditRef}
                onChange={(e) => setCreditRef(e.target.value)}
                placeholder="e.g. PGBANK-20261230-01"
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="pg-credit-amt" className="block text-[13px] font-medium text-ink mb-1">
                  Net amount (whole IDR)
                </label>
                <input
                  id="pg-credit-amt"
                  type="text"
                  inputMode="numeric"
                  required
                  value={creditAmount}
                  onChange={(e) => setCreditAmount(e.target.value)}
                  placeholder="e.g. 2450000"
                  className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                />
              </div>
              <div>
                <label htmlFor="pg-credit-date" className="block text-[13px] font-medium text-ink mb-1">
                  Booking date
                </label>
                <input
                  id="pg-credit-date"
                  type="date"
                  required
                  value={creditDate}
                  onChange={(e) => setCreditDate(e.target.value)}
                  className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                />
              </div>
            </div>
            <div>
              <label htmlFor="pg-credit-memo" className="block text-[13px] font-medium text-ink mb-1">
                Bank narration / batch reference
              </label>
              <input
                id="pg-credit-memo"
                type="text"
                value={creditMemo}
                onChange={(e) => setCreditMemo(e.target.value)}
                placeholder="e.g. SETTLEMENT PAYOUT-901 BATCH-2026-901"
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>
          </div>

          <div className="px-6 py-4 border-t border-line bg-subtle/50 flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowCreditSheet(false)}
              className="h-9 px-3.5 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyKey === "pg-credit"}
              className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              {busyKey === "pg-credit" ? "Saving…" : "Commit bank credit"}
            </button>
          </div>
        </form>
      </Sheet>

      {loading && !state ? (
        <div className="space-y-6">
          <KpiStripSkeleton cols={5} />
          <TableCardSkeleton rows={3} cols={6} />
        </div>
      ) : (
        <>
          {/* 5-Column KPI Stats Strip */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 py-1">
        <div className="pr-3 lg:border-r border-line">
          <div className="text-[13px] font-medium text-muted">Gross captured</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink">
            {formatIdr(stats.gross)}
          </div>
          <div className="mt-0.5 text-[13px] text-muted">
            {stats.txCount} store transaction{stats.txCount === 1 ? "" : "s"}
          </div>
        </div>

        <div className="pr-3 lg:border-r border-line">
          <div className="text-[13px] font-medium text-muted">Documented fees</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink">
            {formatIdr(stats.fees)}
          </div>
          <div className="mt-0.5 text-[13px] text-muted">
            {stats.fees === "0" ? "No MDR fees recorded" : "MDR evidence on file"}
          </div>
        </div>

        <div className="pr-3 lg:border-r border-line">
          <div className="text-[13px] font-medium text-muted">Expected net</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink">
            {formatIdr(stats.net)}
          </div>
          <div className="mt-0.5 text-[13px] text-muted">
            Across {stats.batchCount} batch{stats.batchCount === 1 ? "" : "es"}
          </div>
        </div>

        <div className="pr-3 lg:border-r border-line">
          <div className="text-[13px] font-medium text-muted">Bank credits</div>
          <div className="mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink">
            {formatIdr(stats.bankCredits)}
          </div>
          <div className="mt-0.5 text-[13px] text-muted font-mono truncate">
            {stats.bankIds}
          </div>
        </div>

        <div>
          <div className="text-[13px] font-medium text-muted">Variance</div>
          <div
            className={`mt-1 text-[24px] leading-tight font-medium font-mono tracking-[-0.025em] ${
              stats.variance !== "0" ? "text-bad" : "text-good"
            }`}
          >
            {formatIdr(stats.variance)}
          </div>
          <div className="mt-0.5 text-[13px] text-muted font-mono truncate">
            {stats.varianceBatchLabel}
          </div>
        </div>
      </div>

      {/* Dynamic Live PG Clearing Flow Bar */}
      <ReconcileFlowBar
        steps={[
          {
            id: "pg-capture",
            stepNumber: 1,
            label: "Store captures",
            metric: `${stats.txCount} tx`,
            detail: `${stats.batchCount} gateway settlement batch${stats.batchCount === 1 ? "" : "es"}`,
            state: stats.batchCount > 0 ? "done" : "active",
            onClick: () => setActiveTab("transactions"),
          },
          {
            id: "pg-waterfall",
            stepNumber: 2,
            label: "Waterfall check",
            metric: stats.variance !== "0" ? formatIdr(stats.variance) : "0 var",
            detail: stats.variance !== "0" ? "Residual variance detected" : "Gross − fees = bank credit",
            state: stats.variance !== "0" ? "attention" : stats.batchCount > 0 ? "done" : "idle",
            onClick: () => setActiveTab("batches"),
          },
          {
            id: "pg-review",
            stepNumber: 3,
            label: "Pending review",
            metric: `${(state?.proposals ?? []).filter((p) => isPendingProposalStatus(p.status)).length}`,
            detail: "Awaiting Checker sign-off",
            state: (state?.proposals ?? []).some((p) => isPendingProposalStatus(p.status))
              ? "active"
              : "idle",
            onClick: () => setActiveTab("proposals"),
          },
          {
            id: "pg-settled",
            stepNumber: 4,
            label: "Reconciled",
            metric: `${(state?.proposals ?? []).filter((p) => p.status === "APPROVED").length}`,
            detail: "Approved settlement links",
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
            aria-label="Filter PG settlement batches and items"
            placeholder="Filter batches, transactions…"
            className="w-full h-8 pl-8 pr-7 rounded-lg border border-line-strong bg-white text-[13px] text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear PG search"
              className="absolute right-2 top-[9px] text-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: Settlement Batches + Waterfall Breakdown */}
      {activeTab === "batches" && (
        <section className="rounded-2xl border border-line bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line text-[12px] font-medium text-muted">
                  <th className="py-3 px-4">Batch</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4 text-right">Gross</th>
                  <th className="py-3 px-4 text-right">Fees</th>
                  <th className="py-3 px-4 text-right">Net</th>
                  <th className="py-3 px-4 text-right">Bank credit</th>
                  <th className="py-3 px-4 text-right">Variance</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[13px]">
                {loading && !state ? (
                  <tr>
                    <td colSpan={9} className="py-8 px-4 text-center text-muted">
                      Loading settlement batches…
                    </td>
                  </tr>
                ) : !filteredEvaluations.length ? (
                  <tr>
                    <td colSpan={9} className="py-8 px-4 text-center text-muted">
                      {normalizedQuery
                        ? `No settlement batches matching "${searchQuery}".`
                        : "No settlement batches found in this environment."}
                    </td>
                  </tr>
                ) : (
                  filteredEvaluations.map((ev) => {
                    const batch = state?.batches.find((b) => b.id === ev.batchId);
                    const isVariance = ev.residualVariance !== "0";
                    const isSelected = inspectedEval?.batchId === ev.batchId;
                    const isProposedReady = ev.status === "BANK_MATCH_PROPOSED";
                    const batchProposalState = getBatchProposalState(ev.batchId);
                    const alreadySubmitted = Boolean(
                      batchProposalState.pending || batchProposalState.approved
                    );

                    return (
                      <tr
                        key={ev.batchId}
                        onClick={() => setSelectedBatchId(ev.batchId)}
                        className={`cursor-pointer transition-colors ${
                          isVariance
                            ? "bg-bad-soft/40 hover:bg-bad-soft/70"
                            : isSelected
                            ? "bg-accent-soft/40"
                            : "hover:bg-subtle"
                        }`}
                      >
                        <td className="py-3.5 px-4 font-mono font-medium text-ink">
                          {ev.batchRef}
                        </td>
                        <td className="py-3.5 px-4 text-muted">
                          {batch?.expectedPayoutDate ?? "—"}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-ink">
                          {formatIdr(ev.sumGross)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-muted">
                          −{formatIdr(ev.sumDocumentedFee)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-ink">
                          {formatIdr(ev.computedNet)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-ink">
                          {ev.bankCreditAmount ? formatIdr(ev.bankCreditAmount) : "Pending"}
                        </td>
                        <td
                          className={`py-3.5 px-4 text-right font-mono font-medium ${
                            isVariance ? "text-bad" : "text-ink"
                          }`}
                        >
                          {formatIdr(ev.residualVariance)}
                        </td>
                        <td className="py-3.5 px-4">
                          <PgStatusPill status={ev.status} reasonCode={ev.reasonCode} />
                        </td>
                        <td
                          className="py-3.5 px-4 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isProposedReady && ev.matchedBankCreditId ? (
                            <button
                              type="button"
                              onClick={() => void handleProposeLink(ev)}
                              disabled={
                                busyKey === `propose-${ev.batchId}` || alreadySubmitted
                              }
                              className="inline-flex items-center px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50 transition-colors"
                            >
                              {alreadySubmitted
                                ? "Pending review"
                                : busyKey === `propose-${ev.batchId}`
                                ? "Proposing…"
                                : "Propose link"}
                            </button>
                          ) : ev.status === "RECONCILED" ? (
                            <span className="text-[13px] font-medium text-good">
                              Reconciled
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setSelectedBatchId(ev.batchId)}
                              className="inline-flex items-center px-3 py-1.5 rounded-lg border border-line-strong bg-white text-ink hover:bg-subtle text-[13px] font-medium transition-colors"
                            >
                              Investigate
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Horizontal Waterfall Breakdown Panel */}
          {inspectedEval && (
            <div className="border-t border-line px-5 py-5 bg-white space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[14px] font-medium text-ink">
                  {inspectedEval.residualVariance !== "0"
                    ? `Where ${inspectedEval.batchRef} loses ${formatIdr(
                        inspectedEval.residualVariance.replace(/^-/, "")
                      )}`
                    : `Waterfall breakdown · ${inspectedEval.batchRef}`}
                </h3>
                <span className="text-[13px] text-muted">
                  {inspectedEval.explanation}
                </span>
              </div>

              <div className="space-y-2.5 text-[13px]">
                {/* 1. Store gross */}
                <div className="grid grid-cols-12 items-center gap-3">
                  <div className="col-span-3 sm:col-span-2 text-muted">
                    Store gross
                  </div>
                  <div className="col-span-5 sm:col-span-6">
                    <div
                      className="h-3 rounded bg-accent-line"
                      style={{ width: "100%" }}
                    />
                  </div>
                  <div className="col-span-2 text-right font-mono font-medium text-ink">
                    {formatIdr(inspectedEval.sumGross)}
                  </div>
                  <div className="col-span-2 text-[13px] text-muted font-mono truncate">
                    {inspectedItems[0]?.paymentId ?? `${inspectedEval.matchedItemCount} tx`}
                  </div>
                </div>

                {/* 2. Documented fee */}
                <div className="grid grid-cols-12 items-center gap-3">
                  <div className="col-span-3 sm:col-span-2 text-muted">
                    Documented fee
                  </div>
                  <div className="col-span-5 sm:col-span-6 flex justify-end">
                    <div
                      className="h-3 rounded bg-warn-line"
                      style={{
                        width: `${calcBarPct(
                          inspectedEval.sumDocumentedFee,
                          inspectedEval.sumGross
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="col-span-2 text-right font-mono font-medium text-ink">
                    −{formatIdr(inspectedEval.sumDocumentedFee)}
                  </div>
                  <div className="col-span-2 text-[13px] text-muted truncate">
                    MDR evidence attached
                  </div>
                </div>

                {/* 3. Expected net */}
                <div className="grid grid-cols-12 items-center gap-3">
                  <div className="col-span-3 sm:col-span-2 text-muted">
                    Expected net
                  </div>
                  <div className="col-span-5 sm:col-span-6">
                    <div
                      className="h-3 rounded bg-accent"
                      style={{
                        width: `${calcBarPct(
                          inspectedEval.computedNet,
                          inspectedEval.sumGross
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="col-span-2 text-right font-mono font-medium text-ink">
                    {formatIdr(inspectedEval.computedNet)}
                  </div>
                  <div className="col-span-2 text-[13px] text-muted truncate">
                    Reported by gateway
                  </div>
                </div>

                {/* 4. Bank credit */}
                <div className="grid grid-cols-12 items-center gap-3">
                  <div className="col-span-3 sm:col-span-2 text-muted">
                    Bank credit
                  </div>
                  <div className="col-span-5 sm:col-span-6">
                    <div
                      className="h-3 rounded bg-accent-line"
                      style={{
                        width: `${calcBarPct(
                          inspectedEval.bankCreditAmount ?? "0",
                          inspectedEval.sumGross
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="col-span-2 text-right font-mono font-medium text-ink">
                    {inspectedEval.bankCreditAmount
                      ? formatIdr(inspectedEval.bankCreditAmount)
                      : "Pending"}
                  </div>
                  <div className="col-span-2 text-[13px] text-muted font-mono truncate">
                    {inspectedBank?.externalId ?? inspectedBatch?.payoutReference ?? "—"}
                  </div>
                </div>

                {/* 5. Unexplained variance (if any) */}
                {inspectedEval.residualVariance !== "0" && (
                  <div className="grid grid-cols-12 items-center gap-3">
                    <div className="col-span-3 sm:col-span-2 text-muted">
                      Unexplained
                    </div>
                    <div className="col-span-5 sm:col-span-6 flex justify-end">
                      <div
                        className="h-3 rounded bg-bad"
                        style={{
                          width: `${calcBarPct(
                            inspectedEval.residualVariance,
                            inspectedEval.sumGross
                          )}%`,
                        }}
                      />
                    </div>
                    <div className="col-span-2 text-right font-mono font-medium text-bad">
                      {formatIdr(inspectedEval.residualVariance)}
                    </div>
                    <div className="col-span-2 text-[13px] text-muted truncate">
                      No fee evidence for this gap
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: Store Transactions, Settlement Items & Bank Credits */}
      {activeTab === "transactions" && (
        <div className="space-y-5">
          {/* Store Transactions */}
          <section className="rounded-2xl border border-line bg-white overflow-hidden">
            <div className="px-4 py-3 border-b border-line bg-subtle">
              <h3 className="text-[13px] font-medium text-muted">
                Store Transactions ({filteredStoreTransactions.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium text-muted">
                    <th className="py-2.5 px-4">Payment ID</th>
                    <th className="py-2.5 px-4">Order ID</th>
                    <th className="py-2.5 px-4">Provider</th>
                    <th className="py-2.5 px-4">Capture Date</th>
                    <th className="py-2.5 px-4 text-right">Gross Amount</th>
                    <th className="py-2.5 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[13px]">
                  {filteredStoreTransactions.map((tx) => (
                    <tr key={tx.id} className="hover:bg-subtle">
                      <td className="py-3 px-4 font-mono font-medium text-ink">
                        {tx.paymentId}
                      </td>
                      <td className="py-3 px-4 font-mono text-muted">{tx.orderId}</td>
                      <td className="py-3 px-4 font-mono text-muted">{tx.providerKey}</td>
                      <td className="py-3 px-4 font-mono text-muted">{tx.captureDate}</td>
                      <td className="py-3 px-4 text-right font-mono font-medium text-ink">
                        {formatIdr(tx.grossAmount)}
                      </td>
                      <td className="py-3 px-4">
                        <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-good-soft text-good">
                          {tx.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Gateway Settlement Items & Bank Credits */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            <section className="rounded-2xl border border-line bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-line bg-subtle">
                <h3 className="text-[13px] font-medium text-muted">
                  Gateway Settlement Items ({filteredItems.length})
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line text-[12px] font-medium text-muted">
                      <th className="py-2.5 px-4">Gateway Tx</th>
                      <th className="py-2.5 px-4">Payment</th>
                      <th className="py-2.5 px-4 text-right">Fee</th>
                      <th className="py-2.5 px-4 text-right">Net</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[13px]">
                    {filteredItems.map((item) => (
                      <tr key={item.id} className="hover:bg-subtle">
                        <td className="py-3 px-4 font-mono font-medium text-ink">
                          {item.gatewayTxId}
                        </td>
                        <td className="py-3 px-4 font-mono text-muted">
                          {item.paymentId}
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-mono ${
                            item.feeAmount === null
                              ? "text-bad font-medium"
                              : "text-muted"
                          }`}
                        >
                          {item.feeAmount === null ? "MISSING" : formatIdr(item.feeAmount)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-medium text-ink">
                          {formatIdr(item.netAmount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="rounded-2xl border border-line bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-line bg-subtle">
                <h3 className="text-[13px] font-medium text-muted">
                  Bank Credits ({filteredBankCredits.length})
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line text-[12px] font-medium text-muted">
                      <th className="py-2.5 px-4">Credit ID</th>
                      <th className="py-2.5 px-4">Reference</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
                      <th className="py-2.5 px-4">Class</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[13px]">
                    {filteredBankCredits.map((bk) => (
                      <tr key={bk.id} className="hover:bg-subtle">
                        <td className="py-3 px-4 font-mono font-medium text-ink">
                          {bk.externalId}
                        </td>
                        <td className="py-3 px-4 font-mono text-muted max-w-[180px] truncate">
                          {bk.reference}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-medium text-ink">
                          {formatIdr(bk.amount)}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium ${
                              bk.usageClass === "GATEWAY"
                                ? "bg-accent-soft text-accent"
                                : bk.usageClass === "DIRECT"
                                ? "bg-bad-soft text-bad"
                                : "bg-sunken text-body"
                            }`}
                          >
                            {bk.usageClass}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* TAB 3: Proposals */}
      {activeTab === "proposals" && (
        <section className="rounded-2xl border border-line bg-white overflow-hidden">
          <div className="px-4 py-3 border-b border-line bg-subtle">
            <span className="text-[13px] text-muted">
              Analyst proposes clearing link; Reviewer approves to finalize batch as RECONCILED (clearing only, no AR double-count).
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line text-[12px] font-medium text-muted">
                  <th className="py-3 px-4">Proposal ID</th>
                  <th className="py-3 px-4">Batch / Bank Credit</th>
                  <th className="py-3 px-4 text-right">Net Amount</th>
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
                        ? `No PG settlement proposals matching "${searchQuery}".`
                        : "No PG settlement proposals yet. Click \u201cPropose link\u201d on a ready settlement batch."}
                    </td>
                  </tr>
                ) : (
                  filteredProposals.map((prop) => {
                    const isPending = isPendingProposalStatus(prop.status);
                    const summary = formatPgProposalSummary(
                      prop,
                      state?.batches ?? [],
                      state?.evaluations ?? [],
                      state?.bankCredits ?? []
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
                            {summary.batchRef}
                          </div>
                          <div className="text-[12px] font-mono text-muted mt-0.5">
                            {summary.counterparty} · {summary.bankCreditRef}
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

function PgStatusPill({
  status,
  reasonCode,
}: {
  status: string;
  reasonCode?: string;
}) {
  if (status === "RECONCILED") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-good-soft text-good">
        Reconciled
      </span>
    );
  }
  if (status === "BANK_MATCH_PROPOSED") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-accent-soft text-accent">
        Bank match proposed
      </span>
    );
  }
  if (status === "EXCEPTION" || reasonCode === "PG_NET_VARIANCE" || reasonCode === "PG_DOUBLE_USE") {
    const label =
      reasonCode === "PG_NET_VARIANCE"
        ? "Net variance"
        : reasonCode === "PG_DOUBLE_USE"
        ? "Double use blocked"
        : reasonCode ?? "Exception";
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-bad-soft text-bad">
        {label}
      </span>
    );
  }
  return (
    <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-warn-soft text-warn">
      {status}
    </span>
  );
}
