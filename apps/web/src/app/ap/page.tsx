"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FileSpreadsheet,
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
  type ApEvaluation,
  type ApStateResponse,
  type ProposalRecord,
  type PurchaseInvoiceLine,
} from "@/lib/api";
import {
  deriveApActiveInvoiceView,
  formatApProposalDisplay,
  isPendingProposalStatus,
} from "@/lib/ap-view";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { GovernanceBadge, Sheet, governanceRowClass } from "@/components/ui/primitives";
import { ReconcileFlowBar } from "@/components/ui/ReconcileFlowBar";
import { KpiStripSkeleton, TableCardSkeleton } from "@/components/Skeleton";

export default function ApWorkbenchPage() {
  const { demoUser, demoEnv, authUser, contextVersion } = useDemoContext();
  const [state, setState] = useState<ApStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<BannerNotice | null>(null);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState<"match" | "proposals">("match");
  const [showReviseSheet, setShowReviseSheet] = useState(false);
  const [revInvoiceRef, setRevInvoiceRef] = useState("");
  const [revQty, setRevQty] = useState("");
  const [revUnitPrice, setRevUnitPrice] = useState("");

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("q") ?? "";
    if (q) setSearchQuery(q);
  }, []);

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<ApStateResponse>("/internal/v1/ap/state", {
        demoUser,
        demoEnv,
      });
      setState(res);
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to load AP 3-Way Match",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setLoading(false);
    }
  }, [demoUser, demoEnv]);

  useEffect(() => {
    void loadState();
  }, [loadState, contextVersion]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredInvoiceLines = useMemo(() => {
    const list = state?.invoiceLines ?? [];
    if (!normalizedQuery) return list;
    return list.filter((inv) => {
      const po = state?.poLines.find((p) => p.id === inv.poLineId);
      const gr = po
        ? state?.receiptLines.find((r) => r.poLineId === po.id)
        : undefined;
      const ev = state?.evaluations.find(
        (e) => e.purchaseInvoiceLineId === inv.id
      );
      return [
        inv.id,
        inv.purchaseInvoiceId,
        inv.vendorKey,
        inv.itemKey,
        po?.poRef,
        gr?.receiptRef,
        ev?.status,
        ev?.reasonCode,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [state, normalizedQuery]);

  const filteredProposals = useMemo(() => {
    const list = state?.proposals ?? [];
    if (!normalizedQuery) return list;
    return list.filter((p) => {
      const display = formatApProposalDisplay(
        p,
        state?.invoiceLines ?? [],
        state?.evaluations ?? []
      );
      return [
        p.id,
        p.proposerName,
        p.rationale,
        p.decidedByName,
        p.status,
        display.invoiceNo,
        display.vendorKey,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [state, normalizedQuery]);

  const apView = useMemo(
    () =>
      deriveApActiveInvoiceView(state, filteredInvoiceLines, selectedInvoiceId),
    [state, filteredInvoiceLines, selectedInvoiceId]
  );

  const {
    activeInvoice,
    activeEval,
    poLine,
    receiptLine,
    poAmount,
    netAcceptedQty,
    acceptedAmount,
    activePendingProposal,
    activeApprovedProposal,
    canSubmitRevised,
    revisedPrefill,
    canPropose,
    canApprove,
    approveTarget,
    steps,
  } = apView;

  const handleSubmitRevisedInvoice = async (
    targetInvoice: PurchaseInvoiceLine,
    targetQty: number
  ) => {
    const key = `revise-${targetInvoice.id}`;
    setBusyKey(key);
    setNotice(null);
    try {
      const res = await apiFetch<{
        invoiceLine: PurchaseInvoiceLine;
        evaluation: ApEvaluation;
      }>("/internal/v1/ap/revised-invoice", {
        method: "POST",
        body: JSON.stringify({
          supersedesInvoiceId: targetInvoice.purchaseInvoiceId,
          billedQty: targetQty,
          billedUnitPrice: targetInvoice.billedUnitPrice,
          purchaseInvoiceId: `${targetInvoice.purchaseInvoiceId}-REV1`,
        }),
        demoUser,
        demoEnv,
      });

      setSelectedInvoiceId(res.invoiceLine.id);
      setNotice({
        type: "success",
        title: `Revised Invoice ${res.invoiceLine.purchaseInvoiceId} Submitted`,
        message: `Supersedes ${targetInvoice.purchaseInvoiceId}. 3-Way Evaluation: ${res.evaluation.status} (${formatIdr(res.evaluation.eligibleAmount)} eligible). You can now propose AP Eligibility for Reviewer approval.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission Denied (HTTP 403)"
            : "Failed to submit revised invoice",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleProposeEligibility = async (ev: ApEvaluation) => {
    const key = `propose-${ev.purchaseInvoiceLineId}`;
    setBusyKey(key);
    setNotice(null);
    try {
      const res = await apiFetch<{ proposal: ProposalRecord }>("/internal/v1/proposals", {
        method: "POST",
        body: JSON.stringify({
          type: "AP_ELIGIBILITY",
          targetEntityId: ev.purchaseInvoiceLineId,
          payload: {
            purchaseInvoiceLineId: ev.purchaseInvoiceLineId,
            eligibleAmount: ev.eligibleAmount,
          },
          reason: `Propose AP 3-way eligibility approval for ${ev.purchaseInvoiceLineId} (${ev.billedQty} units, ${formatIdr(ev.eligibleAmount)})`,
        }),
        demoUser,
        demoEnv,
      });

      const actorName =
        authUser?.userName ||
        authUser?.email ||
        res.proposal.proposerName ||
        demoUser;
      setNotice({
        type: "success",
        title: `AP Eligibility Proposal ${res.proposal.id} Submitted`,
        message: `Submitted by ${actorName}. Switch to a Finance Reviewer to approve to ELIGIBLE.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Action Blocked by RBAC (HTTP 403)"
            : "Failed to propose AP eligibility",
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
                ? `Approved AP 3-Way match to ELIGIBLE by ${actorDisplay}`
                : `Rejected AP proposal by ${actorDisplay}`,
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
        title: `Proposal ${res.proposal.id} ${decision === "APPROVE" ? "Approved to ELIGIBLE" : "Rejected"}`,
        message: `Decision recorded by ${deciderName}.`,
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

  const isActiveHold = activeEval?.status === "HOLD";
  const isActiveEligible = activeEval?.status === "ELIGIBLE";

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
            AP 3-Way Match
          </h1>
          <p className="text-[14px] text-muted mt-0.5">
            Release vendor payouts only when the purchase order, goods receipt, and vendor invoice match within policy.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="h-3.5 w-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Filter AP PO, goods receipt, and vendor invoices"
              placeholder="Filter PO, GR, vendor invoice…"
              className="w-full h-9 pl-8 pr-7 rounded-lg border border-line-strong bg-white text-[13px] text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear AP search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
          {activeInvoice && (
            <button
              type="button"
              onClick={() => {
                setRevInvoiceRef(`${activeInvoice.purchaseInvoiceId}-REV`);
                setRevQty(String(activeEval?.acceptedNetQty ?? activeInvoice.billedQty));
                setRevUnitPrice(String(activeInvoice.billedUnitPrice));
                setShowReviseSheet(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
            >
              <Plus className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
              Revise invoice
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadState()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-muted ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* Slide-over Sheet: Dynamic Revised Vendor Invoice */}
      <Sheet
        open={showReviseSheet}
        onClose={() => setShowReviseSheet(false)}
        title="Submit revised vendor invoice"
        description={
          activeInvoice
            ? `Supersedes ${activeInvoice.purchaseInvoiceId} on PO line ${activeInvoice.poLineId}.`
            : "Submit a revised vendor invoice line for 3-way matching."
        }
      >
        {activeInvoice && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const qtyNum = Number(revQty);
              const priceClean = revUnitPrice.replace(/[^\d]/g, "");
              if (!revInvoiceRef.trim() || !Number.isInteger(qtyNum) || qtyNum <= 0 || !priceClean) {
                return;
              }
              setBusyKey("revise-sheet");
              setNotice(null);
              try {
                const billedAmt = (BigInt(qtyNum) * BigInt(priceClean)).toString();
                const csvText = `purchase_invoice_id,vendor_key,po_line_id,item_key,billed_qty,unit,billed_unit_price,billed_amount,currency,tax_basis,supersedes_invoice_id\n${revInvoiceRef.trim()},${activeInvoice.vendorKey},${activeInvoice.poLineId},${activeInvoice.itemKey},${qtyNum},${activeInvoice.unit},${priceClean},${billedAmt},IDR,${activeInvoice.taxBasis || "EXCLUSIVE"},${activeInvoice.purchaseInvoiceId}`;
                await uploadDatasetCsv(
                  {
                    dataset: "PURCHASE_INVOICE",
                    csvText,
                    sourceNamespace: "ap-manual-ui",
                    batchMode: "STRICT",
                  },
                  { demoUser, demoEnv }
                );
                setShowReviseSheet(false);
                setNotice({
                  type: "success",
                  title: "Revised vendor invoice committed",
                  message: `${revInvoiceRef.trim()} (${qtyNum} ${activeInvoice.unit} × ${formatIdr(priceClean)} = ${formatIdr(billedAmt)}) ready for 3-way check.`,
                });
                await loadState();
              } catch (err) {
                setNotice({
                  type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
                  title: "Could not submit revised invoice",
                  message: err instanceof Error ? err.message : "Unknown error",
                });
              } finally {
                setBusyKey(null);
              }
            }}
            className="flex flex-col h-full"
          >
            <div className="p-6 space-y-4 flex-1">
              <div className="rounded-xl border border-line bg-subtle/60 p-3.5 text-[12.5px] space-y-1">
                <div className="text-muted">
                  Vendor: <span className="font-mono text-ink">{activeInvoice.vendorKey}</span>
                </div>
                <div className="text-muted">
                  Item: <span className="font-mono text-ink">{activeInvoice.itemKey}</span> ({activeInvoice.unit})
                </div>
                {activeEval && (
                  <div className="text-muted">
                    Accepted goods receipt:{" "}
                    <span className="font-mono font-medium text-good">
                      {activeEval.acceptedNetQty} {activeInvoice.unit}
                    </span>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="ap-rev-ref" className="block text-[13px] font-medium text-ink mb-1">
                  Revised invoice number
                </label>
                <input
                  id="ap-rev-ref"
                  type="text"
                  required
                  value={revInvoiceRef}
                  onChange={(e) => setRevInvoiceRef(e.target.value)}
                  className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ap-rev-qty" className="block text-[13px] font-medium text-ink mb-1">
                    Billed quantity ({activeInvoice.unit})
                  </label>
                  <input
                    id="ap-rev-qty"
                    type="number"
                    min={1}
                    required
                    value={revQty}
                    onChange={(e) => setRevQty(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                  />
                </div>
                <div>
                  <label htmlFor="ap-rev-price" className="block text-[13px] font-medium text-ink mb-1">
                    Unit price (IDR)
                  </label>
                  <input
                    id="ap-rev-price"
                    type="text"
                    inputMode="numeric"
                    required
                    value={revUnitPrice}
                    onChange={(e) => setRevUnitPrice(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                  />
                </div>
              </div>
            </div>

            <div className="px-6 py-4 border-t border-line bg-subtle/50 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowReviseSheet(false)}
                className="h-9 px-3.5 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyKey === "revise-sheet"}
                className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
              >
                {busyKey === "revise-sheet" ? "Submitting…" : "Commit revised invoice"}
              </button>
            </div>
          </form>
        )}
      </Sheet>

      {loading && !state ? (
        <div className="space-y-6">
          <KpiStripSkeleton cols={3} />
          <TableCardSkeleton rows={4} cols={5} />
        </div>
      ) : !loading &&
        state &&
        state.poLines.length === 0 &&
        state.invoiceLines.length === 0 ? (
        <section className="rounded-2xl border border-line bg-white px-6 py-12 flex flex-col items-center text-center">
          <div className="h-11 w-11 rounded-2xl bg-accent-soft text-accent flex items-center justify-center mb-4">
            <FileSpreadsheet className="h-5 w-5" />
          </div>
          <h2 className="text-[15px] font-medium text-ink">
            No AP records yet
          </h2>
          <p className="text-[14px] text-muted mt-1.5 max-w-md leading-relaxed">
            No AP records yet — Import Purchase Orders, Goods Receipts, and
            Vendor Invoices via Ingestion or Open API to run 3-way matching
          </p>
          <Link
            href="/ingestion"
            className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors"
          >
            Go to Ingestion
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </section>
      ) : (
        <>
          {/* Live Dynamic AP 3-Way Flow Bar */}
          <ReconcileFlowBar
            steps={[
              {
                id: "ap-docs",
                stepNumber: 1,
                label: "PO & Goods Receipt",
                metric: `${state?.poLines.length ?? 0} PO`,
                detail: `${state?.receiptLines.length ?? 0} receipts · ${state?.invoiceLines.length ?? 0} invoices`,
                state: (state?.poLines.length ?? 0) > 0 ? "done" : "active",
                onClick: () => setActiveTab("match"),
              },
              {
                id: "ap-check",
                stepNumber: 2,
                label: "3-Way Verification",
                metric: `${(state?.evaluations ?? []).filter((e) => e.status === "HOLD").length} hold`,
                detail: `${(state?.evaluations ?? []).filter((e) => e.status === "ELIGIBLE").length} eligible for payout`,
                state: (state?.evaluations ?? []).some((e) => e.status === "HOLD")
                  ? "attention"
                  : "done",
                onClick: () => setActiveTab("match"),
              },
              {
                id: "ap-review",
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
                id: "ap-approved",
                stepNumber: 4,
                label: "Approved payouts",
                metric: `${(state?.proposals ?? []).filter((p) => p.status === "APPROVED").length}`,
                detail: "Released to payout queue",
                state: (state?.proposals ?? []).some((p) => p.status === "APPROVED")
                  ? "done"
                  : "idle",
                onClick: () => setActiveTab("proposals"),
              },
            ]}
          />

          {/* Underline Tabs matching AR / PG / Contracts */}
          <div className="border-b border-line flex items-center gap-6">
            {(
              [
                { id: "match", label: "3-Way Match", count: filteredInvoiceLines.length },
                { id: "proposals", label: "Proposals", count: filteredProposals.length },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`pb-3 text-[14px] inline-flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap -mb-px ${
                    active
                      ? "border-accent text-ink font-medium"
                      : "border-transparent text-muted hover:text-ink font-medium"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`text-[12px] font-mono px-2 py-0.5 rounded-full ${
                      active ? "bg-accent-soft text-accent" : "bg-sunken text-body"
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          {activeTab === "match" && (
          <>
          {/* Prominent HOLD Error Strip (scoped to activeInvoice) */}
          {activeInvoice && activeEval && isActiveHold && !activeApprovedProposal && (
        <div className="rounded-2xl border border-bad-line bg-bad-soft px-4 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <AlertCircle className="h-5 w-5 text-bad shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-[14px] font-medium text-bad">
                <span className="font-mono">
                  {activeInvoice.purchaseInvoiceId}
                </span>{" "}
                is on hold ·{" "}
                <span className="font-mono">{formatIdr(activeEval.excessAmount)}</span>{" "}
                billed above accepted goods ({formatEnumLabel(activeEval.reasonCode ?? "AP_QTY_EXCESS")})
              </div>
              <p className="text-[13px] text-bad mt-0.5 leading-relaxed">
                Vendor billed {activeEval.billedQty} {activeInvoice.unit}, but only{" "}
                {activeEval.acceptedNetQty} {activeInvoice.unit} were accepted
                {receiptLine && receiptLine.returnedQty > 0
                  ? ` after ${receiptLine.returnedQty} were returned`
                  : ""}
                .{" "}
                <span className="font-mono font-medium">
                  {formatIdr(activeEval.eligibleAmount)}
                </span>{" "}
                is payable once a revised invoice arrives.
              </p>
            </div>
          </div>

          {canSubmitRevised && revisedPrefill && (
            <button
              type="button"
              onClick={() =>
                void handleSubmitRevisedInvoice(
                  activeInvoice,
                  revisedPrefill.netAvailableQty
                )
              }
              disabled={busyKey === `revise-${activeInvoice.id}`}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50 shrink-0 transition-colors"
            >
              {busyKey === `revise-${activeInvoice.id}`
                ? "Submitting…"
                : `Submit revised (${revisedPrefill.netAvailableQty} ${revisedPrefill.unit})`}
            </button>
          )}
        </div>
      )}

      {/* Invoice Selector if multiple invoices exist */}
      {state && filteredInvoiceLines.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium text-muted">Comparing invoice:</span>
          {filteredInvoiceLines.map((inv) => {
            const ev = state.evaluations.find((e) => e.purchaseInvoiceLineId === inv.id);
            const selected = activeInvoice?.id === inv.id;
            return (
              <button
                key={inv.id}
                type="button"
                onClick={() => setSelectedInvoiceId(inv.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[13px] font-mono transition-colors ${
                  selected
                    ? "border-accent bg-accent-soft text-accent font-medium"
                    : "border-line bg-white text-body hover:bg-subtle"
                }`}
              >
                {inv.purchaseInvoiceId}
                {ev && (
                  <span
                    className={`text-[11px] font-sans font-medium px-2 py-0.5 rounded-full ${
                      ev.status === "HOLD"
                        ? "bg-bad-soft text-bad"
                        : ev.status === "ELIGIBLE"
                        ? "bg-good-soft text-good"
                        : "bg-warn-soft text-warn"
                    }`}
                  >
                    {formatEnumLabel(ev.status)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* 3-Column Comparison Card */}
      <section className="rounded-2xl border border-line bg-white overflow-hidden">
        {loading && !state ? (
          <div className="p-8 text-center text-[13px] text-muted">
            Loading 3-way comparison…
          </div>
        ) : normalizedQuery && filteredInvoiceLines.length === 0 ? (
          <div className="p-8 text-center text-[13px] text-muted">
            No AP PO, goods receipt, or vendor invoice matching &ldquo;{searchQuery}&rdquo;.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-subtle">
                  <th className="py-3.5 px-5 w-44 text-[12px] font-medium text-muted">
                    Compare
                  </th>
                  <th className="py-3.5 px-5 border-l border-line">
                    <div className="text-[11px] font-medium text-muted">
                      1 · Purchase order
                    </div>
                    <div className="font-mono text-[14px] font-medium text-ink mt-0.5">
                      {poLine?.poRef ?? "—"}
                    </div>
                  </th>
                  <th className="py-3.5 px-5 border-l border-line">
                    <div className="text-[11px] font-medium text-muted">
                      2 · Goods receipt
                    </div>
                    <div className="font-mono text-[14px] font-medium text-ink mt-0.5">
                      {receiptLine?.receiptRef ?? "—"}
                    </div>
                  </th>
                  <th className="py-3.5 px-5 border-l border-line">
                    <div className="text-[11px] font-medium text-muted">
                      3 · Vendor invoice
                    </div>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="font-mono text-[14px] font-medium text-ink">
                        {activeInvoice?.purchaseInvoiceId ?? "—"}
                      </span>
                      {activeInvoice?.supersedesInvoiceId && (
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-accent-soft text-accent">
                          supersedes {activeInvoice.supersedesInvoiceId}
                        </span>
                      )}
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[13px]">
                {/* Status */}
                <tr>
                  <td className="py-3 px-5 text-muted font-medium">Status</td>
                  <td className="py-3 px-5 border-l border-line">
                    <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-good-soft text-good">
                      Approved
                    </span>
                  </td>
                  <td className="py-3 px-5 border-l border-line">
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium ${
                        receiptLine?.approved
                          ? "bg-good-soft text-good"
                          : "bg-warn-soft text-warn"
                      }`}
                    >
                      {receiptLine?.approved ? "Approved" : "Pending"}
                    </span>
                  </td>
                  <td className="py-3 px-5 border-l border-line">
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium ${
                        isActiveHold
                          ? "bg-bad-soft text-bad"
                          : isActiveEligible
                          ? "bg-good-soft text-good"
                          : "bg-warn-soft text-warn"
                      }`}
                    >
                      {isActiveHold
                        ? "Hold"
                        : isActiveEligible
                        ? "Eligible"
                        : activeEval?.status ?? "Pending"}
                    </span>
                  </td>
                </tr>

                {/* Vendor */}
                <tr>
                  <td className="py-3 px-5 text-muted font-medium">Vendor</td>
                  <td className="py-3 px-5 border-l border-line font-mono text-ink">
                    {poLine?.vendorKey ?? "—"}
                  </td>
                  <td className="py-3 px-5 border-l border-line font-mono text-ink">
                    {poLine?.vendorKey ?? "—"}
                  </td>
                  <td className="py-3 px-5 border-l border-line font-mono text-ink">
                    {activeInvoice?.vendorKey ?? "—"}
                  </td>
                </tr>

                {/* Item */}
                <tr>
                  <td className="py-3 px-5 text-muted font-medium">Item</td>
                  <td className="py-3 px-5 border-l border-line text-ink">
                    {poLine?.itemKey ?? "—"}
                  </td>
                  <td className="py-3 px-5 border-l border-line text-ink">
                    {poLine?.itemKey ?? "—"}
                  </td>
                  <td className="py-3 px-5 border-l border-line text-ink">
                    {activeInvoice?.itemKey ?? "—"}
                  </td>
                </tr>

                {/* Quantity */}
                <tr>
                  <td className="py-3 px-5 text-muted font-medium">Quantity</td>
                  <td className="py-3 px-5 border-l border-line text-ink">
                    {poLine ? `${poLine.orderedQty} ${poLine.unit} ordered` : "—"}
                  </td>
                  <td className="py-3 px-5 border-l border-line text-ink">
                    {receiptLine
                      ? `${netAcceptedQty} ${receiptLine.unit} accepted · ${receiptLine.acceptedQty} received, ${receiptLine.returnedQty} returned`
                      : "—"}
                  </td>
                  <td
                    className={`py-3 px-5 border-l border-line ${
                      isActiveHold ? "bg-bad-soft text-bad font-medium" : "text-ink"
                    }`}
                  >
                    {activeInvoice ? (
                      <span className="inline-flex items-center gap-1.5">
                        {isActiveHold && <AlertCircle className="h-3.5 w-3.5 shrink-0" />}
                        {activeInvoice.billedQty} {activeInvoice.unit} billed
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>

                {/* Unit Price */}
                <tr>
                  <td className="py-3 px-5 text-muted font-medium">Unit price</td>
                  <td className="py-3 px-5 border-l border-line font-mono text-ink">
                    {poLine ? formatIdr(poLine.unitPrice) : "—"}
                  </td>
                  <td className="py-3 px-5 border-l border-line text-muted">—</td>
                  <td className="py-3 px-5 border-l border-line font-mono text-ink">
                    {activeInvoice ? formatIdr(activeInvoice.billedUnitPrice) : "—"}
                  </td>
                </tr>

                {/* Amount */}
                <tr>
                  <td className="py-3 px-5 text-muted font-medium">Amount</td>
                  <td className="py-3 px-5 border-l border-line font-mono font-medium text-ink">
                    {formatIdr(poAmount)}
                  </td>
                  <td className="py-3 px-5 border-l border-line text-ink">
                    <span className="font-mono font-medium">{formatIdr(acceptedAmount)}</span>{" "}
                    <span className="text-muted">accepted value</span>
                  </td>
                  <td
                    className={`py-3 px-5 border-l border-line font-mono font-medium ${
                      isActiveHold ? "bg-bad-soft text-bad" : "text-ink"
                    }`}
                  >
                    {activeInvoice ? (
                      <span className="inline-flex items-center gap-1.5">
                        {isActiveHold && <AlertCircle className="h-3.5 w-3.5 shrink-0" />}
                        {formatIdr(activeInvoice.billedAmount)}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>

                {/* Tax Basis */}
                <tr>
                  <td className="py-3 px-5 text-muted font-medium">Tax basis</td>
                  <td className="py-3 px-5 border-l border-line text-ink">
                    {poLine?.taxBasis ?? "—"}
                  </td>
                  <td className="py-3 px-5 border-l border-line text-muted">—</td>
                  <td className="py-3 px-5 border-l border-line text-ink">
                    {activeInvoice?.taxBasis ?? "—"}
                  </td>
                </tr>

                {/* Currency */}
                <tr>
                  <td className="py-3 px-5 text-muted font-medium">Currency</td>
                  <td className="py-3 px-5 border-l border-line font-mono text-ink">
                    {poLine?.currency ?? "—"}
                  </td>
                  <td className="py-3 px-5 border-l border-line text-muted">—</td>
                  <td className="py-3 px-5 border-l border-line font-mono text-ink">
                    {activeInvoice?.currency ?? "—"}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Path to Payout (3-Step Stepper — per activeInvoice) */}
      <section className="space-y-3">
        <div>
          <h2 className="text-sm font-medium text-ink">
            Path to payout
            {activeInvoice ? (
              <span className="font-mono font-normal text-muted ml-2">
                · {activeInvoice.purchaseInvoiceId}
              </span>
            ) : null}
          </h2>
          <p className="text-[13px] text-muted">
            Per-invoice progress · maker-checker enforced
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* Step 1: PO & Goods Receipt */}
          <div
            className={`rounded-2xl border p-4 bg-white flex items-start justify-between gap-3 ${
              steps[0].state === "ACTIVE"
                ? "border-accent ring-1 ring-accent/20"
                : "border-line"
            }`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`h-6 w-6 rounded-full flex items-center justify-center text-[13px] font-medium shrink-0 mt-0.5 ${
                  steps[0].state === "DONE"
                    ? "bg-good-soft text-good"
                    : "bg-accent text-white"
                }`}
              >
                {steps[0].state === "DONE" ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : (
                  "1"
                )}
              </div>
              <div>
                <div className="text-[13px] font-medium text-ink">
                  {steps[0].title}
                </div>
                <div className="text-[12px] text-muted mt-0.5">
                  {steps[0].detail}
                </div>
              </div>
            </div>
          </div>

          {/* Step 2: 3-Way Match & Proposal */}
          <div
            className={`rounded-2xl border p-4 bg-white flex items-start justify-between gap-3 ${
              steps[1].state === "HOLD"
                ? "border-bad-line ring-1 ring-bad/15"
                : steps[1].state === "ACTIVE"
                ? "border-accent ring-1 ring-accent/20"
                : "border-line"
            }`}
          >
            <div className="flex items-start gap-3 min-w-0">
              <div
                className={`h-6 w-6 rounded-full flex items-center justify-center text-[13px] font-medium shrink-0 mt-0.5 ${
                  steps[1].state === "DONE"
                    ? "bg-good-soft text-good"
                    : steps[1].state === "HOLD"
                    ? "bg-bad-soft text-bad"
                    : steps[1].state === "ACTIVE"
                    ? "bg-accent text-white"
                    : "bg-sunken text-body"
                }`}
              >
                {steps[1].state === "DONE" ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : steps[1].state === "HOLD" ? (
                  <AlertCircle className="h-4 w-4" />
                ) : (
                  "2"
                )}
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-ink">
                  {steps[1].title}
                </div>
                <div className="text-[12px] text-muted mt-0.5">
                  {steps[1].detail}
                </div>
              </div>
            </div>
            {canSubmitRevised && activeInvoice && revisedPrefill ? (
              <button
                type="button"
                onClick={() =>
                  void handleSubmitRevisedInvoice(
                    activeInvoice,
                    revisedPrefill.netAvailableQty
                  )
                }
                disabled={busyKey === `revise-${activeInvoice.id}`}
                className="px-2.5 py-1 rounded-md bg-accent-soft text-accent hover:bg-accent-line/40 text-[12px] font-medium shrink-0 disabled:opacity-50"
              >
                {busyKey === `revise-${activeInvoice.id}`
                  ? "Submitting…"
                  : "Submit revised"}
              </button>
            ) : canPropose && activeEval ? (
              <button
                type="button"
                onClick={() => void handleProposeEligibility(activeEval)}
                disabled={busyKey === `propose-${activeEval.purchaseInvoiceLineId}`}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-accent hover:bg-accent-hover text-white text-[12px] font-medium shrink-0 disabled:opacity-50"
              >
                <Send className="h-3 w-3" />
                {busyKey === `propose-${activeEval.purchaseInvoiceLineId}`
                  ? "Proposing…"
                  : "Propose"}
              </button>
            ) : null}
          </div>

          {/* Step 3: Reviewer Approves Payout */}
          <div
            className={`rounded-2xl border p-4 bg-white flex flex-col justify-between gap-2.5 ${
              steps[2].state === "ACTIVE"
                ? "border-accent ring-1 ring-accent/20"
                : "border-line"
            }`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`h-6 w-6 rounded-full flex items-center justify-center text-[13px] font-medium shrink-0 mt-0.5 ${
                  steps[2].state === "DONE"
                    ? "bg-good-soft text-good"
                    : steps[2].state === "ACTIVE"
                    ? "bg-accent text-white"
                    : "bg-sunken text-body"
                }`}
              >
                {steps[2].state === "DONE" ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : (
                  "3"
                )}
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-ink">
                  {steps[2].title}
                </div>
                <div className="text-[12px] text-muted mt-0.5">
                  {steps[2].detail}
                </div>
              </div>
            </div>
            {canApprove && activePendingProposal && approveTarget && (
              <button
                type="button"
                onClick={() =>
                  void handleDecision(activePendingProposal.id, "APPROVE")
                }
                disabled={busyKey === `APPROVE-${activePendingProposal.id}`}
                className="w-full px-2.5 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-white text-[12px] font-medium disabled:opacity-50 text-center"
              >
                {busyKey === `APPROVE-${activePendingProposal.id}`
                  ? "Approving…"
                  : approveTarget.approveButtonLabel}
              </button>
            )}
          </div>
        </div>
      </section>
          </>
          )}

      {/* AP Proposals Table (Proposals Tab) */}
      {activeTab === "proposals" && state && (
        filteredProposals.length === 0 ? (
          <section className="rounded-2xl border border-line bg-white px-6 py-10 text-center text-[13.5px] text-muted">
            No AP eligibility proposals yet. Select an eligible vendor invoice on the 3-Way Match tab to submit a proposal.
          </section>
        ) : (
        <section className="rounded-2xl border border-line bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-line bg-subtle flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13px] font-medium text-muted">
              AP Eligibility Proposals ({filteredProposals.length})
            </h3>
            <span className="text-[13px] text-muted">
              Switch to a Finance Reviewer to approve to ELIGIBLE
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line text-[12px] font-medium text-muted">
                  <th className="py-2.5 px-4">Proposal ID</th>
                  <th className="py-2.5 px-4">Invoice / Vendor</th>
                  <th className="py-2.5 px-4 text-right">Amount</th>
                  <th className="py-2.5 px-4">Proposer</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[13px]">
                {filteredProposals.map((prop) => {
                  const isPending = isPendingProposalStatus(prop.status);
                  const display = formatApProposalDisplay(
                    prop,
                    state.invoiceLines,
                    state.evaluations
                  );
                  const isForActive =
                    activeInvoice &&
                    display.purchaseInvoiceLineId === activeInvoice.id;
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
                        isForActive
                          ? "bg-accent-soft/40"
                          : isPending
                          ? "surface-proposed"
                          : "hover:bg-subtle"
                      }`}
                    >
                      <td className="py-3 px-4 font-mono font-medium text-ink">
                        {prop.id}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-mono font-medium text-ink">
                          {display.invoiceNo}
                        </div>
                        <div className="text-[12px] font-mono text-muted mt-0.5">
                          {display.vendorKey}
                        </div>
                        {prop.rationale && (
                          <div className="text-[12px] text-muted mt-1 max-w-xs">
                            {prop.rationale}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-medium text-ink whitespace-nowrap">
                        {display.formattedAmount}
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
                              Approve {display.invoiceNo} ({display.formattedAmount})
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
                })}
              </tbody>
            </table>
          </div>
        </section>
        )
      )}
        </>
      )}
    </div>
  );
}
