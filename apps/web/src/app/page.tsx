"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ChevronRight,
  FlaskConical,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Upload,
  Users,
} from "lucide-react";
import {
  ApiError,
  apiFetch,
  formatEnumLabel,
  formatIdr,
  type CaseItem,
  type CasesResponse,
  type OverviewResponse,
} from "@/lib/api";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { KpiStripSkeleton, TableCardSkeleton } from "@/components/Skeleton";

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

function formatAsOfWib(date: Date): string {
  const datePart = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
  const timePart = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  return `${datePart}, ${timePart} WIB`;
}

function getGreeting(): string {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      hour12: false,
    }).format(new Date())
  );
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function formatCaseStatus(status: string): { label: string; cls: string } {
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

export default function OverviewPage() {
  const {
    demoUser,
    demoEnv,
    setDemoEnv,
    authUser,
    activeUserMeta,
    workspaceName,
    contextVersion,
  } = useDemoContext();
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [cases, setCases] = useState<CaseItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [sandboxBusy, setSandboxBusy] = useState<"seed" | "reset" | null>(null);
  const [loadedAt, setLoadedAt] = useState<Date>(() => new Date());
  const [notice, setNotice] = useState<BannerNotice | null>(null);

  const roles = authUser ? authUser.roles : [activeUserMeta.role];
  const canManageSandbox = roles.some(
    (r) => r.toUpperCase() === "ADMIN" || r.toUpperCase() === "ANALYST"
  );
  const isAdmin = roles.some((r) => r.toUpperCase() === "ADMIN");

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const [overviewRes, casesRes] = await Promise.all([
        apiFetch<OverviewResponse>("/internal/v1/overview", {
          demoUser,
          demoEnv,
        }),
        apiFetch<CasesResponse>("/internal/v1/cases", {
          demoUser,
          demoEnv,
        }).catch(() => ({ cases: [] })),
      ]);
      setData(overviewRes);
      setCases(casesRes.cases ?? []);
      setLoadedAt(new Date());
      setNotice(null);
    } catch (err) {
      const message =
        err instanceof ApiError
          ? `${err.message} (HTTP ${err.status})`
          : err instanceof Error
          ? err.message
          : "Failed to load overview";
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Unable to load Overview metrics",
        message,
      });
    } finally {
      setLoading(false);
    }
  }, [demoUser, demoEnv]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, contextVersion]);

  const handleTrySandboxSample = async () => {
    setSandboxBusy("seed");
    setNotice(null);
    try {
      if (demoEnv !== "SANDBOX") {
        setDemoEnv("SANDBOX");
      }
      const res = await apiFetch<{
        arInvoices: number;
        apInvoiceLines: number;
        pgBatches: number;
        crContracts: number;
      }>("/internal/v1/sandbox/seed-sample", {
        method: "POST",
        demoUser,
        demoEnv: "SANDBOX",
      });
      setNotice({
        type: "success",
        title: "Data contoh Sandbox berhasil dimuat",
        message: `${res.arInvoices} invoice AR, ${res.apInvoiceLines} tagihan AP, ${res.pgBatches} batch PG, dan ${res.crContracts} kontrak siap dipakai untuk latihan. Data Production tetap aman dan terpisah.`,
      });
      await loadOverview();
    } catch (err) {
      setNotice({
        type: "error",
        title: "Gagal memuat data contoh Sandbox",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setSandboxBusy(null);
    }
  };

  const handleResetSandbox = async () => {
    setSandboxBusy("reset");
    setNotice(null);
    try {
      await apiFetch("/internal/v1/sandbox/reset", {
        method: "POST",
        demoUser,
        demoEnv: "SANDBOX",
      });
      setNotice({
        type: "success",
        title: "Workspace Sandbox dikosongkan",
        message: "Semua data latihan di Sandbox sudah dibersihkan.",
      });
      await loadOverview();
    } catch (err) {
      setNotice({
        type: "error",
        title: "Gagal mengosongkan Sandbox",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setSandboxBusy(null);
    }
  };

  const actorName = authUser ? authUser.userName : activeUserMeta.name;
  const openCases = cases.filter((c) => c.status !== "RESOLVED");
  const pg = data?.pg;
  const cr = data?.cr;

  const ar = data?.ar;
  const ap = data?.ap;
  const isEmptyWorkspace = Boolean(
    data &&
      amount(ar?.totalFaceValue) === 0n &&
      amount(ar?.unappliedCash) === 0n &&
      amount(ap?.eligibleAmount) === 0n &&
      amount(ap?.heldAmount) === 0n &&
      amount(pg?.totalGross) === 0n &&
      (cr?.compliantCount ?? 0) === 0 &&
      (cr?.mismatchCount ?? 0) === 0 &&
      (cr?.insufficientCount ?? 0) === 0 &&
      (data.openCasesCount ?? openCases.length) === 0
  );
  const toClear = [
    amount(ar?.unappliedCash) > 0n && {
      href: "/ar",
      title: "Match unapplied cash",
      detail: "Received, not yet matched to an invoice",
      value: formatIdr(ar?.unappliedCash),
    },
    amount(ap?.heldAmount) > 0n && {
      href: "/ap",
      title: "Resolve held payables",
      detail: "Blocked by a quantity mismatch",
      value: formatIdr(ap?.heldAmount),
    },
    !!pg?.varianceCount && {
      href: "/pg",
      title: "Explain settlement variance",
      detail: "Payout differs from what was expected",
      value: plural(pg.varianceCount, "batch", "batches"),
    },
    !!cr?.mismatchCount && {
      href: "/contracts",
      title: "Review contract mismatches",
      detail: "Billed differently from the agreed terms",
      value: plural(cr.mismatchCount, "line", "lines"),
    },
  ].filter((x): x is ToClearItem => Boolean(x));

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em]">
            {getGreeting()}, {actorName.replace(/\s*\(.*\)$/, "")}
          </h1>
          <p className="mt-1 text-[14px] text-muted">
            Updated {formatAsOfWib(loadedAt)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          disabled={loading}
          className="inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border border-line-strong text-[14px] font-medium hover:bg-subtle disabled:opacity-50 transition-colors"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-muted ${loading ? "animate-spin" : ""}`}
          />
          Refresh
        </button>
      </header>

      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {demoEnv === "SANDBOX" && canManageSandbox && (
        <section className="rounded-2xl border border-warn-line bg-warn-soft/50 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-white border border-warn-line text-warn flex items-center justify-center shrink-0">
              <FlaskConical className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-[14px] font-medium text-ink">
                Mode Latihan (Sandbox) · {workspaceName}
              </h2>
              <p className="text-[13px] text-body mt-0.5">
                Bebas klik, ajukan proposal, atau uji approval tanpa mengubah
                data Production.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleTrySandboxSample()}
              disabled={sandboxBusy !== null}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {sandboxBusy === "seed" ? "Memuat..." : "Muat Data Contoh"}
            </button>
            <button
              type="button"
              onClick={() => void handleResetSandbox()}
              disabled={sandboxBusy !== null}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-line-strong bg-white hover:bg-subtle text-ink text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5 text-muted" />
              {sandboxBusy === "reset" ? "Mengosongkan..." : "Kosongkan Sandbox"}
            </button>
          </div>
        </section>
      )}

      {!loading && isEmptyWorkspace && (
        <section className="rounded-2xl border border-line bg-subtle/60 p-5 sm:p-7 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1 max-w-2xl">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-accent-soft text-accent text-[12px] font-medium">
                Panduan Mulai Cepat · {workspaceName}
              </div>
              <h2 className="text-[20px] font-medium tracking-tight text-ink">
                Workspace {demoEnv === "SANDBOX" ? "Sandbox" : "Production"} masih
                kosong — mulai dari sini
              </h2>
              <p className="text-[14px] text-muted leading-relaxed">
                ReconcileOps mencocokkan invoice, mutasi bank, barang diterima,
                dan settlement gateway secara otomatis dengan sistem persetujuan
                2 orang (Maker &amp; Checker). Ikuti 3 langkah ini untuk mulai:
              </p>
            </div>
            {canManageSandbox && (
              <button
                type="button"
                onClick={() => void handleTrySandboxSample()}
                disabled={sandboxBusy !== null}
                className="inline-flex items-center gap-2 h-10 px-4 rounded-xl bg-accent hover:bg-accent-hover text-white text-[14px] font-medium transition-colors disabled:opacity-50 shrink-0"
              >
                <FlaskConical className="h-4 w-4" />
                {sandboxBusy === "seed"
                  ? "Menyiapkan Sandbox..."
                  : "Coba dulu dengan Data Contoh (Sandbox)"}
              </button>
            )}
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-line bg-white p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-[12px] font-medium text-accent">
                  <Users className="h-4 w-4" />
                  Langkah 1 · Tim &amp; Peran
                </div>
                <h3 className="text-[15px] font-medium text-ink">
                  Tambah Analyst &amp; Reviewer
                </h3>
                <p className="text-[13px] text-muted leading-relaxed">
                  <strong>Analyst (Maker)</strong> upload data &amp; ajukan
                  pencocokan. <strong>Reviewer (Checker)</strong> memeriksa dan
                  menyetujui. Pembuat proposal tidak bisa approve sendiri.
                </p>
              </div>
              {isAdmin ? (
                <Link
                  href="/settings?tab=members"
                  className="inline-flex items-center gap-1.5 text-[13px] font-medium text-accent hover:text-accent-hover"
                >
                  Kelola anggota tim &amp; nama workspace
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              ) : (
                <span className="text-[12px] text-muted">
                  Hubungi Admin untuk menambah anggota tim.
                </span>
              )}
            </div>

            <div className="rounded-xl border border-line bg-white p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-[12px] font-medium text-accent">
                  <Upload className="h-4 w-4" />
                  Langkah 2 · Masuknya Data
                </div>
                <h3 className="text-[15px] font-medium text-ink">
                  Upload CSV, Excel, atau PDF/Foto
                </h3>
                <p className="text-[13px] text-muted leading-relaxed">
                  Mulai dengan upload invoice penjualan + mutasi bank (AR), atau
                  PO + tanda terima barang + tagihan vendor (AP). Template CSV
                  sudah tersedia.
                </p>
              </div>
              <Link
                href="/ingestion"
                className="inline-flex items-center gap-1.5 text-[13px] font-medium text-accent hover:text-accent-hover"
              >
                Buka halaman Ingestion
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <div className="rounded-xl border border-line bg-white p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-[12px] font-medium text-accent">
                  <Sparkles className="h-4 w-4" />
                  Langkah 3 · Pilih Modul
                </div>
                <h3 className="text-[15px] font-medium text-ink">
                  Kenali 4 modul rekonsiliasi
                </h3>
                <ul className="text-[12.5px] text-muted space-y-1 leading-snug">
                  <li>
                    <strong className="text-ink">AR:</strong> Uang masuk bank vs
                    Invoice penjualan (+ PPh 23)
                  </li>
                  <li>
                    <strong className="text-ink">AP 3-Way:</strong> Tagihan
                    vendor vs PO &amp; barang diterima
                  </li>
                  <li>
                    <strong className="text-ink">PG:</strong> Payout payment
                    gateway vs mutasi bank
                  </li>
                  <li>
                    <strong className="text-ink">Contracts:</strong> Tagihan vs
                    tarif kontrak disepakati
                  </li>
                </ul>
              </div>
              <div className="flex flex-wrap gap-3 text-[13px] font-medium">
                <Link href="/ar" className="text-accent hover:underline">
                  AR
                </Link>
                <Link href="/ap" className="text-accent hover:underline">
                  AP
                </Link>
                <Link href="/pg" className="text-accent hover:underline">
                  PG
                </Link>
                <Link href="/contracts" className="text-accent hover:underline">
                  Contracts
                </Link>
              </div>
            </div>
          </div>
        </section>
      )}

      {loading && !data ? (
        <div className="space-y-6">
          <KpiStripSkeleton cols={4} />
          <TableCardSkeleton rows={3} cols={6} />
        </div>
      ) : (
        <>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
            <section className="rounded-2xl border border-line p-5 sm:p-7">
              <LedgerHeading href="/ar" name="Receivables" />
              <p className="mt-5 text-[14px] text-muted">Still to collect</p>
              <p className="mt-1 text-[32px] sm:text-[44px] leading-none font-medium tracking-[-0.035em] tabular-nums break-words">
                {ar ? formatIdr(ar.outstanding) : "—"}
              </p>
              <TieOutBar
                tall
                words={["paid", "still open"]}
                className="mt-8"
                done={amount(ar?.appliedCash) + amount(ar?.appliedNonCash)}
                open={amount(ar?.outstanding)}
              />
              <dl className="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-4">
                <Figure label="Invoiced" value={ar && formatIdr(ar.totalFaceValue)} />
                <Figure
                  label="Paid in cash"
                  value={ar && formatIdr(ar.appliedCash)}
                />
                <Figure
                  label="Tax and fees"
                  value={ar && formatIdr(ar.appliedNonCash)}
                />
                <Figure
                  label="Unapplied cash"
                  value={ar && formatIdr(ar.unappliedCash)}
                  tone={amount(ar?.unappliedCash) > 0n ? "text-warn" : undefined}
                />
              </dl>
            </section>

            <section className="rounded-2xl bg-canvas p-5 sm:p-6">
              <h2 className="text-[17px] font-medium">To clear</h2>
              {toClear.length === 0 ? (
                <p className="mt-3 text-[14px] leading-relaxed text-muted">
                  {data
                    ? "Every ledger ties out. New differences will show up here."
                    : "Refresh to load what needs clearing."}
                </p>
              ) : (
                <ul className="mt-2 divide-y divide-line-strong/60">
                  {toClear.map((item) => (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        className="group flex items-start gap-3 py-3.5"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap justify-between gap-x-3 text-[14px] font-medium">
                            <span className="group-hover:text-accent transition-colors">
                              {item.title}
                            </span>
                            <span className="tabular-nums">{item.value}</span>
                          </span>
                          <span className="mt-0.5 block text-[13px] text-muted">
                            {item.detail}
                          </span>
                        </span>
                        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-faint group-hover:text-accent transition-colors" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="grid rounded-2xl border border-line divide-y divide-line md:grid-cols-3 md:divide-y-0 md:divide-x">
            <Ledger
              href="/ap"
              name="Payables"
              label="Ready to pay"
              value={ap && formatIdr(ap.eligibleAmount)}
              done={amount(ap?.eligibleAmount)}
              open={amount(ap?.heldAmount)}
              words={["ready", "held"]}
              figures={[
                ["Held", ap && formatIdr(ap.heldAmount), amount(ap?.heldAmount) > 0n],
                [
                  "Excess billed",
                  ap && formatIdr(ap.excessBilledAmount),
                  amount(ap?.excessBilledAmount) > 0n,
                ],
              ]}
            />
            <Ledger
              href="/pg"
              name="Payment gateway"
              label="Settlement pending"
              value={formatIdr(pg?.pendingNet)}
              done={amount(pg?.reconciledNet)}
              open={amount(pg?.pendingNet)}
              words={["settled", "pending"]}
              figures={[
                ["Gross", formatIdr(pg?.totalGross)],
                ["Documented fees", formatIdr(pg?.totalFees)],
              ]}
            />
            <Ledger
              href="/contracts"
              name="Contracts"
              label="Underbilled"
              value={formatIdr(cr?.underbillingFindingAmount)}
              done={BigInt(cr?.compliantCount ?? 0)}
              open={BigInt((cr?.mismatchCount ?? 0) + (cr?.insufficientCount ?? 0))}
              words={["of lines comply", "need review"]}
              figures={[
                ["Mismatched lines", String(cr?.mismatchCount ?? 0), !!cr?.mismatchCount],
                ["Missing evidence", String(cr?.insufficientCount ?? 0)],
              ]}
            />
          </div>

          <section>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-[17px] font-medium">Open cases</h2>
                <p className="mt-0.5 text-[14px] text-muted">
                  {plural(data?.openCasesCount ?? openCases.length, "case", "cases")}{" "}
                  open, {plural(data?.pendingProposalsCount ?? 0, "proposal", "proposals")}{" "}
                  waiting for review
                </p>
              </div>
              <Link
                href="/exceptions"
                className="text-[14px] font-medium text-accent hover:text-accent-hover"
              >
                View all cases
              </Link>
            </div>

            {openCases.length === 0 ? (
              <p className="mt-4 rounded-2xl border border-dashed border-line-strong px-5 py-8 text-[14px] text-muted">
                {loading
                  ? "Loading open cases..."
                  : "No open cases. Differences found during matching will be listed here."}
              </p>
            ) : (
              <ul className="mt-3 border-t border-line">
                {openCases.slice(0, 6).map((c) => {
                  const st = formatCaseStatus(c.status);
                  return (
                    <li key={c.id} className="border-b border-line">
                      <Link
                        href="/exceptions"
                        className="group grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1fr)_120px_80px_110px_16px] items-center gap-x-5 gap-y-1 py-3.5 -mx-3 px-3 rounded-lg hover:bg-subtle transition-colors"
                      >
                        <span className="min-w-0">
                          <span className="block text-[14px] font-medium">
                            {formatEnumLabel(c.reasonCode)}
                          </span>
                          <span className="mt-0.5 block truncate text-[13px] text-muted">
                            {c.title ??
                              c.summary ??
                              c.description ??
                              "Requires analyst investigation"}
                          </span>
                        </span>
                        <span className="hidden md:block truncate text-[13px] text-body">
                          {DOMAIN_NAMES[c.domain] ?? c.domain}
                        </span>
                        <span className="hidden md:block text-[13px] text-muted tabular-nums">
                          {formatShortDate(c.createdAt)}
                        </span>
                        <span className="justify-self-start">
                          <span
                            className={`inline-flex px-2.5 py-1 rounded-full text-[12px] font-medium ${st.cls}`}
                          >
                            {st.label}
                          </span>
                        </span>
                        <ChevronRight className="hidden md:block h-4 w-4 text-faint group-hover:text-accent transition-colors" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}

      <p className="text-[13px] text-muted max-w-[72ch]">
        Each ledger is counted on its own. Amounts are never added into one cash
        total, so the same rupiah can&apos;t be counted twice.
      </p>
    </div>
  );
}

interface ToClearItem {
  href: string;
  title: string;
  detail: string;
  value: string;
}

const DOMAIN_NAMES: Record<string, string> = {
  AR: "Receivables",
  AP: "Payables",
  PG: "Payment gateway",
  CR: "Contracts",
};

const amount = (v?: string | null) => BigInt(v || "0");

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

function LedgerHeading({ href, name }: { href: string; name: string }) {
  return (
    <h2 className="text-[17px] font-medium">
      <Link
        href={href}
        className="group inline-flex items-center gap-1 hover:text-accent transition-colors"
      >
        {name}
        <ChevronRight className="h-4 w-4 text-faint group-hover:text-accent transition-colors" />
      </Link>
    </h2>
  );
}

function Figure({
  label,
  value,
  tone = "",
}: {
  label: string;
  value?: string;
  tone?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className={`mt-0.5 text-[14px] font-medium tabular-nums break-words ${tone}`}>
        {value ?? "—"}
      </dd>
    </div>
  );
}

/** Solid part is tied out, hatched part is still open. */
function TieOutBar({
  done,
  open,
  words,
  tall = false,
  className = "",
}: {
  done: bigint;
  open: bigint;
  words: [done: string, open: string];
  tall?: boolean;
  className?: string;
}) {
  const total = done + open;
  const pct = total > 0n ? Number((done * 1000n) / total) / 10 : 0;
  const label =
    total > 0n ? `${pct}% ${words[0]}, ${(100 - pct).toFixed(1).replace(".0", "")}% ${words[1]}` : "Nothing to match yet";
  return (
    <div className={className}>
      <div
        role="img"
        aria-label={label}
        className={`flex gap-1 ${tall ? "h-14" : "h-3"}`}
      >
        {total === 0n && <span className="flex-1 rounded-md bg-sunken" />}
        {done > 0n && (
          <span
            className={`bg-accent ${tall ? "rounded-lg" : "rounded"}`}
            style={{ flex: `${pct} 0 4px` }}
          />
        )}
        {open > 0n && (
          <span
            className={`hatch bg-accent-soft text-accent/45 ${tall ? "rounded-lg" : "rounded"}`}
            style={{ flex: `${100 - pct} 0 4px` }}
          />
        )}
      </div>
      <p className="mt-2 text-[13px] text-muted tabular-nums">{label}</p>
    </div>
  );
}

function Ledger({
  href,
  name,
  label,
  value,
  done,
  open,
  words,
  figures,
}: {
  href: string;
  name: string;
  label: string;
  value?: string;
  done: bigint;
  open: bigint;
  words: [done: string, open: string];
  figures: [label: string, value?: string, alert?: boolean][];
}) {
  return (
    <section className="p-5 sm:p-6">
      <LedgerHeading href={href} name={name} />
      <p className="mt-4 text-[13px] text-muted">{label}</p>
      <p className="mt-0.5 text-[24px] leading-tight font-medium tracking-[-0.025em] tabular-nums break-words">
        {value ?? "—"}
      </p>
      <TieOutBar className="mt-4" done={done} open={open} words={words} />
      <dl className="mt-5 grid grid-cols-2 gap-4">
        {figures.map(([l, v, alert]) => (
          <Figure key={l} label={l} value={v} tone={alert ? "text-bad" : ""} />
        ))}
      </dl>
    </section>
  );
}
