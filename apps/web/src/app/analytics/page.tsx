"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Download,
  RotateCcw,
  Share2,
  UserPlus,
  X,
} from "lucide-react";
import {
  ApiError,
  DEMO_USERS,
  apiFetch,
  formatIdr,
  type AnalyticsDomainProgress,
  type AnalyticsMatchStatus,
  type AnalyticsResponse,
  type AnalyticsUnmatchedItem,
  type DomainKind,
} from "@/lib/api";
import { buildWibAnalyticsPeriods } from "@/lib/analytics-periods";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import {
  KpiStripSkeleton,
  Skeleton,
  TableCardSkeleton,
} from "@/components/Skeleton";
import { Modal, TablePagination } from "@/components/ui/primitives";

type ViewMode = "chart" | "both" | "table";

function normalizeAnalyticsResponse(
  raw: Record<string, unknown>,
  fallbackPeriodLabel: string
): AnalyticsResponse {
  const kpisRaw = (raw.kpis ?? {}) as Record<string, unknown>;
  const seriesRaw = (raw.series ?? raw.dailySeries ?? []) as AnalyticsResponse["series"];
  const itemsRaw = (raw.unmatchedItems ?? raw.items ?? []) as Array<Record<string, unknown>>;
  const unmatchedItems: AnalyticsUnmatchedItem[] = itemsRaw.map((it) => ({
    id: String(it.id ?? ""),
    itemRef: String(it.itemRef ?? it.item ?? it.id ?? ""),
    domain: (it.domain as DomainKind) ?? "AR",
    counterparty: String(it.counterparty ?? "Unknown"),
    date: String(it.date ?? ""),
    amountIdr: String(it.amountIdr ?? "0"),
    ageDays: Number(it.ageDays ?? 0),
    reason: String(it.reason ?? ""),
    owner: it.owner ? String(it.owner) : null,
    status: (it.status ?? it.matchStatus ?? "UNMATCHED") as AnalyticsMatchStatus,
  }));

  const dpRaw = (raw.domainProgress ?? []) as Array<Record<string, unknown>>;
  const domainProgress: AnalyticsDomainProgress[] = dpRaw.map((d) => {
    const total = Number(d.total ?? 0);
    const reconciled = Number(d.reconciled ?? 0);
    const inReview = Number(d.inReview ?? 0);
    const open = Number(d.open ?? Math.max(0, total - reconciled - inReview));
    const ratePct = Number(
      d.ratePct ?? d.pct ?? (total > 0 ? Math.round((reconciled / total) * 100) : 0)
    );
    return {
      domain: (d.domain as DomainKind) ?? "AR",
      reconciled,
      inReview,
      open,
      total,
      ratePct,
    };
  });

  const ageRaw = (raw.ageBuckets ?? raw.unmatchedByAge ?? []) as Array<
    Record<string, unknown>
  >;
  const ageBuckets = ageRaw.map((a) => ({
    bucket: String(a.bucket ?? a.label ?? ""),
    count: Number(a.count ?? 0),
    amountIdr: String(a.amountIdr ?? "0"),
  }));

  const matchedCount = seriesRaw.reduce((acc, s) => acc + Number(s.matched ?? 0), 0);
  const proposedCount = seriesRaw.reduce((acc, s) => acc + Number(s.proposed ?? 0), 0);
  const unmatchedCount =
    unmatchedItems.filter((i) => i.status === "UNMATCHED").length ||
    Number(kpisRaw.unmatchedCount ?? 0);
  const totalsRaw = raw.totals as AnalyticsResponse["totals"] | undefined;
  const computedTotals = totalsRaw ?? {
    totalItems: matchedCount + proposedCount + unmatchedCount,
    matchedCount,
    proposedCount,
    unmatchedCount,
  };
  const rawAutoMatchRate = Number(kpisRaw.autoMatchRatePct ?? 0);
  const effectiveAutoMatchRate =
    rawAutoMatchRate === 0 &&
    computedTotals.matchedCount > 0 &&
    computedTotals.totalItems > 0
      ? (computedTotals.matchedCount / computedTotals.totalItems) * 100
      : rawAutoMatchRate;
  const filtersRaw = (raw.filters ?? raw.filterOptions) as
    | AnalyticsResponse["filters"]
    | undefined;

  return {
    tenantId: String(raw.tenantId ?? ""),
    environment:
      (raw.environment as AnalyticsResponse["environment"]) ?? "PRODUCTION",
    periodLabel: String(raw.periodLabel ?? fallbackPeriodLabel),
    kpis: {
      autoMatchRatePct: effectiveAutoMatchRate,
      autoMatchDeltaLabel: "Current period · live workspace items",
      unmatchedValueIdr: String(kpisRaw.unmatchedValueIdr ?? "0"),
      unmatchedCount,
      unmatchedDomainsCount: Number(kpisRaw.unmatchedDomainsCount ?? 0),
      oldestUnmatchedDays: Number(kpisRaw.oldestUnmatchedDays ?? 0),
      oldestUnmatchedRef: String(kpisRaw.oldestUnmatchedRef ?? "—"),
      awaitingReviewerCount: Number(kpisRaw.awaitingReviewerCount ?? 0),
      awaitingReviewerSubtitle: String(
        kpisRaw.awaitingReviewerSubtitle ?? "Awaiting reviewer decision"
      ),
    },
    totals: computedTotals,
    series: seriesRaw,
    domainProgress,
    ageBuckets,
    unmatchedItems,
    filters: filtersRaw ?? { counterparties: [], owners: [] },
  };
}

