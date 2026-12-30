"use client";

import React from "react";
import { CheckCircle2, GitBranch, Play, Sliders, Zap } from "lucide-react";
import { GovernanceBadge } from "@/components/ui/primitives";
import type { AutomationFlowStatus, AutomationStepKind } from "../types";

export function formatShortTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

export function renderColoredJson(value: unknown): React.ReactNode {
  const json = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  const lines = json.split("\n");
  return lines.map((line, idx) => {
    const parts = line.split(
      /("(?:\\.|[^"\\])*":|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?)/g
    );
    return (
      <div key={idx} className="flex leading-relaxed">
        <span className="w-7 shrink-0 select-none text-right pr-3 text-faint">
          {idx + 1}
        </span>
        <span className="whitespace-pre">
          {parts.map((part, pIdx) => {
            if (!part) return null;
            if (/^".*":$/.test(part)) {
              return (
                <span key={pIdx} className="text-accent">
                  {part}
                </span>
              );
            }
            if (/^".*"$/.test(part)) {
              return (
                <span key={pIdx} className="text-good">
                  {part}
                </span>
              );
            }
            if (/^(true|false|null)$/.test(part)) {
              return (
                <span key={pIdx} className="text-bad">
                  {part}
                </span>
              );
            }
            if (/^-?\d+(?:\.\d+)?$/.test(part)) {
              return (
                <span key={pIdx} className="text-warn">
                  {part}
                </span>
              );
            }
            return (
              <span key={pIdx} className="text-body">
                {part}
              </span>
            );
          })}
        </span>
      </div>
    );
  });
}

export function FlowStatusPill({
  status,
}: {
  status: AutomationFlowStatus | string;
}) {
  if (status === "ACTIVE") {
    return <GovernanceBadge tone="approved">Active</GovernanceBadge>;
  }
  if (status === "NEEDS_ATTENTION") {
    return <GovernanceBadge tone="held">Needs attention</GovernanceBadge>;
  }
  if (status === "PENDING_APPROVAL") {
    return (
      <GovernanceBadge tone="proposed" showDot>
        Pending approval
      </GovernanceBadge>
    );
  }
  return (
    <GovernanceBadge tone="neutral">
      {status === "DRAFT" ? "Draft" : status}
    </GovernanceBadge>
  );
}

export function StepKindIcon({ kind }: { kind: AutomationStepKind }) {
  if (kind === "TRIGGER") {
    return (
      <div className="h-8 w-8 rounded-lg bg-accent-soft text-accent flex items-center justify-center shrink-0">
        <Zap className="h-4 w-4" aria-hidden="true" />
      </div>
    );
  }
  if (kind === "VALIDATE") {
    return (
      <div className="h-8 w-8 rounded-lg bg-sunken text-body flex items-center justify-center shrink-0">
        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
      </div>
    );
  }
  if (kind === "TRANSFORM") {
    return (
      <div className="h-8 w-8 rounded-lg bg-sunken text-body flex items-center justify-center shrink-0">
        <Sliders className="h-4 w-4" aria-hidden="true" />
      </div>
    );
  }
  if (kind === "CONDITION") {
    return (
      <div className="h-8 w-8 rounded-lg bg-sunken text-body flex items-center justify-center shrink-0">
        <GitBranch className="h-4 w-4" aria-hidden="true" />
      </div>
    );
  }
  return (
    <div className="h-8 w-8 rounded-lg bg-good-soft text-good flex items-center justify-center shrink-0">
      <Play className="h-4 w-4" aria-hidden="true" />
    </div>
  );
}
