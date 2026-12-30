"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  GitBranch,
  Layers,
  Plus,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import { ApiError, apiFetch } from "@/lib/api";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { BrandMark } from "@/components/BrandLogo";
import { ThemeToggle } from "@/components/ThemeToggle";
import type {
  AutomationFlowRecord,
  AutomationFlowTemplate,
  DeveloperFlowsResponse,
} from "@/features/developer/types";
import { StepKindIcon } from "@/features/developer/components/FlowPrimitives";

const TRIGGER_OPTIONS = [
  {
    value: "api.batch.received",
    label: "API Batch Received",
    description: "Runs when your ERP or backend pushes a canonical JSON batch.",
  },
  {
    value: "csv.uploaded",
    label: "Spreadsheet Uploaded (CSV / Excel)",
    description: "Runs when Finance commits a bank statement or invoice spreadsheet.",
  },
  {
    value: "settlement.file.received",
    label: "Gateway Settlement Received",
    description: "Runs when a payment gateway payout batch arrives for clearing.",
  },
  {
    value: "document.extracted",
    label: "PDF / Document Extracted",
    description: "Runs after AI document extraction produces structured draft fields.",
  },
  {
    value: "contract.approved",
    label: "Contract Version Approved",
    description: "Runs when a Reviewer approves new commercial contract terms.",
  },
  {
    value: "case.opened",
    label: "Exception Case Opened",
    description: "Runs when a variance or short-shipment exception is opened.",
  },
] as const;

type StudioStep = 1 | 2 | 3;

const STUDIO_STEPS: Array<{
  id: StudioStep;
  title: string;
  subtitle: string;
}> = [
  {
    id: 1,
    title: "Configure flow",
    subtitle: "Name and trigger event",
  },
  {
    id: 2,
    title: "Choose blueprint",
    subtitle: "Blank or tested template",
  },
  {
    id: 3,
    title: "Review & create",
    subtitle: "Verify pipeline and open builder",
  },
];

