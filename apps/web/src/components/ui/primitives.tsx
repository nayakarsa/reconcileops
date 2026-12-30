"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, X } from "lucide-react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-accent hover:bg-accent-hover text-white border border-transparent",
  secondary:
    "bg-white hover:bg-subtle text-ink border border-line-strong",
  ghost:
    "bg-transparent hover:bg-subtle text-body hover:text-ink border border-transparent",
  danger:
    "bg-bad hover:opacity-90 text-white border border-transparent",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: "h-8 px-2.5 text-[13px] rounded-lg gap-1.5",
  md: "h-9 px-3.5 text-[13px] rounded-lg gap-1.5",
  lg: "h-10 px-4 text-[14px] rounded-lg gap-2",
};

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-1 disabled:opacity-50 disabled:pointer-events-none ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`}
      {...props}
    />
  );
}

export type GovernanceTone = "approved" | "proposed" | "held" | "variance" | "neutral";

const GOVERNANCE_STYLES: Record<
  GovernanceTone,
  { badge: string; dot: string; rowBorder: string }
> = {
  approved: {
    badge: "bg-good-soft text-good border border-good-line/60",
    dot: "bg-good",
    rowBorder: "border-l-2 border-l-good",
  },
  proposed: {
    badge:
      "bg-accent-soft text-accent border border-dashed border-accent-line",
    dot: "bg-accent",
    rowBorder: "border-l-2 border-l-accent",
  },
  held: {
    badge: "bg-warn-soft text-warn border border-warn-line",
    dot: "bg-warn-solid",
    rowBorder: "border-l-2 border-l-warn-solid",
  },
  variance: {
    badge: "bg-bad-soft text-bad border border-bad-line",
    dot: "bg-bad",
    rowBorder: "border-l-2 border-l-bad",
  },
  neutral: {
    badge: "bg-subtle text-body border border-line",
    dot: "bg-faint",
    rowBorder: "border-l-2 border-l-transparent",
  },
};

export function GovernanceBadge({
  tone,
  children,
  showDot = false,
  className = "",
}: {
  tone: GovernanceTone;
  children: React.ReactNode;
  showDot?: boolean;
  className?: string;
}) {
  const style = GOVERNANCE_STYLES[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[12px] font-medium whitespace-nowrap ${style.badge} ${className}`}
    >
      {showDot && (
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 rounded-full shrink-0 ${style.dot}`}
        />
      )}
      {children}
    </span>
  );
}

export function governanceRowClass(tone: GovernanceTone): string {
  return GOVERNANCE_STYLES[tone].rowBorder;
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  maxWidthClass = "max-w-md",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  maxWidthClass?: string;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4 overscroll-contain"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${maxWidthClass} max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl bg-white border border-line shadow-xl p-5 space-y-4`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-[16px] font-medium text-ink">{title}</h2>
            {description && (
              <p className="text-[13px] text-muted mt-0.5">{description}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="h-8 w-8 rounded-md flex items-center justify-center text-muted hover:text-ink hover:bg-subtle transition-colors shrink-0"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}

export function Sheet({
  open,
  onClose,
  title,
  description,
  children,
  widthClass = "max-w-lg",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  widthClass?: string;
}) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      const frame = window.requestAnimationFrame(() => setVisible(true));
      return () => window.cancelAnimationFrame(frame);
    } else {
      setVisible(false);
      const timer = window.setTimeout(() => setMounted(false), 200);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!mounted || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex justify-end p-2.5 sm:p-3.5 overscroll-contain"
      aria-hidden={!visible}
    >
      {/* Backdrop */}
      <div
        onClick={onClose}
        className={`fixed inset-0 bg-black/40 backdrop-blur-[2px] transition-opacity duration-200 ${
          visible ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* Floating Inset Slide-over Panel */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{
          transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        className={`relative z-10 w-full ${widthClass} h-full rounded-2xl bg-white border border-line-strong/80 shadow-2xl ring-1 ring-black/5 dark:ring-white/5 overflow-hidden flex flex-col transition-[transform,opacity] duration-200 will-change-transform ${
          visible
            ? "translate-x-0 opacity-100"
            : "translate-x-8 opacity-0"
        }`}
      >
        <div className="px-6 py-4 border-b border-line bg-subtle/40 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 className="text-[16px] font-medium tracking-[-0.015em] text-ink">
              {title}
            </h2>
            {description && (
              <p className="text-[13px] text-muted mt-0.5 leading-snug">
                {description}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <kbd className="hidden sm:inline-flex items-center h-6 px-1.5 rounded border border-line bg-white text-[11px] font-mono text-muted">
              Esc
            </kbd>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close panel"
              className="h-8 w-8 rounded-lg flex items-center justify-center text-muted hover:text-ink hover:bg-subtle transition-colors"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}

export function TablePagination({
  totalItems,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 25, 50],
}: {
  totalItems: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  pageSizeOptions?: number[];
}) {
  if (totalItems === 0) return null;

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(totalItems, safePage * pageSize);

  return (
    <div className="px-4 py-3 border-t border-line bg-white flex flex-wrap items-center justify-between gap-3 text-[13px]">
      <div className="flex items-center gap-3 text-muted">
        <span>
          Showing{" "}
          <span className="font-mono font-medium text-ink">
            {startIdx}–{endIdx}
          </span>{" "}
          of{" "}
          <span className="font-mono font-medium text-ink">{totalItems}</span>
        </span>
        {onPageSizeChange && (
          <label className="inline-flex items-center gap-1.5">
            <span className="text-[12px] text-muted">Rows</span>
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="h-8 rounded-lg border border-line-strong bg-white px-2 text-[12.5px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onPageChange(safePage - 1)}
          disabled={safePage <= 1}
          aria-label="Previous page"
          className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-line-strong bg-white hover:bg-subtle text-ink text-[12.5px] font-medium transition-colors disabled:opacity-40 disabled:pointer-events-none"
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Prev
        </button>
        <span className="px-2.5 font-mono text-[12.5px] text-muted">
          {safePage} / {totalPages}
        </span>
        <button
          type="button"
          onClick={() => onPageChange(safePage + 1)}
          disabled={safePage >= totalPages}
          aria-label="Next page"
          className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-line-strong bg-white hover:bg-subtle text-ink text-[12.5px] font-medium transition-colors disabled:opacity-40 disabled:pointer-events-none"
        >
          Next
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
