"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Lock, Search } from "lucide-react";
import {
  ApiError,
  apiFetch,
  downloadAuditCsv,
  formatEnumLabel,
  formatIdr,
  type AuditEvent,
  type AuditResponse,
} from "@/lib/api";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { TableCardSkeleton } from "@/components/Skeleton";

function formatWibTimeOnly(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d);
}

function formatAuditTarget(ev: AuditEvent): string {
  const entityLabel = [ev.entityType, ev.entityId].filter(Boolean).join(":");
  if (entityLabel) return entityLabel;
  if (ev.target) return ev.target;
  const legacyLabel = [ev.targetType, ev.targetId].filter(Boolean).join(":");
  return legacyLabel || "—";
}

function formatAuditDetails(ev: AuditEvent): string {
  if (ev.details && typeof ev.details === "object") {
    const entries = Object.entries(ev.details).filter(
      ([, v]) => v !== undefined && v !== null && v !== ""
    );
    if (entries.length > 0) {
      return entries
        .map(([k, v]) => {
          const isMoneyKey = /(?:Idr|Amount)$/i.test(k);
          let rendered: string;
          if (
            isMoneyKey &&
            (typeof v === "number" ||
              (typeof v === "string" && /^-?\d+$/.test(v.trim())))
          ) {
            rendered = formatIdr(v);
          } else if (typeof v === "object") {
            rendered = JSON.stringify(v);
          } else {
            rendered = String(v);
          }
          return `${k}: ${rendered}`;
        })
        .join(" · ");
    }
  }
  return ev.reason || "—";
}

export default function AuditPage() {
  const { demoUser, demoEnv, contextVersion } = useDemoContext();
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [query, setQuery] = useState("");
  const [actorFilter, setActorFilter] = useState("ALL");
  const [actionFilter, setActionFilter] = useState("ALL");
  const [notice, setNotice] = useState<BannerNotice | null>(null);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<AuditResponse>("/internal/v1/audit", {
        demoUser,
        demoEnv,
      });
      setEvents(res.events ?? []);
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to load audit log",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setLoading(false);
    }
  }, [demoUser, demoEnv]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit, contextVersion]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const qParam = params.get("q");
    if (qParam) {
      setQuery(qParam);
    }
  }, []);

  const handleExportCsv = async () => {
    setExporting(true);
    setNotice(null);
    try {
      await downloadAuditCsv(demoUser, demoEnv);
      setNotice({
        type: "success",
        title: "CSV exported",
        message: `Downloaded formula-sanitized audit export for ${demoEnv}.`,
      });
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission denied (HTTP 403)"
            : "CSV export failed",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setExporting(false);
    }
  };

  const actorOptions = useMemo(() => {
    const s = new Set<string>();
    events.forEach((ev) => s.add(ev.actorId ?? ev.actor ?? "system"));
    return Array.from(s).sort();
  }, [events]);

  const actionOptions = useMemo(() => {
    const s = new Set<string>();
    events.forEach((ev) => s.add(ev.action));
    return Array.from(s).sort();
  }, [events]);

  const filteredEvents = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((ev) => {
      const actor = ev.actorId ?? ev.actor ?? "system";
      if (actorFilter !== "ALL" && actor !== actorFilter) return false;
      if (actionFilter !== "ALL" && ev.action !== actionFilter) return false;
      if (!q) return true;
      const hay = [
        ev.action,
        actor,
        ev.entityType,
        ev.entityId,
        ev.targetType,
        ev.targetId,
        ev.target,
        ev.details ? JSON.stringify(ev.details) : "",
        ev.reason,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [events, query, actorFilter, actionFilter]);

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
            Audit log
          </h1>
          <p className="text-[14px] text-muted mt-0.5">
            Append-only record of every run, proposal, approval and export ·
            Asia/Jakarta (WIB)
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleExportCsv()}
          disabled={exporting}
          className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[14px] font-medium transition-colors disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" />
          {exporting ? "Exporting..." : "Export CSV"}
        </button>
      </div>

      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative min-w-[220px] flex-1 max-w-[300px]">
            <Search className="h-3.5 w-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search audit events"
              placeholder="Search actor, action or target"
              className="w-full h-9 pl-8 pr-3 rounded-lg border border-line-strong bg-white text-[13px] text-ink placeholder:text-muted focus:outline-none focus:border-accent"
            />
          </div>

          <select
            value={actorFilter}
            onChange={(e) => setActorFilter(e.target.value)}
            className="h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-medium text-ink focus:outline-none focus:border-accent"
          >
            <option value="ALL">Actor: Any</option>
            {actorOptions.map((a) => (
              <option key={a} value={a}>
                Actor: {a}
              </option>
            ))}
          </select>

          <select
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-medium text-ink focus:outline-none focus:border-accent"
          >
            <option value="ALL">Action: Any</option>
            {actionOptions.map((a) => (
              <option key={a} value={a}>
                Action: {a}
              </option>
            ))}
          </select>
        </div>

        <span className="text-[13px] font-mono text-muted">
          {filteredEvents.length} events
        </span>
      </div>

      {/* Audit Table */}
      {loading && events.length === 0 ? (
        <TableCardSkeleton rows={6} cols={5} />
      ) : (
        <div className="rounded-2xl border border-line bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-line text-[12px] font-medium text-muted">
                <th className="py-2.5 px-4">Time (WIB)</th>
                <th className="py-2.5 px-4">Actor</th>
                <th className="py-2.5 px-4">Action</th>
                <th className="py-2.5 px-4">Target</th>
                <th className="py-2.5 px-4">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line text-[14px]">
              {loading && events.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="py-8 px-4 text-center text-muted"
                  >
                    Loading audit log...
                  </td>
                </tr>
              ) : filteredEvents.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="py-8 px-4 text-center text-muted"
                  >
                    No audit events match your filter.
                  </td>
                </tr>
              ) : (
                filteredEvents.map((ev) => {
                  const targetLabel = formatAuditTarget(ev);
                  const detailsLabel = formatAuditDetails(ev);
                  return (
                    <tr
                      key={ev.id}
                      className="hover:bg-subtle/70 transition-colors"
                    >
                      <td className="py-3.5 px-4 font-mono text-[13px] text-body whitespace-nowrap">
                        {formatWibTimeOnly(ev.timestamp ?? ev.createdAt)}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-[13px] text-ink whitespace-nowrap">
                        {ev.actorId ?? ev.actor ?? "system"}
                      </td>
                      <td className="py-3.5 px-4 text-[13px] font-medium text-ink whitespace-nowrap">
                        {formatEnumLabel(ev.action)}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-[13px] text-body whitespace-nowrap">
                        {targetLabel}
                      </td>
                      <td className="py-3.5 px-4 text-[14px] text-body max-w-lg break-words">
                        {detailsLabel}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* Formula Sanitization Footnote */}
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <Lock className="h-3.5 w-3.5 shrink-0" />
        <span>
          CSV export neutralizes cells starting with =, +, - or @ so spreadsheets
          can&apos;t run them as formulas.
        </span>
      </div>
    </div>
  );
}