export default function NewAutomationFlowStudioPage() {
  const router = useRouter();
  const { demoUser, demoEnv, authUser, activeUserMeta } = useDemoContext();

  const [step, setStep] = useState<StudioStep>(1);
  const [name, setName] = useState("");
  const [trigger, setTrigger] = useState<string>("api.batch.received");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(
    null
  );
  const [templates, setTemplates] = useState<AutomationFlowTemplate[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<BannerNotice | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingTemplates(true);
    apiFetch<DeveloperFlowsResponse>("/internal/v1/developer/flows", {
      demoUser,
      demoEnv,
    })
      .then((res) => {
        if (!active) return;
        setTemplates(res.templates ?? []);
      })
      .catch(() => {
        if (!active) return;
        setTemplates([]);
      })
      .finally(() => {
        if (active) setLoadingTemplates(false);
      });
    return () => {
      active = false;
    };
  }, [demoUser, demoEnv]);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === selectedTemplateId) ?? null,
    [templates, selectedTemplateId]
  );

  const selectedTriggerMeta =
    TRIGGER_OPTIONS.find((t) => t.value === trigger) ?? TRIGGER_OPTIONS[0];

  const previewSteps = useMemo(() => {
    if (selectedTemplate) return selectedTemplate.steps;
    return [
      {
        id: "preview-1",
        kind: "TRIGGER" as const,
        title: selectedTriggerMeta.label,
        subtitle: selectedTriggerMeta.description,
      },
      {
        id: "preview-2",
        kind: "VALIDATE" as const,
        title: "Validate schema & IDR invariants",
        subtitle: "Integer IDR check, formula guard, and deduplication",
      },
      {
        id: "preview-3",
        kind: "ACTION" as const,
        title: "Wait for Reviewer approval",
        subtitle: "Maker–Checker sign-off required before posting to ledger",
      },
    ];
  }, [selectedTemplate, selectedTriggerMeta]);

  const handleSelectTemplate = (tpl: AutomationFlowTemplate | null) => {
    if (!tpl) {
      setSelectedTemplateId(null);
      return;
    }
    setSelectedTemplateId(tpl.id);
    if (!name.trim()) {
      setName(tpl.name);
    }
    if (tpl.trigger) {
      setTrigger(tpl.trigger);
    }
  };

  const canProceedFromStep1 = name.trim().length >= 2;

  const handleCreate = async () => {
    if (!canProceedFromStep1 || submitting) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ flow: AutomationFlowRecord }>(
        "/internal/v1/developer/flows",
        {
          method: "POST",
          body: JSON.stringify({
            name: name.trim(),
            trigger: trigger.trim(),
            ...(selectedTemplateId ? { templateId: selectedTemplateId } : {}),
          }),
          demoUser,
          demoEnv,
        }
      );
      router.push(
        `/developer?tab=flows&flow=${encodeURIComponent(res.flow.id)}`
      );
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Could not create flow",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const actorName = authUser?.userName || activeUserMeta.name;

  return (
    <div className="h-dvh flex flex-col bg-canvas text-ink overflow-hidden">
      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* Full-Screen Studio Top Bar */}
      <header className="h-14 shrink-0 bg-white border-b border-line px-4 sm:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/developer?tab=flows"
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-line-strong bg-white hover:bg-subtle text-[13px] font-medium text-ink transition-colors shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
            <span className="hidden sm:inline">Exit studio</span>
          </Link>

          <span className="h-4 w-px bg-line shrink-0" />

          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark size="sm" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[14px] font-medium text-ink truncate">
                  {name.trim() || "Untitled automation flow"}
                </span>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-sunken text-muted text-[11px] font-medium shrink-0">
                  Draft
                </span>
              </div>
              <div className="text-[11.5px] text-muted hidden sm:block">
                Flow Studio · {selectedTriggerMeta.label}
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[12px] font-medium border ${
              demoEnv === "SANDBOX"
                ? "bg-warn-soft border-warn-line text-warn"
                : "bg-subtle border-line text-body"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                demoEnv === "SANDBOX" ? "bg-warn-solid" : "bg-good"
              }`}
              aria-hidden="true"
            />
            {demoEnv}
          </span>
          <ThemeToggle />
        </div>
      </header>

      {/* Main 3-Column Studio Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[248px_minmax(0,1fr)_340px] overflow-hidden">
        {/* Left Stepper Rail */}
        <aside className="hidden lg:flex flex-col justify-between bg-white border-r border-line p-4 overflow-y-auto">
          <nav aria-label="Flow studio steps" className="space-y-1.5">
            {STUDIO_STEPS.map((s) => {
              const isActive = step === s.id;
              const isDone = step > s.id;
              const clickable = s.id === 1 || canProceedFromStep1;
              return (
                <button
                  key={s.id}
                  type="button"
                  disabled={!clickable}
                  onClick={() => clickable && setStep(s.id)}
                  className={`w-full rounded-xl border px-3 py-3 text-left transition-colors flex items-start gap-3 disabled:opacity-45 ${
                    isActive
                      ? "border-accent bg-accent-soft/50"
                      : "border-transparent hover:bg-subtle"
                  }`}
                >
                  <span
                    className={`mt-0.5 h-6 w-6 rounded-full text-[12px] font-mono font-medium flex items-center justify-center shrink-0 ${
                      isDone
                        ? "bg-good-soft text-good"
                        : isActive
                        ? "bg-accent text-white"
                        : "bg-sunken text-muted"
                    }`}
                  >
                    {isDone ? (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      s.id
                    )}
                  </span>
                  <div className="min-w-0">
                    <div
                      className={`text-[13.5px] font-medium leading-snug ${
                        isActive ? "text-ink" : "text-body"
                      }`}
                    >
                      {s.title}
                    </div>
                    <div className="text-[12px] text-muted mt-0.5">
                      {s.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </nav>

          <div className="rounded-xl border border-line bg-subtle/60 p-3.5 text-[12px] text-muted space-y-1">
            <div className="flex items-center gap-1.5 font-medium text-ink">
              <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              Maker–Checker enforced
            </div>
            <p className="leading-relaxed">
              Every new flow starts in Draft and requires Reviewer approval
              before activating in Production.
            </p>
          </div>
        </aside>

        {/* Center Main Canvas */}
        <main className="flex-1 min-w-0 overflow-y-auto bg-canvas/50 p-5 sm:p-8">
          <div className="max-w-2xl mx-auto space-y-6">
            {/* Mobile compact step bar */}
            <div className="flex lg:hidden items-center gap-2 text-[12.5px]">
              {STUDIO_STEPS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  disabled={s.id > 1 && !canProceedFromStep1}
                  onClick={() => setStep(s.id)}
                  className={`flex-1 py-1.5 px-2.5 rounded-lg border font-medium transition-colors disabled:opacity-40 ${
                    step === s.id
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-line bg-white text-muted"
                  }`}
                >
                  {s.id}. {s.title}
                </button>
              ))}
            </div>

            {step === 1 && (
              <section className="rounded-2xl border border-line bg-white p-6 sm:p-7 space-y-6">
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-[12px] font-medium text-accent">
                    <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                    Step 1 of 3
                  </div>
                  <h1 className="text-[22px] font-medium tracking-tight text-ink">
                    Configure flow identity &amp; trigger
                  </h1>
                  <p className="text-[13.5px] text-muted">
                    Give this workflow a clear name and choose which workspace
                    event kicks it off.
                  </p>
                </div>

                <div className="space-y-5">
                  <div>
                    <label
                      htmlFor="studio-flow-name"
                      className="block text-[13px] font-medium text-ink mb-1.5"
                    >
                      Flow name
                    </label>
                    <input
                      id="studio-flow-name"
                      type="text"
                      required
                      minLength={2}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Mandiri Bank Credit -> AR Deterministic Match"
                      className="w-full h-10 rounded-lg border border-line-strong bg-white px-3.5 text-[14px] text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                    />
                  </div>

                  <div className="space-y-2">
                    <label
                      htmlFor="studio-flow-trigger"
                      className="block text-[13px] font-medium text-ink"
                    >
                      Trigger event
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {TRIGGER_OPTIONS.map((opt) => {
                        const selected = trigger === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setTrigger(opt.value)}
                            className={`rounded-xl border p-3.5 text-left transition-colors space-y-1 ${
                              selected
                                ? "border-accent bg-accent-soft/50 ring-1 ring-accent/20"
                                : "border-line bg-white hover:border-line-strong hover:bg-subtle/60"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[13px] font-medium text-ink">
                                {opt.label}
                              </span>
                              {selected && (
                                <Check
                                  className="h-3.5 w-3.5 text-accent shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                            </div>
                            <p className="text-[12px] text-muted leading-snug">
                              {opt.description}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </section>
            )}

            {step === 2 && (
              <section className="rounded-2xl border border-line bg-white p-6 sm:p-7 space-y-5">
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-[12px] font-medium text-accent">
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    Step 2 of 3
                  </div>
                  <h1 className="text-[22px] font-medium tracking-tight text-ink">
                    Choose a starting blueprint
                  </h1>
                  <p className="text-[13.5px] text-muted">
                    Start blank or pre-populate steps from a tested reconciliation
                    template. You can edit every step afterwards.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => handleSelectTemplate(null)}
                    className={`rounded-xl border p-4 text-left transition-colors space-y-1.5 ${
                      selectedTemplateId === null
                        ? "border-accent bg-accent-soft/50 ring-1 ring-accent/20"
                        : "border-line hover:border-line-strong hover:bg-subtle/60"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-medium text-ink">
                        Blank flow
                      </span>
                      {selectedTemplateId === null && (
                        <Check
                          className="h-4 w-4 text-accent shrink-0"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    <p className="text-[12.5px] text-muted leading-snug">
                      Start from scratch with your chosen trigger and add
                      validation, matching, or webhook steps manually.
                    </p>
                  </button>

                  {loadingTemplates ? (
                    <div className="rounded-xl border border-line p-4 text-[13px] text-muted">
                      Loading templates…
                    </div>
                  ) : (
                    templates.map((tpl) => {
                      const active = selectedTemplateId === tpl.id;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => handleSelectTemplate(tpl)}
                          className={`rounded-xl border p-4 text-left transition-colors space-y-1.5 ${
                            active
                              ? "border-accent bg-accent-soft/50 ring-1 ring-accent/20"
                              : "border-line hover:border-line-strong hover:bg-subtle/60"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13.5px] font-medium text-ink truncate">
                              {tpl.name}
                            </span>
                            {active ? (
                              <Check
                                className="h-4 w-4 text-accent shrink-0"
                                aria-hidden="true"
                              />
                            ) : (
                              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-sunken text-muted shrink-0">
                                {tpl.domain}
                              </span>
                            )}
                          </div>
                          <p className="text-[12.5px] text-muted leading-snug line-clamp-2">
                            {tpl.description}
                          </p>
                        </button>
                      );
                    })
                  )}
                </div>
              </section>
            )}

            {step === 3 && (
              <section className="rounded-2xl border border-line bg-white p-6 sm:p-7 space-y-5">
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-[12px] font-medium text-accent">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    Step 3 of 3
                  </div>
                  <h1 className="text-[22px] font-medium tracking-tight text-ink">
                    Review &amp; create draft flow
                  </h1>
                  <p className="text-[13.5px] text-muted">
                    Confirm the configuration below. Creating opens the visual
                    builder immediately so you can test-run in Sandbox.
                  </p>
                </div>

                <dl className="divide-y divide-line rounded-xl border border-line overflow-hidden text-[13.5px]">
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <dt className="text-muted">Flow name</dt>
                    <dd className="font-medium text-ink text-right">{name.trim()}</dd>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <dt className="text-muted">Trigger event</dt>
                    <dd className="font-medium text-ink text-right">
                      {selectedTriggerMeta.label}
                    </dd>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <dt className="text-muted">Blueprint</dt>
                    <dd className="font-medium text-ink text-right">
                      {selectedTemplate ? selectedTemplate.name : "Blank flow"}
                    </dd>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <dt className="text-muted">Initial status</dt>
                    <dd className="font-mono text-[12.5px] text-body">DRAFT</dd>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <dt className="text-muted">Environment</dt>
                    <dd className="font-mono text-[12.5px] text-body">{demoEnv}</dd>
                  </div>
                </dl>
              </section>
            )}
          </div>
        </main>

        {/* Right Live Summary & Pipeline Preview Rail */}
        <aside className="hidden lg:flex flex-col bg-white border-l border-line p-5 overflow-y-auto space-y-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
              <GitBranch className="h-4 w-4 text-accent" aria-hidden="true" />
              Flow summary
            </div>
            <span className="text-[11.5px] font-mono px-2 py-0.5 rounded-full bg-subtle border border-line text-muted">
              {previewSteps.length} steps
            </span>
          </div>

          <div className="space-y-0">
            {previewSteps.map((s, idx) => (
              <div key={s.id} className="flex flex-col items-center">
                <div className="w-full rounded-xl border border-line bg-subtle/40 p-3 flex items-start gap-2.5">
                  <StepKindIcon kind={s.kind} />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-ink truncate">
                      {s.title}
                    </div>
                    <div className="text-[11.5px] text-muted leading-snug mt-0.5">
                      {s.subtitle}
                    </div>
                  </div>
                </div>
                {idx < previewSteps.length - 1 && (
                  <div className="w-px h-4 bg-line-strong" aria-hidden="true" />
                )}
              </div>
            ))}
          </div>

          <dl className="pt-4 border-t border-line space-y-2.5 text-[12.5px]">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted">Status</dt>
              <dd className="font-medium text-ink">Draft</dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted">Created by</dt>
              <dd className="font-medium text-ink truncate max-w-[170px]">
                {actorName.replace(/\s*\(.*\)$/, "")}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted">Approval</dt>
              <dd className="font-medium text-accent">Reviewer required</dd>
            </div>
          </dl>
        </aside>
      </div>

      {/* Sticky Studio Bottom Action Bar */}
      <footer className="h-16 shrink-0 bg-white border-t border-line px-4 sm:px-6 flex items-center justify-between gap-4">
        <div className="text-[12.5px] text-muted">
          Step <span className="font-mono font-medium text-ink">{step}</span> of 3
        </div>
        <div className="flex items-center gap-2.5">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => setStep((prev) => (prev > 1 ? ((prev - 1) as StudioStep) : prev))}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-line-strong bg-white hover:bg-subtle text-[13px] font-medium text-ink transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
              Back
            </button>
          ) : (
            <Link
              href="/developer?tab=flows"
              className="inline-flex items-center h-9 px-3.5 rounded-lg border border-line-strong bg-white hover:bg-subtle text-[13px] font-medium text-ink transition-colors"
            >
              Cancel
            </Link>
          )}

          {step < 3 ? (
            <button
              type="button"
              disabled={step === 1 && !canProceedFromStep1}
              onClick={() => setStep((prev) => (prev < 3 ? ((prev + 1) as StudioStep) : prev))}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              {step === 1 ? "Next: Choose blueprint" : "Next: Review & create"}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting || !canProceedFromStep1}
              onClick={() => void handleCreate()}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {submitting ? "Creating flow…" : "Create & open builder"}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
