"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  CheckCircle2,
  FileText,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  ApiError,
  apiFetch,
  formatEnumLabel,
  formatIdr,
  type CaseItem,
  type CasesResponse,
  type DomainKind,
  type ProposalRecord,
} from "@/lib/api";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { KpiStripSkeleton, SplitWorkbenchSkeleton } from "@/components/Skeleton";

function getDomainHref(domain: string): string {
  switch (domain.toUpperCase()) {
    case "AR":
      return "/ar";
    case "AP":
      return "/ap";
    case "PG":
      return "/pg";
    case "CR":
      return "/contracts";
    default:
      return "/";
  }
}

function getPlaybook(reasonCode: string): {
  title: string;
  steps: string[];
  quickNotes: string[];
} {
  switch (reasonCode) {
    case "AR_SUGGESTED_PPH23":
      return {
        title: "PPh 23 Withholding Verification Playbook",
        steps: [
          "Request Bukti Potong PPh 23 (2%) from customer tax/finance team.",
          "Verify NPWP, invoice reference, and exact 2% withholding amount.",
          "Record Bukti Potong reference below, then submit resolution for Reviewer approval.",
        ],
        quickNotes: [
          "Bukti Potong PPh 23 #BP-2026-00412 received and verified (2% = Rp200.000).",
          "Follow-up sent to PT Jasa B tax team; awaiting Bukti Potong PDF.",
        ],
      };
    case "AP_QTY_EXCESS":
      return {
        title: "AP Short Shipment / Overbilling Playbook",
        steps: [
          "Confirm approved Goods Receipt net quantity after return/reject notes.",
          "Request revised vendor invoice matching accepted net quantity (supersedes held invoice).",
          "Submit revised invoice in AP 3-Way Match and route to Reviewer for ELIGIBLE approval.",
        ],
        quickNotes: [
          "Warehouse confirmed SJ-2026-088-REV1: 5 dus returned damaged, 45 dus accepted.",
          "Vendor notified to issue revised invoice PINV-VENDOR-001-REV1 for Rp9.000.000.",
        ],
      };
    case "PG_NET_VARIANCE":
      return {
        title: "Gateway Settlement Residual Playbook",
        steps: [
          "Cross-check gateway payout report against bank credit statement.",
          "Verify whether residual is an undocumented adjustment or rolling reserve (never infer fee).",
          "Attach gateway support ticket or settlement addendum before proposing resolution.",
        ],
        quickNotes: [
          "Gateway support ticket #GW-8821 opened for Rp10.000 payout variance.",
          "Confirmed undocumented bank transfer deduction; evidence attached.",
        ],
      };
    default:
      return {
        title: "Deterministic Investigation Playbook",
        steps: [
          "Inspect source document lineage and verify exact integer IDR figures.",
          "Attach supporting evidence reference or counterparty clarification below.",
          "Propose resolution so an independent Reviewer can approve the final state.",
        ],
        quickNotes: [
          "Source evidence reviewed and cross-checked with finance ledger.",
          "Counterparty clarification received; ready for Reviewer approval.",
        ],
      };
  }
}

type FilterKey =
  | "ALL"
  | "OPEN"
  | "IN_REVIEW"
  | "RESOLUTION_SUBMITTED"
  | "RESOLVED";

const FILTER_TABS: Array<{ key: FilterKey; label: string }> = [
  { key: "ALL", label: "All" },
  { key: "OPEN", label: "Open" },
  { key: "IN_REVIEW", label: "In review" },
  { key: "RESOLUTION_SUBMITTED", label: "Submitted" },
  { key: "RESOLVED", label: "Resolved" },
];

const COMPOSER_ACTIONS: Array<{ value: string; label: string }> = [
  { value: "ADD_NOTE", label: "Note" },
  { value: "ATTACH_EVIDENCE", label: "Evidence" },
  { value: "START_REVIEW", label: "Start review" },
];

function formatShortDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
  }).format(d);
}

function formatActivityTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const datePart = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
  }).format(d);
  const timePart = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
  return `${datePart}, ${timePart} WIB`;
}

