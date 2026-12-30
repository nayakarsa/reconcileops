"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, ShieldAlert, X } from "lucide-react";

export interface BannerNotice {
  type: "success" | "error" | "forbidden";
  title: string;
  message: string;
}

const AUTO_DISMISS_MS = 5000;
const EXIT_DURATION_MS = 180;

export function StatusBanner({
  notice,
  onDismiss,
}: {
  notice: BannerNotice | null;
  onDismiss?: () => void;
}) {
  const [rendered, setRendered] = useState<BannerNotice | null>(notice);
  const [visible, setVisible] = useState(false);
  const [paused, setPaused] = useState(false);
  const exitTimerRef = useRef<number | null>(null);

  const startDismiss = useCallback(() => {
    setVisible(false);
    if (exitTimerRef.current) window.clearTimeout(exitTimerRef.current);
    exitTimerRef.current = window.setTimeout(() => {
      setRendered(null);
      onDismiss?.();
    }, EXIT_DURATION_MS);
  }, [onDismiss]);

  useEffect(() => {
    if (exitTimerRef.current) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (notice) {
      setRendered(notice);
      setPaused(false);
      const frame = window.requestAnimationFrame(() => {
        setVisible(true);
      });
      return () => window.cancelAnimationFrame(frame);
    } else {
      setVisible(false);
      exitTimerRef.current = window.setTimeout(() => {
        setRendered(null);
      }, EXIT_DURATION_MS);
    }
  }, [notice]);

  useEffect(() => {
    if (!rendered || !visible || rendered.type !== "success" || paused) return;
    const timer = window.setTimeout(() => {
      startDismiss();
    }, AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [rendered, visible, paused, startDismiss]);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current) window.clearTimeout(exitTimerRef.current);
    };
  }, []);

  if (!rendered) return null;

  const isSuccess = rendered.type === "success";
  const accentClasses = isSuccess
    ? "border-l-good"
    : "border-l-bad";
  const iconBgClasses = isSuccess
    ? "bg-good-soft text-good"
    : "bg-bad-soft text-bad";

  const Icon = isSuccess
    ? CheckCircle2
    : rendered.type === "forbidden"
    ? ShieldAlert
    : AlertCircle;

  return (
    <div
      role={isSuccess ? "status" : "alert"}
      aria-live={isSuccess ? "polite" : "assertive"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      style={{
        transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
      }}
      className={`fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[min(440px,calc(100vw-2rem))] rounded-xl border border-line border-l-4 ${accentClasses} bg-white shadow-xl overflow-hidden transition-[transform,opacity] duration-200 will-change-transform ${
        visible
          ? "opacity-100 translate-y-0 scale-100"
          : "opacity-0 -translate-y-3 scale-[0.97] pointer-events-none"
      }`}
    >
      <div className="px-4 py-3 flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`h-7 w-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${iconBgClasses}`}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="text-[13.5px] font-medium text-ink leading-snug">
              {rendered.title}
            </div>
            <div className="text-[12.5px] text-body mt-0.5 leading-relaxed break-words">
              {rendered.message}
            </div>
          </div>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={startDismiss}
            className="h-7 w-7 rounded-md flex items-center justify-center text-muted hover:text-ink hover:bg-subtle transition-colors shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {isSuccess && (
        <div className="h-[2px] w-full bg-subtle overflow-hidden">
          <div
            key={`${rendered.title}-${rendered.message}`}
            style={{
              animation: `toast-progress ${AUTO_DISMISS_MS}ms linear forwards`,
              animationPlayState: paused ? "paused" : "running",
              transformOrigin: "left center",
            }}
            className="h-full w-full bg-good/70"
          />
        </div>
      )}
    </div>
  );
}
