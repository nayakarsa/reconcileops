"use client";

import React from "react";
import Link from "next/link";
import {
  ArrowDownLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Code2,
  CreditCard,
  ExternalLink,
  FileText,
  FlaskConical,
  HelpCircle,
  Layers,
  ShieldCheck,
  Upload,
  Users,
} from "lucide-react";
import { API_BASE_URL } from "@/lib/api";

const WORKFLOW_STEPS = [
  {
    step: "1",
    title: "Practice safely in Sandbox",
    body: "Switch the top-right toggle to Sandbox and click “Load sample data” on Overview. You can test every button without touching real Production records.",
    href: "/",
    cta: "Open Overview",
    icon: FlaskConical,
  },
  {
    step: "2",
    title: "Upload your source files",
    body: "Import bank statements (BCA, Mandiri, or generic CSV/XLSX), sales invoices, POs, goods receipts, or vendor PDFs from Ingestion. Download a ready-made CSV template anytime.",
    href: "/ingestion",
    cta: "Open Ingestion",
    icon: Upload,
  },
  {
    step: "3",
    title: "Propose matches (Maker)",
    body: "ReconcileOps automatically suggests matches and flags variances (like PPh 23 2% deductions or short shipments). An Analyst reviews the evidence and submits a proposal.",
    href: "/ar",
    cta: "Open AR Workbench",
    icon: CheckCircle2,
  },
  {
    step: "4",
    title: "Approve with a second person (Checker)",
    body: "A Reviewer verifies the proposal and approves or rejects it. Self-approval is always blocked, and every decision is recorded in the append-only Audit Log.",
    href: "/audit",
    cta: "Open Audit Log",
    icon: ShieldCheck,
  },
];

const MODULE_GUIDES = [
  {
    href: "/ar",
    icon: ArrowDownLeft,
    name: "AR Workbench (Receivables)",
    plain: "Match incoming bank transfers to your customer sales invoices.",
    example:
      "Example: Customer transfers Rp9,800,000 for a Rp10,000,000 invoice. ReconcileOps flags the exact Rp200,000 (2%) difference as a suggested PPh 23 deduction for Reviewer approval.",
  },
  {
    href: "/ap",
    icon: Layers,
    name: "AP 3-Way Match (Payables)",
    plain: "Prevent overpaying vendors by checking Purchase Order, Goods Receipt, and Vendor Invoice together.",
    example:
      "Example: You ordered 50 boxes, the warehouse accepted 45 boxes (5 returned), but the vendor billed 50 boxes. ReconcileOps automatically holds the extra 5 boxes until a revised invoice arrives.",
  },
  {
    href: "/pg",
    icon: CreditCard,
    name: "PG Settlement (Payment Gateway)",
    plain: "Verify that storefront gross sales minus documented MDR fees equal the exact payout credited to your bank.",
    example:
      "Example: Rp1,000,000 gross transactions minus Rp25,000 gateway fee must equal Rp975,000 bank credit. Any Rp10,000 unexplained gap opens a variance case.",
  },
  {
    href: "/contracts",
    icon: FileText,
    name: "Contracts (Billing Audit)",
    plain: "Check whether billed invoices follow the rates, discounts, and effective dates in your approved contract.",
    example:
      "Example: Contract says Rp25,000,000/month, but an invoice was billed at Rp23,000,000. ReconcileOps flags the -Rp2,000,000 underbilling with the exact contract page quote.",
  },
];

const ROLE_CARDS = [
  {
    role: "Analyst (Maker)",
    summary: "Uploads CSV/Excel/PDF files, reviews auto-matched candidates, and submits proposals for approval.",
  },
  {
    role: "Reviewer (Checker)",
    summary: "Approves or rejects proposals submitted by Analysts, and signs off on policy changes. Cannot approve own proposals.",
  },
  {
    role: "Admin",
    summary: "Manages team members, sets the company workspace name, and proposes workspace tolerance/policy updates.",
  },
  {
    role: "Viewer (Auditor)",
    summary: "Read-only access to all ledgers, exception cases, evidence, and the full audit trail.",
  },
  {
    role: "Developer",
    summary: "Manages API keys, signed webhooks, and automation flows. Cannot approve financial ledger entries.",
  },
];

const FAQ_ITEMS = [
  {
    q: "What is the difference between Production and Sandbox?",
    a: "Production holds your live company records. Sandbox is a completely separate practice workspace where you can load sample data, test approvals, and reset anytime without affecting Production.",
  },
  {
    q: "Why did my CSV/Excel row get rejected for decimals or formulas?",
    a: "ReconcileOps stores IDR amounts as exact whole integers (no floating-point rounding bugs) and blocks spreadsheet formula prefixes (=, +, -, @) to protect against CSV injection. In Quarantine mode, valid rows still commit while invalid rows are isolated for review.",
  },
  {
    q: "Why can’t I approve a proposal I just submitted?",
    a: "By design (Maker–Checker separation of duties), the person who proposes a match, adjustment, or policy change cannot be the same person who approves it. Ask a teammate with the Reviewer role to approve it.",
  },
  {
    q: "Does ReconcileOps move money or edit my accounting software automatically?",
    a: "No. ReconcileOps is an independent financial control layer. It reconciles your data, surfaces variances with evidence, and tracks approvals — it never executes bank transfers or silently overwrites your ERP.",
  },
];