function statusPill(status: string): { label: string; cls: string } {
  switch (status) {
    case "RESOLVED":
      return { label: "Resolved", cls: "bg-good-soft text-good" };
    case "RESOLUTION_SUBMITTED":
      return { label: "Submitted", cls: "bg-accent-soft text-accent" };
    case "IN_REVIEW":
      return { label: "In review", cls: "bg-warn-soft text-warn" };
    default:
      return { label: "Open", cls: "bg-warn-soft text-warn" };
  }
}

export default function ExceptionsPage() {
  const { demoUser, demoEnv, authUser, contextVersion } = useDemoContext();
  const [cases, setCases] = useState<CaseItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterKey>("OPEN");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [eventAction, setEventAction] = useState("ADD_NOTE");
  const [eventNote, setEventNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<BannerNotice | null>(null);

  const loadCases = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<CasesResponse>("/internal/v1/cases", {
        demoUser,
        demoEnv,
      });
      const list = res.cases ?? [];
      setCases(list);
      if (list.length > 0 && !selectedId) {
        setSelectedId(list[0].id);
      }
      // If OPEN has 0 items on initial load, default to ALL so list isn't empty
      if (list.length > 0 && !list.some((c) => c.status === "OPEN")) {
        setFilter((prev) => (prev === "OPEN" ? "ALL" : prev));
      }
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to load exception cases",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setLoading(false);
    }
  }, [demoUser, demoEnv, selectedId]);

  useEffect(() => {
    void loadCases();
  }, [loadCases, contextVersion]);

  const [domainFilter, setDomainFilter] = useState<DomainKind | "ALL">("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const qParam = params.get("q");
    if (qParam) {
      setSearchQuery(qParam);
    }
  }, []);

  const counts = useMemo(() => {
    const map: Record<FilterKey, number> = {
      ALL: cases.length,
      OPEN: 0,
      IN_REVIEW: 0,
      RESOLUTION_SUBMITTED: 0,
      RESOLVED: 0,
    };
    for (const c of cases) {
      if (c.status in map) {
        map[c.status as FilterKey] += 1;
      }
    }
    return map;
  }, [cases]);

  const domainCounts = useMemo(() => {
    const d: Record<string, number> = { AR: 0, AP: 0, PG: 0, CR: 0 };
    for (const c of cases) {
      if (c.domain in d) d[c.domain] += 1;
    }
    return d;
  }, [cases]);

  const filteredCases = useMemo(() => {
    return cases.filter((c) => {
      if (filter !== "ALL" && c.status !== filter) return false;
      if (domainFilter !== "ALL" && c.domain !== domainFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${c.id} ${c.title ?? ""} ${c.reasonCode} ${c.domain} ${c.description ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [cases, filter, domainFilter, searchQuery]);

  const selectedCase =
    filteredCases.find((c) => c.id === selectedId) ?? filteredCases[0] ?? null;

  const recordEvent = async (action: string, note: string) => {
    if (!selectedCase) return;
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch<{ case: CaseItem }>(
        `/internal/v1/cases/${selectedCase.id}/events`,
        {
          method: "POST",
          body: JSON.stringify({ action, note }),
          demoUser,
          demoEnv,
        }
      );
      setEventNote("");
      const actorName = authUser?.userName || authUser?.email || demoUser;
      setNotice({
        type: "success",
        title: `Case ${selectedCase.id} updated`,
        message: `${formatEnumLabel(action)} recorded by ${actorName}.`,
      });
      await loadCases();
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission denied (HTTP 403)"
            : "Failed to record event",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAddEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCase || !eventNote.trim()) return;
    await recordEvent(eventAction, eventNote.trim());
  };

  const handleStartReviewQuick = async () => {
    if (!selectedCase) return;
    const actorName = authUser?.userName || authUser?.email || demoUser;
    await recordEvent(
      "START_REVIEW",
      eventNote.trim() || `Review started by ${actorName}`
    );
  };

  const handleProposeResolution = async (targetCase: CaseItem) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ proposal: ProposalRecord }>(
        "/internal/v1/proposals",
        {
          method: "POST",
          body: JSON.stringify({
            type: "CASE_RESOLUTION",
            targetEntityId: targetCase.id,
            payload: {
              caseId: targetCase.id,
              resolutionNote:
                eventNote.trim() ||
                "Evidence verified; proposing case resolution",
            },
            reason: `Propose resolution for exception case ${targetCase.id} (${targetCase.reasonCode})`,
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
        title: `Resolution proposal ${res.proposal.id} submitted`,
        message: `Submitted by ${actorName}. Switch to a Finance Reviewer to approve.`,
      });
      await loadCases();
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission denied (HTTP 403)"
            : "Failed to propose resolution",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
            Exceptions
          </h1>
          <p className="text-[14px] text-muted mt-0.5">
            Investigation cases across AR, AP, PG and CR
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadCases()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-line-strong bg-white text-[14px] font-medium text-ink hover:bg-subtle disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-muted ${loading ? "animate-spin" : ""}`}
          />
          Refresh
        </button>
      </div>

      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {loading && cases.length === 0 ? (
        <div className="space-y-5">
          <KpiStripSkeleton cols={4} />
          <SplitWorkbenchSkeleton />
        </div>
      ) : (
        <>
          {/* KPI Summary Strip */}
          <div className="rounded-2xl border border-line bg-white grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-line">
        <div className="p-4">
          <div className="text-[12px] font-medium text-muted">Open queue</div>
          <div className="text-[26px] leading-tight font-medium text-warn font-mono tracking-[-0.025em] mt-1">
            {counts.OPEN}
          </div>
          <div className="text-[12px] text-muted mt-0.5">
            Awaiting analyst investigation
          </div>
        </div>
        <div className="p-4">
          <div className="text-[12px] font-medium text-muted">
            In review / Submitted
          </div>
          <div className="text-[26px] leading-tight font-medium text-accent font-mono tracking-[-0.025em] mt-1">
            {counts.IN_REVIEW + counts.RESOLUTION_SUBMITTED}
          </div>
          <div className="text-[12px] text-muted mt-0.5">
            Active investigation or awaiting Reviewer
          </div>
        </div>
        <div className="p-4">
          <div className="text-[12px] font-medium text-muted">Resolved</div>
          <div className="text-[26px] leading-tight font-medium text-good font-mono tracking-[-0.025em] mt-1">
            {counts.RESOLVED}
          </div>
          <div className="text-[12px] text-muted mt-0.5">
            Closed with evidence &amp; approval
          </div>
        </div>
        <div className="p-4">
          <div className="text-[12px] font-medium text-muted">
            By reconciliation domain
          </div>
          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            {(["AR", "AP", "PG", "CR"] as const).map((d) => (
              <span
                key={d}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sunken text-[12px] font-mono font-medium text-ink"
              >
                {d} <span className="text-muted">{domainCounts[d]}</span>
              </span>
            ))}
          </div>
          <div className="text-[12px] text-muted mt-1.5">
            Strictly segregated ledgers
          </div>
        </div>
      </div>

      {/* Filter Pills + Domain Filter + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 bg-sunken p-1 rounded-lg">
          {FILTER_TABS.map((tab) => {
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilter(tab.key)}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-[13px] transition-colors ${
                  active
                    ? "bg-white text-ink font-medium shadow-sm"
                    : "text-muted font-medium hover:text-ink"
                }`}
              >
                <span>{tab.label}</span>
                <span className="font-mono text-[12px] text-muted">
                  {counts[tab.key]}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <select
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value as DomainKind | "ALL")}
            className="h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-medium text-ink focus:outline-none focus:border-accent cursor-pointer"
          >
            <option value="ALL">All domains</option>
            <option value="AR">AR</option>
            <option value="AP">AP</option>
            <option value="PG">PG</option>
            <option value="CR">CR</option>
          </select>

          <div className="relative">
            <Search className="h-3.5 w-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search exception cases"
              placeholder="Search case or reason..."
              className="h-9 w-52 pl-8 pr-3 rounded-lg border border-line-strong bg-white text-[13px] text-ink placeholder:text-muted focus:outline-none focus:border-accent"
            />
          </div>
        </div>
      </div>

      {/* 2-Pane Bordered Master-Detail Container */}
      <div className="rounded-2xl border border-line bg-white overflow-hidden grid grid-cols-1 xl:grid-cols-12 min-h-[540px]">
        {/* Left Pane: Case List */}
        <div className="xl:col-span-4 border-b xl:border-b-0 xl:border-r border-line divide-y divide-line overflow-y-auto max-h-[640px]">
          {loading && cases.length === 0 ? (
            <div className="p-6 text-[14px] text-muted">
              Loading exception cases...
            </div>
          ) : filteredCases.length === 0 ? (
            <div className="p-6 text-[14px] text-muted">
              No cases in this status.
            </div>
          ) : (
            filteredCases.map((c) => {
              const active = selectedCase?.id === c.id;
              const pill = statusPill(c.status);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedId(c.id)}
                  className={`w-full text-left p-4 transition-colors border-l-2 ${
                    active
                      ? "bg-accent-soft/60 border-l-accent"
                      : "bg-white border-l-transparent hover:bg-subtle"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-mono text-[13px] font-medium text-muted truncate">
                        {c.id}
                      </span>
                      <span className="text-[11px] font-mono font-medium px-2 py-0.5 rounded-full bg-sunken text-body">
                        {c.domain}
                      </span>
                    </div>
                    <span
                      className={`shrink-0 text-[12px] font-medium px-2 py-0.5 rounded-full ${pill.cls}`}
                    >
                      {pill.label}
                    </span>
                  </div>

                  <div className="text-[14px] font-medium text-ink mt-1.5 leading-snug">
                    {c.title ?? c.summary ?? c.reasonCode}
                  </div>

                  <div className="text-[12px] font-mono text-muted mt-1 truncate">
                    {formatEnumLabel(c.reasonCode)}
                    {c.amountIdr ? ` · ${formatIdr(c.amountIdr)}` : ""}
                    {c.createdAt ? ` · opened ${formatShortDate(c.createdAt)}` : ""}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Right Pane: Case Detail + Activity + Composer */}
        <div className="xl:col-span-8 p-6 flex flex-col justify-between gap-6">
          {!selectedCase ? (
            <div className="m-auto text-center text-[14px] text-muted">
              Select a case on the left to inspect its activity timeline.
            </div>
          ) : (
            <>
              <div className="space-y-5">
                {/* Detail Header */}
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h2 className="text-[17px] font-medium text-ink">
                      {selectedCase.title ?? selectedCase.id}
                    </h2>
                    <div className="text-[13px] text-muted mt-0.5">
                      <span className="font-mono">{selectedCase.id}</span> ·{" "}
                      {formatEnumLabel(selectedCase.reasonCode)}
                      {selectedCase.amountIdr
                        ? ` · ${formatIdr(selectedCase.amountIdr)} exposure`
                        : ""}
                    </div>
                  </div>

                  {selectedCase.status !== "RESOLVED" && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleStartReviewQuick()}
                        disabled={busy}
                        className="h-9 px-3.5 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-accent hover:bg-accent-soft disabled:opacity-50"
                      >
                        Start review
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleProposeResolution(selectedCase)
                        }
                        disabled={busy}
                        className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50"
                      >
                        Propose resolution
                      </button>
                    </div>
                  )}
                </div>

                {/* Description */}
                <p className="text-[14px] text-body leading-relaxed">
                  {selectedCase.description ??
                    selectedCase.summary ??
                    "Exception raised by deterministic reconciliation rules. Record supporting evidence below before proposing a resolution."}
                </p>

                {/* Structured Case Metadata Strip */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="rounded-lg border border-line bg-subtle px-3 py-2.5">
                    <div className="text-[11px] font-medium text-muted">
                      Domain
                    </div>
                    <div className="flex items-center justify-between mt-1">
                      <span className="text-[14px] font-medium text-ink">
                        {selectedCase.domain}
                      </span>
                      <Link
                        href={getDomainHref(selectedCase.domain)}
                        className="inline-flex items-center gap-0.5 text-[12px] font-medium text-accent hover:underline"
                      >
                        Workbench
                        <ArrowUpRight className="h-3 w-3" />
                      </Link>
                    </div>
                  </div>

                  <div className="rounded-lg border border-line bg-subtle px-3 py-2.5">
                    <div className="text-[11px] font-medium text-muted">
                      Reason code
                    </div>
                    <div className="text-[13px] font-medium text-ink mt-1 truncate">
                      {formatEnumLabel(selectedCase.reasonCode)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-line bg-subtle px-3 py-2.5">
                    <div className="text-[11px] font-medium text-muted">
                      Related entity
                    </div>
                    <div className="text-[13px] font-mono font-medium text-ink mt-1 truncate">
                      {(selectedCase as { relatedEntityId?: string }).relatedEntityId ?? selectedCase.id}
                    </div>
                  </div>

                  <div className="rounded-lg border border-line bg-subtle px-3 py-2.5">
                    <div className="text-[11px] font-medium text-muted">
                      Approval rule
                    </div>
                    <div className="inline-flex items-center gap-1 text-[12px] font-medium text-good mt-1">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Maker-Checker
                    </div>
                  </div>
                </div>

                {/* Contextual Resolution Playbook */}
                {(() => {
                  const pb = getPlaybook(selectedCase.reasonCode);
                  return (
                    <div className="rounded-2xl border border-line bg-white p-4 space-y-2.5">
                      <div className="text-[13px] font-medium text-ink">
                        {pb.title}
                      </div>
                      <ol className="space-y-1.5">
                        {pb.steps.map((step, i) => (
                          <li
                            key={i}
                            className="flex items-start gap-2 text-[13px] text-body"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 text-accent shrink-0 mt-0.5" />
                            <span>{step}</span>
                          </li>
                        ))}
                      </ol>
                      <div className="pt-1 flex flex-wrap items-center gap-1.5">
                        <span className="text-[12px] text-muted mr-1">
                          Quick note:
                        </span>
                        {pb.quickNotes.map((qn, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setEventNote(qn)}
                            className="text-[12px] px-2 py-0.5 rounded-full border border-line-strong bg-white text-accent hover:bg-accent-soft transition-colors truncate max-w-[300px]"
                          >
                            + {qn}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Activity Timeline */}
                <div className="space-y-3 pt-1">
                  <h3 className="text-[13px] font-medium text-ink">
                    Activity
                  </h3>

                  {!selectedCase.events?.length ? (
                    <div className="text-[13px] text-muted">
                      No activity recorded yet.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {selectedCase.events.map((ev, idx) => (
                        <div key={ev.id ?? idx} className="flex items-start gap-3">
                          <div className="h-7 w-7 rounded-full bg-sunken text-muted flex items-center justify-center shrink-0 mt-0.5">
                            <FileText className="h-3.5 w-3.5" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-[14px] text-ink leading-snug">
                              {ev.note}
                            </div>
                            <div className="text-[12px] font-mono text-muted mt-0.5">
                              {ev.actorId ?? ev.actor ?? "system"} ·{" "}
                              {formatActivityTime(ev.createdAt ?? ev.timestamp)}
                              {ev.action ? ` · ${formatEnumLabel(ev.action)}` : ""}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Bottom Composer Box */}
              <form
                onSubmit={handleAddEvent}
                className="rounded-2xl border border-line bg-white p-3.5 space-y-3"
              >
                <textarea
                  rows={2}
                  value={eventNote}
                  onChange={(e) => setEventNote(e.target.value)}
                  placeholder="Add a note, or attach evidence like a revised invoice number..."
                  className="w-full resize-none text-[14px] text-ink placeholder:text-muted focus:outline-none"
                  required
                />

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1.5">
                    {COMPOSER_ACTIONS.map((act) => {
                      const active = eventAction === act.value;
                      return (
                        <button
                          key={act.value}
                          type="button"
                          onClick={() => setEventAction(act.value)}
                          className={`px-2.5 py-1 rounded-md text-[13px] font-medium transition-colors ${
                            active
                              ? "bg-accent-soft text-accent font-medium"
                              : "bg-subtle text-muted hover:text-ink"
                          }`}
                        >
                          {act.label}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="submit"
                    disabled={busy || !eventNote.trim()}
                    className="h-8 px-3.5 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-accent hover:bg-accent-soft disabled:opacity-50"
                  >
                    Record
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>
        </>
      )}
    </div>
  );
}
