"use client";

import React from "react";
import { AlertCircle, Check, ChevronRight } from "lucide-react";

export type FlowStepState = "done" | "active" | "attention" | "idle";

export interface ReconcileFlowStep {
  id: string;
  stepNumber: number;
  label: string;
  metric: string;
  detail: string;
  state: FlowStepState;
  onClick?: () => void;
}

const STATE_STYLES: Record<
  FlowStepState,
  { card: string; badge: string; metric: string }
> = {
  done: {
    card: "border-line bg-white hover:border-good-line",
    badge: "bg-good-soft text-good",
    metric: "text-good",
  },
  active: {
    card: "border-accent-line bg-accent-soft/35 hover:border-accent",
    badge: "bg-accent text-white",
    metric: "text-accent",
  },
  attention: {
    card: "border-bad-line bg-bad-soft/35 hover:border-bad",
    badge: "bg-bad-soft text-bad border border-bad-line",
    metric: "text-bad",
  },
  idle: {
    card: "border-line bg-white hover:border-line-strong",
    badge: "bg-sunken text-muted",
    metric: "text-muted",
  },
};

export function ReconcileFlowBar({ steps }: { steps: ReconcileFlowStep[] }) {
  return (
    <nav
      aria-label="Reconciliation workflow progress"
      className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3"
    >
      {steps.map((step, idx) => {
        const st = STATE_STYLES[step.state];
        const clickable = Boolean(step.onClick);
        const Comp = clickable ? "button" : "div";

        return (
          <Comp
            key={step.id}
            {...(clickable ? { type: "button", onClick: step.onClick } : {})}
            className={`group rounded-xl border px-3.5 py-3 text-left transition-colors flex items-center justify-between gap-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${st.card}`}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <span
                className={`mt-0.5 h-6 w-6 rounded-full text-[12px] font-mono font-medium flex items-center justify-center shrink-0 ${st.badge}`}
              >
                {step.state === "done" ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : step.state === "attention" ? (
                  <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  step.stepNumber
                )}
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-[12.5px] font-medium text-ink truncate">
                    {step.label}
                  </span>
                  <span
                    className={`text-[12px] font-mono font-medium shrink-0 ${st.metric}`}
                  >
                    {step.metric}
                  </span>
                </div>
                <div className="text-[12px] text-muted truncate mt-0.5">
                  {step.detail}
                </div>
              </div>
            </div>
            {clickable && idx < steps.length && (
              <ChevronRight
                className="h-3.5 w-3.5 text-faint group-hover:text-ink shrink-0 transition-colors"
                aria-hidden="true"
              />
            )}
          </Comp>
        );
      })}
    </nav>
  );
}
