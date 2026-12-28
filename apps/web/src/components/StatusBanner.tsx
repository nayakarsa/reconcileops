"use client";

import React from "react";
import { AlertCircle, CheckCircle2, ShieldAlert, X } from "lucide-react";

export interface BannerNotice {
  type: "success" | "error" | "forbidden";
  title: string;
  message: string;
}

export function StatusBanner({
  notice,
  onDismiss,
}: {
  notice: BannerNotice | null;
  onDismiss?: () => void;
}) {
  if (!notice) return null;

  const styles =
    notice.type === "success"
      ? "bg-good-soft border-good-line text-good"
      : notice.type === "forbidden"
      ? "bg-bad-soft border-bad-line text-bad"
      : "bg-bad-soft border-bad-line text-bad";

  const Icon =
    notice.type === "success"
      ? CheckCircle2
      : notice.type === "forbidden"
      ? ShieldAlert
      : AlertCircle;

  return (
    <div
      role="alert"
      className={`rounded-lg border px-4 py-3 flex items-start justify-between gap-3 ${styles}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <Icon className="h-4 w-4 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="text-[14px] font-medium leading-snug">{notice.title}</div>
          <div className="text-[13px] mt-0.5 leading-relaxed break-words opacity-90">
            {notice.message}
          </div>
        </div>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="p-1 rounded hover:bg-black/5 transition-colors shrink-0"
          aria-label="Dismiss message"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