export default function HelpGuidePage() {
  return (
    <div className="space-y-8 max-w-4xl">
      {/* Header */}
      <header className="space-y-2">
        <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-accent-soft text-accent text-[12px] font-medium">
          <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
          Finance User Guide
        </div>
        <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
          How to use ReconcileOps
        </h1>
        <p className="text-[14px] text-muted leading-relaxed max-w-2xl">
          A plain-language guide for finance teams. No engineering background
          needed — start in Sandbox, upload your first spreadsheet, and follow
          the Maker–Checker workflow.
        </p>
      </header>

      {/* 4-Step Walkthrough */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-medium text-ink">
          Start in 4 simple steps
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {WORKFLOW_STEPS.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.step}
                className="rounded-2xl border border-line bg-white p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center gap-2.5">
                    <span className="h-7 w-7 rounded-lg bg-accent-soft text-accent text-[13px] font-mono font-medium flex items-center justify-center shrink-0">
                      {item.step}
                    </span>
                    <h3 className="text-[15px] font-medium text-ink">
                      {item.title}
                    </h3>
                  </div>
                  <p className="text-[13.5px] text-muted leading-relaxed">
                    {item.body}
                  </p>
                </div>
                <Link
                  href={item.href}
                  className="inline-flex items-center gap-1.5 text-[13px] font-medium text-accent hover:text-accent-hover"
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {item.cta}
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            );
          })}
        </div>
      </section>

      {/* 4 Modules Explained */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-medium text-ink">
          The 4 reconciliation modules explained
        </h2>
        <div className="rounded-2xl border border-line bg-white divide-y divide-line overflow-hidden">
          {MODULE_GUIDES.map((mod) => {
            const Icon = mod.icon;
            return (
              <div
                key={mod.href}
                className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
              >
                <div className="flex items-start gap-3.5 min-w-0">
                  <div className="h-9 w-9 rounded-lg bg-subtle border border-line text-accent flex items-center justify-center shrink-0 mt-0.5">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="space-y-1 min-w-0">
                    <h3 className="text-[15px] font-medium text-ink">
                      {mod.name}
                    </h3>
                    <p className="text-[13.5px] text-body leading-relaxed">
                      {mod.plain}
                    </p>
                    <p className="text-[13px] text-muted bg-subtle/80 border border-line rounded-lg px-3 py-2 mt-2 leading-relaxed">
                      {mod.example}
                    </p>
                  </div>
                </div>
                <Link
                  href={mod.href}
                  className="inline-flex items-center gap-1 h-8 px-3 rounded-lg border border-line-strong bg-white hover:bg-subtle text-[13px] font-medium text-ink transition-colors shrink-0 self-start"
                >
                  Open
                  <ArrowRight className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                </Link>
              </div>
            );
          })}
        </div>
      </section>

      {/* Roles & Maker-Checker */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="text-[16px] font-medium text-ink">
            Team roles &amp; Maker–Checker controls
          </h2>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {ROLE_CARDS.map((r) => (
            <div
              key={r.role}
              className="rounded-xl border border-line bg-white p-4 space-y-1.5"
            >
              <div className="text-[14px] font-medium text-ink">{r.role}</div>
              <p className="text-[13px] text-muted leading-relaxed">
                {r.summary}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* FAQ */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <HelpCircle className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="text-[16px] font-medium text-ink">
            Common questions
          </h2>
        </div>
        <div className="rounded-2xl border border-line bg-white divide-y divide-line">
          {FAQ_ITEMS.map((item) => (
            <div key={item.q} className="p-5 space-y-1.5">
              <h3 className="text-[14px] font-medium text-ink">{item.q}</h3>
              <p className="text-[13.5px] text-muted leading-relaxed">
                {item.a}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Developer Resources (tucked cleanly at the bottom) */}
      <section className="rounded-2xl border border-line bg-subtle/60 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="h-9 w-9 rounded-lg bg-white border border-line text-ink flex items-center justify-center shrink-0">
            <Code2 className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="space-y-0.5">
            <h2 className="text-[14px] font-medium text-ink">
              For engineers &amp; ERP integrations
            </h2>
            <p className="text-[13px] text-muted">
              Manage API keys, signed HMAC webhooks, or inspect the raw OpenAPI
              3.1 specification.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/developer"
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-white border border-line-strong hover:bg-subtle text-[13px] font-medium text-ink transition-colors"
          >
            Developer Portal
            <ArrowRight className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
          </Link>
          <a
            href={`${API_BASE_URL}/openapi/v1`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-line-strong bg-white hover:bg-subtle text-[13px] font-medium text-muted hover:text-ink transition-colors"
          >
            OpenAPI JSON
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </section>
    </div>
  );
}
