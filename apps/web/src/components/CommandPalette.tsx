"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  FlaskConical,
  Moon,
  Search,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useTheme } from "./ThemeToggle";

export interface CommandNavItem {
  href: string;
  label: string;
  section: string;
  icon: LucideIcon;
}

interface CommandEntry {
  id: string;
  label: string;
  hint: string;
  group: "Navigate" | "Environment" | "Search";
  icon: LucideIcon;
  onSelect: () => void;
}

export function CommandPalette({
  open,
  onClose,
  navItems,
  demoEnv,
  onSwitchEnv,
  onNavigate,
  onSearchQuery,
}: {
  open: boolean;
  onClose: () => void;
  navItems: CommandNavItem[];
  demoEnv: "PRODUCTION" | "SANDBOX";
  onSwitchEnv: (env: "PRODUCTION" | "SANDBOX") => void;
  onNavigate: (href: string) => void;
  onSearchQuery: (query: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { theme, toggleTheme } = useTheme();

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const entries = useMemo<CommandEntry[]>(() => {
    const q = query.trim().toLowerCase();
    const list: CommandEntry[] = [];

    for (const item of navItems) {
      if (
        !q ||
        item.label.toLowerCase().includes(q) ||
        item.section.toLowerCase().includes(q) ||
        item.href.toLowerCase().includes(q)
      ) {
        list.push({
          id: `nav-${item.href}`,
          label: item.label,
          hint: item.section,
          group: "Navigate",
          icon: item.icon,
          onSelect: () => {
            onNavigate(item.href);
            onClose();
          },
        });
      }
    }

    const otherEnv = demoEnv === "PRODUCTION" ? "SANDBOX" : "PRODUCTION";
    const envLabel =
      otherEnv === "SANDBOX"
        ? "Switch to Sandbox (Practice Mode)"
        : "Switch to Production";
    if (
      !q ||
      envLabel.toLowerCase().includes(q) ||
      otherEnv.toLowerCase().includes(q) ||
      "environment".includes(q)
    ) {
      list.push({
        id: `env-${otherEnv}`,
        label: envLabel,
        hint: `Currently ${demoEnv}`,
        group: "Environment",
        icon: otherEnv === "SANDBOX" ? FlaskConical : ShieldCheck,
        onSelect: () => {
          onSwitchEnv(otherEnv);
          onClose();
        },
      });
    }

    const themeLabel =
      theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode";
    if (
      !q ||
      themeLabel.toLowerCase().includes(q) ||
      "theme".includes(q) ||
      "dark".includes(q) ||
      "light".includes(q)
    ) {
      list.push({
        id: "toggle-theme",
        label: themeLabel,
        hint: `Appearance · currently ${theme}`,
        group: "Environment",
        icon: theme === "dark" ? Sun : Moon,
        onSelect: () => {
          toggleTheme();
          onClose();
        },
      });
    }

    if (q) {
      list.push({
        id: `search-raw`,
        label: `Search “${query.trim()}” across records`,
        hint: "Routes to AR, AP, PG, Exceptions, or Audit",
        group: "Search",
        icon: Search,
        onSelect: () => {
          onSearchQuery(query.trim());
          onClose();
        },
      });
    }

    return list;
  }, [
    query,
    navItems,
    demoEnv,
    onSwitchEnv,
    onNavigate,
    onSearchQuery,
    onClose,
    theme,
    toggleTheme,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) =>
          entries.length === 0 ? 0 : (prev + 1) % entries.length
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) =>
          entries.length === 0
            ? 0
            : (prev - 1 + entries.length) % entries.length
        );
      } else if (e.key === "Enter") {
        const selected = entries[activeIndex];
        if (selected) {
          e.preventDefault();
          selected.onSelect();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, entries, activeIndex, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/30 flex items-start justify-center pt-[12vh] px-4 overscroll-contain"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-lg rounded-2xl bg-white border border-line shadow-xl overflow-hidden"
      >
        <div className="flex items-center gap-2.5 px-4 h-12 border-b border-line">
          <Search className="h-4 w-4 text-muted shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a workbench, switch environment, or search ID…"
            aria-label="Command palette search"
            className="flex-1 min-w-0 bg-transparent text-[14px] text-ink placeholder:text-muted focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="h-7 w-7 rounded-md flex items-center justify-center text-muted hover:text-ink hover:bg-subtle transition-colors"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[340px] overflow-y-auto overscroll-contain py-1.5">
          {entries.length === 0 ? (
            <div className="px-4 py-8 text-center text-[13px] text-muted">
              No matching pages or commands.
            </div>
          ) : (
            entries.map((entry, idx) => {
              const Icon = entry.icon;
              const active = idx === activeIndex;
              return (
                <button
                  key={entry.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={entry.onSelect}
                  className={`w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left transition-colors ${
                    active ? "bg-accent-soft/70 text-ink" : "text-body hover:bg-subtle"
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? "text-accent" : "text-muted"
                      }`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-ink truncate">
                        {entry.label}
                      </div>
                      <div className="text-[12px] text-muted truncate">
                        {entry.hint}
                      </div>
                    </div>
                  </div>
                  <ArrowRight
                    className={`h-3.5 w-3.5 shrink-0 ${
                      active ? "text-accent" : "text-faint"
                    }`}
                    aria-hidden="true"
                  />
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-line bg-subtle/60 flex items-center justify-between text-[11.5px] text-muted">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="font-mono px-1 py-0.5 rounded bg-white border border-line text-ink">
                ↑↓
              </kbd>{" "}
              move
            </span>
            <span>
              <kbd className="font-mono px-1 py-0.5 rounded bg-white border border-line text-ink">
                ↵
              </kbd>{" "}
              open
            </span>
            <span>
              <kbd className="font-mono px-1 py-0.5 rounded bg-white border border-line text-ink">
                Esc
              </kbd>{" "}
              close
            </span>
          </div>
          <span className="font-mono">{demoEnv}</span>
        </div>
      </div>
    </div>
  );
}