export default function AnalyticsPage() {
  const { demoUser, demoEnv, contextVersion } = useDemoContext();
  const periodConfig = useMemo(() => buildWibAnalyticsPeriods(), []);

  // Filter states (synced with URL query params for shareable views)
  const [period, setPeriod] = useState(periodConfig.defaultPeriod);
  const [domain, setDomain] = useState<DomainKind | "ALL">("ALL");
  const [counterparty, setCounterparty] = useState("ALL");
  const [matchStatus, setMatchStatus] = useState<AnalyticsMatchStatus>("ALL");
  const [ownerFilter, setOwnerFilter] = useState("ANYONE");
  const [viewMode, setViewMode] = useState<ViewMode>("both");
  const [urlHydrated, setUrlHydrated] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const p = params.get("period");
    const d = params.get("domain");
    const cp = params.get("counterparty");
    const st = params.get("status");
    const ow = params.get("owner");
    const vm = params.get("view");
    if (p && periodConfig.options.some((o) => o.value === p)) setPeriod(p);
    if (d === "AR" || d === "AP" || d === "PG" || d === "CR") setDomain(d);
    if (cp) setCounterparty(cp);
    if (st === "MATCHED" || st === "PROPOSED" || st === "UNMATCHED") {
      setMatchStatus(st);
    }
    if (ow) setOwnerFilter(ow);
    if (vm === "chart" || vm === "both" || vm === "table") setViewMode(vm);
    setUrlHydrated(true);
  }, [periodConfig.options]);

  useEffect(() => {
    if (!urlHydrated || typeof window === "undefined") return;
    const params = new URLSearchParams();
    if (period !== periodConfig.defaultPeriod) params.set("period", period);
    if (domain !== "ALL") params.set("domain", domain);
    if (counterparty !== "ALL") params.set("counterparty", counterparty);
    if (matchStatus !== "ALL") params.set("status", matchStatus);
    if (ownerFilter !== "ANYONE") params.set("owner", ownerFilter);
    if (viewMode !== "both") params.set("view", viewMode);
    const qs = params.toString();
    const nextUrl = qs
      ? `${window.location.pathname}?${qs}`
      : window.location.pathname;
    window.history.replaceState(null, "", nextUrl);
  }, [
    urlHydrated,
    period,
    periodConfig.defaultPeriod,
    domain,
    counterparty,
    matchStatus,
    ownerFilter,
    viewMode,
  ]);

  // Data state (starts null — never shows fake fallback numbers)
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<BannerNotice | null>(null);

  // Pagination state (default 10 rows per page)
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Assign owner modal / inline state
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string>("");
  const [assignOwner, setAssignOwner] = useState<string>("analyst-1");
  const [assignBusy, setAssignBusy] = useState(false);

  const selectedPeriodLabel =
    periodConfig.options.find((opt) => opt.value === period)?.label ??
    periodConfig.defaultLabel;

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = new URLSearchParams();
      if (period) qs.set("period", period);
      if (domain !== "ALL") qs.set("domain", domain);
      if (counterparty !== "ALL") qs.set("counterparty", counterparty);
      if (matchStatus !== "ALL") qs.set("status", matchStatus);
      if (ownerFilter !== "ANYONE") qs.set("owner", ownerFilter);

      const res = await apiFetch<Record<string, unknown>>(
        `/internal/v1/analytics?${qs.toString()}`,
        { demoUser, demoEnv }
      );
      setData(normalizeAnalyticsResponse(res, selectedPeriodLabel));
      setNotice(null);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not load analytics data";
      setData(null);
      setLoadError(msg);
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Could not load analytics",
        message: msg,
      });
    } finally {
      setLoading(false);
      setHasLoadedOnce(true);
    }
  }, [
    period,
    domain,
    counterparty,
    matchStatus,
    ownerFilter,
    demoUser,
    demoEnv,
    selectedPeriodLabel,
  ]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics, contextVersion]);

  const handleReset = () => {
    setPeriod(periodConfig.defaultPeriod);
    setDomain("ALL");
    setCounterparty("ALL");
    setMatchStatus("ALL");
    setOwnerFilter("ANYONE");
    setViewMode("both");
  };

  const filteredItems = useMemo(() => {
    return (data?.unmatchedItems ?? []).filter((item) => {
      if (domain !== "ALL" && item.domain !== domain) return false;
      if (counterparty !== "ALL" && item.counterparty !== counterparty)
        return false;
      if (ownerFilter === "UNASSIGNED" && item.owner) return false;
      if (
        ownerFilter !== "ANYONE" &&
        ownerFilter !== "UNASSIGNED" &&
        item.owner !== ownerFilter
      ) {
        return false;
      }
      if (matchStatus !== "ALL" && item.status && item.status !== matchStatus) {
        return false;
      }
      return true;
    });
  }, [data?.unmatchedItems, domain, counterparty, ownerFilter, matchStatus]);

  const totalFilteredAmount = useMemo(() => {
    return filteredItems
      .reduce((acc, item) => {
        try {
          return acc + BigInt(item.amountIdr || "0");
        } catch {
          return acc;
        }
      }, 0n)
      .toString();
  }, [filteredItems]);

  useEffect(() => {
    setPage(1);
  }, [period, domain, counterparty, matchStatus, ownerFilter, pageSize]);

  const paginatedItems = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, page, pageSize]);

  const maxBarTotal = useMemo(() => {
    return Math.max(
      10,
      ...(data?.series ?? []).map((b) => b.matched + b.proposed + b.unmatched)
    );
  }, [data?.series]);

  const handleExportCsv = () => {
    const header = [
      "ITEM",
      "DOMAIN",
      "COUNTERPARTY",
      "DATE",
      "AMOUNT_IDR",
      "AGE_DAYS",
      "REASON",
      "OWNER",
    ];
    const rows = filteredItems.map((it) => [
      it.itemRef,
      it.domain,
      it.counterparty,
      it.date,
      it.amountIdr,
      String(it.ageDays),
      it.reason,
      it.owner ?? "",
    ]);
    const csv = [header, ...rows]
      .map((r) =>
        r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")
      )
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `reconcileops-analytics-${demoEnv.toLowerCase()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setNotice({
        type: "success",
        title: "Link copied",
        message: "Analytics view URL copied to clipboard.",
      });
    } catch {
      setNotice({
        type: "success",
        title: "Share view",
        message: window.location.href,
      });
    }
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = selectedItemId || filteredItems[0]?.id;
    if (!targetId) return;
    setAssignBusy(true);
    try {
      await apiFetch("/internal/v1/analytics/assign", {
        method: "POST",
        body: JSON.stringify({
          itemIds: [targetId],
          owner: assignOwner,
        }),
        demoUser,
        demoEnv,
      });
      setAssignModalOpen(false);
      setNotice({
        type: "success",
        title: "Owner assigned",
        message: `Assigned ${assignOwner} to item ${targetId}.`,
      });
      await loadAnalytics();
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to assign owner",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setAssignBusy(false);
    }
  };

  const counterpartyOptions = useMemo(() => {
    const set = new Set<string>(data?.filters?.counterparties ?? []);
    (data?.unmatchedItems ?? []).forEach((i) => set.add(i.counterparty));
    return Array.from(set);
  }, [data]);

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
            Reconciliation analytics
          </h1>
          <div className="flex items-center gap-2 text-[13px] text-muted mt-0.5">
            <span className="font-medium text-accent">Standard view</span>
            <span>·</span>
            <span>{data?.periodLabel ?? selectedPeriodLabel}</span>
            {data?.tenantId && (
              <>
                <span>·</span>
                <span className="font-mono text-body">{data.tenantId}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Always-visible Chart | Both | Table Toggle */}
          <div
            role="group"
            aria-label="Analytics view mode"
            className="inline-flex items-center bg-sunken p-0.5 rounded-lg text-[13px] h-9"
          >
            {(["chart", "both", "table"] as ViewMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                aria-pressed={viewMode === m}
                className={`px-2.5 h-8 rounded-md capitalize font-medium transition-colors ${
                  viewMode === m
                    ? "bg-white text-ink shadow-sm"
                    : "text-muted hover:text-ink"
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
          >
            <Download className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
            Export
          </button>
          <button
            type="button"
            onClick={() => void handleShare()}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
          >
            <Share2 className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
            Share
          </button>
        </div>
      </div>

      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* Filter Bar */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-[1.2fr_1fr_1.1fr_1fr_1fr_auto] items-end gap-2.5">
        <div className="min-w-0">
          <label className="block text-[12px] font-medium text-muted mb-1">
            Period
          </label>
          <select
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-medium text-ink focus:outline-none focus:border-accent cursor-pointer"
          >
            {periodConfig.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="min-w-0">
          <label className="block text-[12px] font-medium text-muted mb-1">
            Domain
          </label>
          <select
            value={domain}
            onChange={(e) => setDomain(e.target.value as DomainKind | "ALL")}
            className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-medium text-ink focus:outline-none focus:border-accent cursor-pointer"
          >
            <option value="ALL">All domains</option>
            <option value="AR">AR — Receivables</option>
            <option value="AP">AP — Payables</option>
            <option value="PG">PG — Gateway</option>
            <option value="CR">CR — Contracts</option>
          </select>
        </div>

        <div className="min-w-0">
          <label className="block text-[12px] font-medium text-muted mb-1">
            Counterparty
          </label>
          <select
            value={counterparty}
            onChange={(e) => setCounterparty(e.target.value)}
            className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-medium text-ink focus:outline-none focus:border-accent cursor-pointer"
          >
            <option value="ALL">All</option>
            {counterpartyOptions.map((cp) => (
              <option key={cp} value={cp}>
                {cp}
              </option>
            ))}
          </select>
        </div>

        <div className="min-w-0">
          <label className="block text-[12px] font-medium text-muted mb-1">
            Match status
          </label>
          <select
            value={matchStatus}
            onChange={(e) =>
              setMatchStatus(e.target.value as AnalyticsMatchStatus)
            }
            className={`w-full h-9 rounded-lg border px-3 text-[13px] font-medium focus:outline-none cursor-pointer ${
              matchStatus !== "ALL"
                ? "border-accent bg-accent-soft/40 text-accent"
                : "border-line-strong bg-white text-ink"
            }`}
          >
            <option value="ALL">All statuses</option>
            <option value="MATCHED">Matched</option>
            <option value="PROPOSED">Proposed</option>
            <option value="UNMATCHED">Unmatched</option>
          </select>
        </div>

        <div className="min-w-0">
          <label className="block text-[12px] font-medium text-muted mb-1">
            Owner
          </label>
          <select
            value={ownerFilter}
            onChange={(e) => setOwnerFilter(e.target.value)}
            className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-medium text-ink focus:outline-none focus:border-accent cursor-pointer"
          >
            <option value="ANYONE">Anyone</option>
            <option value="UNASSIGNED">Unassigned</option>
            {DEMO_USERS.map((u) => (
              <option key={u.id} value={u.id}>
                {u.id}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2 shrink-0 justify-end">
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1 h-9 px-2.5 rounded-lg text-[13px] font-medium text-accent hover:bg-accent-soft"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>
          <button
            type="button"
            onClick={() => void loadAnalytics()}
            disabled={loading}
            className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
          >
            Go
          </button>
        </div>
      </div>

      {loading && !hasLoadedOnce ? (
        <div className="space-y-5 pt-1">
          <KpiStripSkeleton cols={4} />
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <div className="xl:col-span-8 rounded-2xl border border-line bg-white p-5 space-y-4">
              <div className="space-y-2">
                <Skeleton className="h-4 w-44" />
                <Skeleton className="h-3 w-64" />
              </div>
              <Skeleton className="h-[220px] w-full rounded-lg" />
            </div>
            <div className="xl:col-span-4 space-y-5">
              <div className="rounded-2xl border border-line bg-white p-5 space-y-3.5">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-3 w-44" />
                <div className="space-y-3 pt-1">
                  <Skeleton className="h-6 w-full" />
                  <Skeleton className="h-6 w-full" />
                  <Skeleton className="h-6 w-full" />
                  <Skeleton className="h-6 w-full" />
                </div>
              </div>
              <div className="rounded-2xl border border-line bg-white p-5 space-y-3">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-3 w-32" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-full" />
              </div>
            </div>
          </div>
          <TableCardSkeleton rows={5} cols={7} />
        </div>
      ) : !data ? (
        <div className="rounded-2xl border border-line bg-white p-10 text-center space-y-3">
          <div className="text-[15px] font-medium text-ink">
            {loadError ? "Gagal memuat data analytics" : "Belum ada data analytics"}
          </div>
          <p className="text-[13px] text-muted max-w-md mx-auto">
            {loadError ??
              "Tidak ada data rekonsiliasi yang tersedia untuk periode ini."}
          </p>
          <button
            type="button"
            onClick={() => void loadAnalytics()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Coba lagi
          </button>
        </div>
      ) : (
        <>
          {/* 4 KPI Stats Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 pt-1">
        {/* KPI 1: Auto-match rate */}
        <div className="rounded-2xl border border-line bg-white p-4">
          <div className="text-[13px] text-muted">Auto-match rate</div>
          <div className="text-[26px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink mt-1">
            {(data.kpis.autoMatchRatePct === 0 &&
            data.totals.matchedCount > 0 &&
            data.totals.totalItems > 0
              ? (data.totals.matchedCount / data.totals.totalItems) * 100
              : data.kpis.autoMatchRatePct
            ).toFixed(1)}
            %
          </div>
          <div className="text-[12px] font-medium text-muted mt-0.5">
            Current period · live workspace items
          </div>
        </div>

        {/* KPI 2: Unmatched value */}
        <div className="rounded-2xl border border-line bg-white p-4">
          <div className="text-[13px] text-muted">Unmatched value</div>
          <div className="text-[26px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink mt-1 truncate">
            {formatIdr(data.kpis.unmatchedValueIdr)}
          </div>
          <div className="text-[12px] text-muted mt-0.5">
            {data.kpis.unmatchedCount} items across{" "}
            {data.kpis.unmatchedDomainsCount} domains
          </div>
        </div>

        {/* KPI 3: Oldest unmatched */}
        <div className="rounded-2xl border border-line bg-white p-4">
          <div className="text-[13px] text-muted">Oldest unmatched</div>
          <div className="text-[26px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink mt-1">
            {data.kpis.oldestUnmatchedDays} days
          </div>
          <div className="text-[12px] font-mono font-medium text-bad mt-0.5 truncate">
            {data.kpis.oldestUnmatchedRef ?? "—"}
          </div>
        </div>

        {/* KPI 4: Awaiting reviewer */}
        <div className="rounded-2xl border border-line bg-white p-4">
          <div className="text-[13px] text-muted">Awaiting reviewer</div>
          <div className="text-[26px] leading-tight font-medium font-mono tracking-[-0.025em] text-ink mt-1">
            {data.kpis.awaitingReviewerCount}{" "}
                {data.kpis.awaitingReviewerCount === 1 ? "proposal" : "proposals"}
          </div>
          <div className="text-[12px] text-muted mt-0.5">
            {data.kpis.awaitingReviewerSubtitle ?? "Pending second-person approval"}
          </div>
        </div>
      </div>

      {/* 2-Column Charts Section (8 cols left / 4 cols right) */}
      {viewMode !== "table" && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left 8 cols: Items by match status */}
          <div className="xl:col-span-8 rounded-2xl border border-line bg-white p-5 flex flex-col justify-between">
            <div>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-[15px] font-medium text-ink">
                    Items by match status
                  </h2>
                  <p className="text-[13px] text-muted">
                    {data.totals.totalItems} items · bank credits, invoices,
                    settlements and contract lines
                  </p>
                </div>
              </div>

              {/* Interactive Status Filter Pills */}
              <div className="flex flex-wrap items-center gap-2 mt-4">
                <button
                  type="button"
                  onClick={() =>
                    setMatchStatus(matchStatus === "MATCHED" ? "ALL" : "MATCHED")
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[13px] font-medium transition-colors ${
                    matchStatus === "MATCHED"
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-line bg-white text-body hover:bg-subtle"
                  }`}
                >
                  <span className="h-2 w-2 rounded-full bg-accent" />
                  Matched
                  <span className="font-mono text-muted">
                    {data.totals.matchedCount}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setMatchStatus(
                      matchStatus === "PROPOSED" ? "ALL" : "PROPOSED"
                    )
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[13px] font-medium transition-colors ${
                    matchStatus === "PROPOSED"
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-line bg-white text-body hover:bg-subtle"
                  }`}
                >
                  <span className="h-2 w-2 rounded-full bg-accent-line" />
                  Proposed
                  <span className="font-mono text-muted">
                    {data.totals.proposedCount}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setMatchStatus(
                      matchStatus === "UNMATCHED" ? "ALL" : "UNMATCHED"
                    )
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[13px] font-medium transition-colors ${
                    matchStatus === "UNMATCHED"
                      ? "border-warn-solid bg-warn-soft text-warn"
                      : "border-line bg-white text-body hover:bg-subtle"
                  }`}
                >
                  <span className="h-2 w-2 rounded-full bg-warn-solid" />
                  Unmatched
                  <span className="font-mono">{data.totals.unmatchedCount}</span>
                </button>

                <span className="text-[12px] text-muted ml-1">
                  Selected status filters the list below
                </span>
              </div>
            </div>

            {/* Stacked Bar Chart */}
            <div className="mt-6">
              <div className="flex gap-3">
                {/* Y-axis labels */}
                <div className="flex flex-col justify-between text-[11px] font-mono text-muted pb-6 text-right w-5 shrink-0">
                  <span>{maxBarTotal}</span>
                  <span>{Math.round(maxBarTotal * 0.8)}</span>
                  <span>{Math.round(maxBarTotal * 0.6)}</span>
                  <span>{Math.round(maxBarTotal * 0.4)}</span>
                  <span>{Math.round(maxBarTotal * 0.2)}</span>
                  <span>0</span>
                </div>

                {/* Bars Area */}
                <div className="flex-1 min-w-0">
                  <div className="h-[280px] border-b border-line relative flex items-end justify-between gap-1 px-1">
                    {/* Horizontal Grid Lines */}
                    <div className="absolute inset-0 flex flex-col justify-between pointer-events-none">
                      {[0, 1, 2, 3, 4].map((idx) => (
                        <div
                          key={idx}
                          className="w-full border-t border-dashed border-line"
                        />
                      ))}
                      <div />
                    </div>

                    {data.series.map((bucket) => {
                      const matchedH = (bucket.matched / maxBarTotal) * 100;
                      const proposedH = (bucket.proposed / maxBarTotal) * 100;
                      const unmatchedH = (bucket.unmatched / maxBarTotal) * 100;
                      return (
                        <div
                          key={bucket.date}
                          className="flex-1 h-full flex flex-col justify-end items-center group relative z-10"
                          title={`${bucket.date}: ${bucket.matched} matched, ${bucket.proposed} proposed, ${bucket.unmatched} unmatched`}
                        >
                          <div className="w-full max-w-[16px] flex flex-col justify-end h-full">
                            {bucket.unmatched > 0 && (
                              <div
                                style={{ height: `${unmatchedH}%` }}
                                className={`w-full rounded-t-[3px] transition-opacity ${
                                  matchStatus === "MATCHED" ||
                                  matchStatus === "PROPOSED"
                                    ? "bg-warn-solid/25"
                                    : "bg-warn-solid"
                                }`}
                              />
                            )}
                            {bucket.proposed > 0 && (
                              <div
                                style={{ height: `${proposedH}%` }}
                                className={`w-full ${
                                  bucket.unmatched === 0 ? "rounded-t-[3px]" : ""
                                } ${
                                  matchStatus === "UNMATCHED"
                                    ? "bg-accent-line/35"
                                    : "bg-accent-line"
                                }`}
                              />
                            )}
                            {bucket.matched > 0 && (
                              <div
                                style={{ height: `${matchedH}%` }}
                                className={`w-full ${
                                  bucket.unmatched === 0 && bucket.proposed === 0
                                    ? "rounded-t-[3px]"
                                    : ""
                                } ${
                                  matchStatus === "UNMATCHED"
                                    ? "bg-accent/30"
                                    : "bg-accent"
                                }`}
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* X-axis ticks */}
                  <div className="flex items-center justify-between text-[11px] font-mono text-muted pt-2 px-1">
                    {data.series.map((b, idx) => {
                      const show =
                        idx === 0 ||
                        idx === 4 ||
                        idx === 9 ||
                        idx === 14 ||
                        idx === 19 ||
                        idx === data.series.length - 1;
                      return (
                        <span
                          key={b.date}
                          className="flex-1 text-center truncate"
                        >
                          {show ? b.label : ""}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right 4 cols: Progress by domain + Unmatched by age */}
          <div className="xl:col-span-4 space-y-5">
            {/* Progress by domain */}
            <div className="rounded-2xl border border-line bg-white p-5">
              <h2 className="text-[15px] font-medium text-ink">
                Progress by domain
              </h2>
              <p className="text-[13px] text-muted mt-0.5">
                Reconciled · in review · open
              </p>

              <div className="mt-4 space-y-3.5">
                {data.domainProgress.map((dp: AnalyticsDomainProgress) => {
                  const recPct = dp.total ? (dp.reconciled / dp.total) * 100 : 0;
                  const revPct = dp.total ? (dp.inReview / dp.total) * 100 : 0;
                  const openPct = dp.total ? (dp.open / dp.total) * 100 : 0;
                  return (
                    <div key={dp.domain} className="space-y-1">
                      <div className="flex items-center justify-between text-[13px]">
                        <span className="font-medium text-ink">
                          {dp.domain}
                        </span>
                        <span className="font-mono text-muted">
                          {dp.reconciled} of {dp.total} ·{" "}
                          <strong className="text-ink">
                            {dp.ratePct}%
                          </strong>
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-sunken overflow-hidden flex">
                        <div
                          style={{ width: `${recPct}%` }}
                          className="h-full bg-accent"
                        />
                        <div
                          style={{ width: `${revPct}%` }}
                          className="h-full bg-accent-line"
                        />
                        <div
                          style={{ width: `${openPct}%` }}
                          className="h-full bg-warn-solid"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Unmatched by age */}
            <div className="rounded-2xl border border-line bg-white p-5">
              <h2 className="text-[15px] font-medium text-ink">
                Unmatched by age
              </h2>
              <p className="text-[13px] text-muted mt-0.5">
                {data.kpis.unmatchedCount} items ·{" "}
                {formatIdr(data.kpis.unmatchedValueIdr)}
              </p>

              <div className="mt-4 space-y-3">
                {data.ageBuckets.map((bucket, idx) => {
                  const maxCount = Math.max(
                    1,
                    ...data.ageBuckets.map((b) => b.count)
                  );
                  const widthPct = Math.max(
                    12,
                    Math.round((bucket.count / maxCount) * 100)
                  );
                  const barColor =
                    idx === 2 ? "bg-bad" : "bg-warn-solid";
                  return (
                    <div
                      key={bucket.bucket}
                      className="grid grid-cols-12 items-center gap-2 text-[13px]"
                    >
                      <span className="col-span-4 text-body">
                        {bucket.bucket}
                      </span>
                      <div className="col-span-4">
                        <div
                          style={{ width: `${widthPct}%` }}
                          className={`h-2 rounded-full ${barColor}`}
                        />
                      </div>
                      <span className="col-span-4 text-right font-mono text-[12px] text-ink whitespace-nowrap">
                        {bucket.count} · {formatIdr(bucket.amountIdr)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Items Table */}
      {viewMode !== "chart" && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-medium text-ink">
                {matchStatus === "ALL"
                  ? `All items (${filteredItems.length})`
                  : matchStatus === "MATCHED"
                  ? `Matched items (${filteredItems.length})`
                  : matchStatus === "PROPOSED"
                  ? `Proposed items (${filteredItems.length})`
                  : `Unmatched items (${filteredItems.length})`}
              </h2>
              <p className="text-[13px] text-muted">
                Match status: {matchStatus} · sorted by age
              </p>
            </div>

            <div className="flex items-center gap-2">
              {matchStatus !== "ALL" && (
                <button
                  type="button"
                  onClick={() => setMatchStatus("ALL")}
                  className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-warn-solid/40 bg-warn-soft text-[13px] font-medium text-warn"
                >
                  {matchStatus.charAt(0) + matchStatus.slice(1).toLowerCase()}
                  <X className="h-3 w-3" />
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setSelectedItemId(filteredItems[0]?.id ?? "");
                  setAssignModalOpen(true);
                }}
                disabled={filteredItems.length === 0}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle disabled:opacity-50"
              >
                <UserPlus className="h-3.5 w-3.5 text-muted" />
                Assign owner
              </button>

              <Link
                href="/exceptions"
                className="inline-flex items-center justify-center h-8 px-3.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors"
              >
                Open in Exceptions
              </Link>
            </div>
          </div>

          <div className="rounded-2xl border border-line bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium text-muted">
                    <th className="py-2.5 px-3">Item</th>
                    <th className="py-2.5 px-3">Domain</th>
                    <th className="py-2.5 px-3">Counterparty</th>
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3 text-right">Amount</th>
                    <th className="py-2.5 px-3 text-right">Age</th>
                    <th className="py-2.5 px-3">Reason</th>
                    <th className="py-2.5 px-3 text-right">Owner</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[14px]">
                  {filteredItems.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="py-8 px-3 text-center text-muted"
                      >
                        No items match the current filters.
                      </td>
                    </tr>
                  ) : (
                    paginatedItems.map((item: AnalyticsUnmatchedItem) => {
                      const ageBadge =
                        item.ageDays >= 15
                          ? "bg-bad-soft text-bad"
                          : item.ageDays >= 8
                          ? "bg-warn-soft text-warn"
                          : "bg-sunken text-body";
                      return (
                        <tr
                          key={item.id}
                          className="hover:bg-subtle/70 transition-colors"
                        >
                          <td className="py-3 px-3 font-mono text-[13px] font-medium text-ink whitespace-nowrap">
                            <span>{item.itemRef}</span>
                            {item.id.startsWith("hist-") && (
                              <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full bg-sunken text-muted font-sans text-[11px] font-medium">
                                Demo baseline
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-[13px] font-medium text-body whitespace-nowrap">
                            {item.domain}
                          </td>
                          <td className="py-3 px-3 text-[13px] text-ink whitespace-nowrap">
                            {item.counterparty}
                          </td>
                          <td className="py-3 px-3 text-[13px] text-muted whitespace-nowrap">
                            {item.date}
                          </td>
                          <td className="py-3 px-3 font-mono text-[13px] text-ink text-right whitespace-nowrap">
                            {formatIdr(item.amountIdr)}
                          </td>
                          <td className="py-3 px-3 text-right whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[12px] font-medium ${ageBadge}`}
                            >
                              {item.ageDays} d
                            </span>
                          </td>
                          <td className="py-3 px-3 min-w-[200px] text-[13px] text-body">
                            {item.reason}
                          </td>
                          <td className="py-3 px-3 font-mono text-[13px] text-muted text-right whitespace-normal">
                            {item.owner ? (
                              item.owner
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedItemId(item.id);
                                  setAssignModalOpen(true);
                                }}
                                className="text-accent hover:underline"
                              >
                                —
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                {filteredItems.length > 0 && (
                  <tfoot>
                    <tr className="border-t border-line bg-subtle text-[14px] font-medium text-ink">
                      <td colSpan={4} className="py-3 px-3">
                        {matchStatus === "ALL"
                          ? "Total"
                          : `Total ${matchStatus.toLowerCase()}`}
                      </td>
                      <td className="py-3 px-3 font-mono text-right whitespace-nowrap">
                        {formatIdr(totalFilteredAmount)}
                      </td>
                      <td colSpan={3} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            <TablePagination
              totalItems={filteredItems.length}
              page={page}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          </div>
        </section>
      )}
        </>
      )}

      {/* Assign Owner Modal */}
      <Modal
        open={assignModalOpen}
        onClose={() => setAssignModalOpen(false)}
        title="Assign item owner"
        description="Route an unmatched item to a finance analyst or reviewer."
      >
        <form onSubmit={handleAssignSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="assign-unmatched-item"
              className="block text-[13px] font-medium text-ink mb-1"
            >
              Unmatched item
            </label>
            <select
              id="assign-unmatched-item"
              value={selectedItemId}
              onChange={(e) => setSelectedItemId(e.target.value)}
              className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
            >
              {filteredItems.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.itemRef} ({it.domain} · {formatIdr(it.amountIdr)})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="assign-owner-select"
              className="block text-[13px] font-medium text-ink mb-1"
            >
              Owner
            </label>
            <select
              id="assign-owner-select"
              value={assignOwner}
              onChange={(e) => setAssignOwner(e.target.value)}
              className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
            >
              {DEMO_USERS.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.id})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAssignModalOpen(false)}
              className="h-9 px-3.5 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={assignBusy}
              className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              {assignBusy ? "Assigning…" : "Save owner"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
