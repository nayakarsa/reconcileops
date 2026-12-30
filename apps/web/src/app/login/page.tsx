"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  FileCheck2,
  Hash,
  Info,
  ShieldCheck,
} from "lucide-react";
import { BrandMark } from "@/components/BrandLogo";
import { ThemeToggle } from "@/components/ThemeToggle";
import {
  ApiError,
  SHOW_DEMO_UI,
  apiFetch,
  type AuthSessionResponse,
} from "@/lib/api";
import { useDemoContext } from "@/components/DemoContext";

type AuthMode = "login" | "register";
type RoleOption = "ANALYST" | "REVIEWER" | "ADMIN" | "VIEWER" | "DEVELOPER";

interface DemoRoleCard {
  email: string;
  title: string;
  subtitle: string;
  role: RoleOption;
}

const DEMO_ROLE_CARDS: DemoRoleCard[] = [
  {
    email: "analyst@reconcileops.id",
    title: "Analyst",
    subtitle: "Proposes matches",
    role: "ANALYST",
  },
  {
    email: "reviewer@reconcileops.id",
    title: "Reviewer",
    subtitle: "Approves proposals",
    role: "REVIEWER",
  },
  {
    email: "admin@reconcileops.id",
    title: "Admin",
    subtitle: "Policies",
    role: "ADMIN",
  },
  {
    email: "viewer@reconcileops.id",
    title: "Auditor",
    subtitle: "Read-only",
    role: "VIEWER",
  },
  {
    email: "dev@reconcileops.id",
    title: "Developer",
    subtitle: "API & webhooks",
    role: "DEVELOPER",
  },
];

export default function LoginPage() {
  const router = useRouter();
  const { loginWithSession, authUser } = useDemoContext();

  const [mode, setMode] = useState<AuthMode>("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState(
    SHOW_DEMO_UI ? "analyst@reconcileops.id" : ""
  );
  const [password, setPassword] = useState(SHOW_DEMO_UI ? "reconcile123" : "");
  const [showPassword, setShowPassword] = useState(false);
  const [keepSignedIn, setKeepSignedIn] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleQuickFill = (card: DemoRoleCard) => {
    setMode("login");
    setEmail(card.email);
    setPassword("reconcile123");
    setErrorMessage(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);

    try {
      const endpoint =
        mode === "login"
          ? "/internal/v1/auth/login"
          : "/internal/v1/auth/register";
      const payload =
        mode === "login"
          ? { email: email.trim(), password, keepSignedIn }
          : { email: email.trim(), password, name: name.trim(), role: "VIEWER" };

      const res = await apiFetch<AuthSessionResponse>(endpoint, {
        method: "POST",
        body: JSON.stringify(payload),
      });

      loginWithSession(res.token, res.user, keepSignedIn);
      const userRoles = res.user?.roles ?? [];
      const isDevOnly =
        userRoles.length > 0 &&
        userRoles.every((r) => r.toUpperCase() === "DEVELOPER");
      router.push(isDevOnly ? "/developer" : "/");
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
      } else if (err instanceof Error) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage("Authentication failed. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh bg-white grid grid-cols-1 lg:grid-cols-12">
      {/* Right White Sign-In Column (first on mobile, right on desktop) */}
      <div className="lg:order-2 lg:col-span-5 bg-white flex flex-col justify-between px-6 sm:px-12 py-8 lg:border-l lg:border-line">
        {/* Top Logo + Theme Toggle */}
        <div className="flex items-center justify-between gap-2">
          <Link href="/" className="inline-flex items-center gap-2.5">
            <BrandMark size="md" />
            <span className="text-[16px] font-medium tracking-tight text-ink">
              ReconcileOps
            </span>
          </Link>
          <ThemeToggle />
        </div>

        {/* Center Auth Form */}
        <div className="w-full max-w-[400px] mx-auto my-8">
          {authUser && (
            <div className="mb-5 rounded-lg border border-good-line bg-good-soft px-3.5 py-2.5 flex items-center justify-between gap-2 text-[13px] text-good">
              <span className="truncate">
                Signed in as <strong>{authUser.userName}</strong>
              </span>
              <Link href="/" className="font-medium underline shrink-0">
                Open app
              </Link>
            </div>
          )}

          <div className="mb-6">
            <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
              {mode === "login" ? "Welcome back" : "Create an account"}
            </h1>
            <p className="text-[14px] text-muted mt-1">
              {mode === "login"
                ? "Sign in to your finance workspace."
                : "Register a role-scoped account for maker-checker workflows."}
            </p>
          </div>

          {errorMessage && (
            <div className="mb-4 rounded-lg border border-bad-line bg-bad-soft px-3.5 py-2.5 flex items-start gap-2 text-[13px] text-bad">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "register" && (
              <div>
                <label
                  htmlFor="auth-name"
                  className="block text-[13px] font-medium text-ink mb-1.5"
                >
                  Full name
                </label>
                <input
                  id="auth-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Budi Santoso"
                  required
                  className="w-full h-10 rounded-lg border border-line-strong bg-white px-3 text-[14px] text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="block text-[13px] font-medium text-ink mb-1.5"
              >
                Work email
              </label>
              <input
                id="auth-email"
                name="email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="analyst@reconcileops.id"
                required
                className="w-full h-10 rounded-lg border border-line-strong bg-white px-3 text-[14px] text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>

            <div>
              <label
                htmlFor="auth-password"
                className="block text-[13px] font-medium text-ink mb-1.5"
              >
                Password
              </label>
              <div className="relative">
                <input
                  id="auth-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete={
                    mode === "login" ? "current-password" : "new-password"
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  required
                  minLength={mode === "register" ? 8 : 1}
                  className="w-full h-10 rounded-lg border border-line-strong bg-white pl-3 pr-10 text-[14px] text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-ink p-1"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              {mode === "register" && (
                <p className="mt-1.5 text-[12px] text-muted">
                  Minimum 8 characters; avoid common passwords.
                </p>
              )}
            </div>

            {mode === "register" && (
              <div className="rounded-lg border border-accent-soft bg-accent-soft px-3.5 py-2.5 flex items-start gap-2 text-[13px] text-accent">
                <Info className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  New accounts start with read-only Viewer access. A Workspace
                  Admin can assign Analyst or Reviewer roles.
                </span>
              </div>
            )}

            {mode === "login" && (
              <div className="flex items-center justify-between pt-0.5">
                <label className="inline-flex items-center gap-2 text-[13px] text-body cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={keepSignedIn}
                    onChange={(e) => setKeepSignedIn(e.target.checked)}
                    className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                  />
                  Keep me signed in on this device
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setErrorMessage(
                      SHOW_DEMO_UI
                        ? "Demo accounts use password reconcile123. Contact your workspace admin for production resets."
                        : "Contact your workspace admin to reset your password."
                    )
                  }
                  className="text-[13px] font-medium text-accent hover:text-accent-hover"
                >
                  Forgot password?
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-10 rounded-lg bg-accent hover:bg-accent-hover text-white text-[14px] font-medium transition-colors disabled:opacity-50"
            >
              {submitting
                ? mode === "login"
                  ? "Signing in…"
                  : "Creating account…"
                : mode === "login"
                ? "Sign in"
                : "Create account"}
            </button>
          </form>

          {/* Divider + 5 Demo Role Cards (3+2 grid) — only shown when SHOW_DEMO_UI is enabled */}
          {SHOW_DEMO_UI && (
            <div className="mt-6">
              <div className="relative flex items-center justify-center mb-4">
                <div className="w-full border-t border-line" />
                <span className="bg-white px-3 text-[12px] text-muted whitespace-nowrap">
                  or sign in with a demo role
                </span>
                <div className="w-full border-t border-line" />
              </div>

              <div className="grid grid-cols-3 gap-2">
                {DEMO_ROLE_CARDS.map((card) => {
                  const selected = mode === "login" && email === card.email;
                  return (
                    <button
                      key={card.email}
                      type="button"
                      onClick={() => handleQuickFill(card)}
                      className={`text-left rounded-lg border px-3 py-2.5 transition-colors relative ${
                        selected
                          ? "border-accent bg-accent-soft ring-1 ring-accent/20"
                          : "border-line bg-white hover:border-line-strong hover:bg-subtle"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={`text-[13px] font-medium ${
                            selected ? "text-accent" : "text-ink"
                          }`}
                        >
                          {card.title}
                        </span>
                        {selected && (
                          <CheckCircle2 className="h-3.5 w-3.5 text-accent shrink-0" />
                        )}
                      </div>
                      <div className="text-[12px] text-muted mt-0.5 leading-tight truncate">
                        {card.subtitle}
                      </div>
                    </button>
                  );
                })}

                {/* 6th slot: Password hint */}
                <div className="flex flex-col justify-center px-2 py-1 text-[12px] text-muted leading-snug">
                  <span>Password for all demo roles:</span>
                  <span className="font-mono text-ink font-medium">
                    reconcile123
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Links */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-line text-[13px]">
          <span className="text-muted">
            {mode === "login" ? (
              <>
                New here?{" "}
                <button
                  type="button"
                  onClick={() => {
                    setMode("register");
                    setErrorMessage(null);
                  }}
                  className="font-medium text-accent hover:text-accent-hover"
                >
                  Create an account
                </button>
              </>
            ) : (
              <>
                Already have an account?{" "}
                <button
                  type="button"
                  onClick={() => {
                    setMode("login");
                    setErrorMessage(null);
                  }}
                  className="font-medium text-accent hover:text-accent-hover"
                >
                  Sign in
                </button>
              </>
            )}
          </span>
        </div>
      </div>

      {/* Left Cool-Slate Visual Panel */}
      <div className="hidden lg:flex lg:order-1 lg:col-span-7 bg-canvas flex-col justify-center px-14 py-12">
        <div className="max-w-[560px] mx-auto w-full">
          <h2 className="text-[38px] font-medium tracking-[-0.03em] text-ink leading-[1.1]">
            Every rupiah, traced to its source.
          </h2>
          <p className="text-[16px] text-body mt-4 leading-relaxed max-w-[460px]">
            Bank credits, invoices, gateway settlements and contracts are matched
            deterministically, then approved by a second person.
          </p>

          {/* Reconciliation Split Diagram */}
          <div className="mt-10 relative">
            <div className="grid grid-cols-12 items-center gap-2">
              {/* Source Bank Credit Card */}
              <div className="col-span-5 rounded-2xl bg-white border border-line shadow-[0_1px_2px_rgba(20,22,31,0.05)] p-4">
                <div className="text-[11px] font-medium text-muted">
                  Bank credit, BCA
                </div>
                <div className="text-[13px] font-mono text-muted mt-0.5">
                  T-001
                </div>
                <div className="text-[18px] font-medium font-mono text-ink mt-1.5 tracking-tight">
                  Rp78.000.000
                </div>
                <div className="text-[12px] text-muted mt-1">
                  PT Contoh A, 20 Dec 2026
                </div>
              </div>

              {/* Connector + Tier 1 Split Pill */}
              <div className="col-span-2 flex flex-col items-center justify-center relative">
                <svg
                  viewBox="0 0 100 160"
                  className="w-full h-36 overflow-visible"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M 0 80 C 35 80, 55 32, 100 32"
                    stroke="#3352E8"
                    strokeOpacity="0.45"
                    strokeWidth="1.5"
                    strokeDasharray="3 3"
                  />
                  <path
                    d="M 0 80 C 35 80, 55 128, 100 128"
                    stroke="#3352E8"
                    strokeOpacity="0.45"
                    strokeWidth="1.5"
                    strokeDasharray="3 3"
                  />
                </svg>
                <span className="absolute px-2.5 py-1 rounded-full bg-accent text-white text-[11px] font-medium whitespace-nowrap shadow-sm">
                  Tier 1 split
                </span>
              </div>

              {/* Target Invoices */}
              <div className="col-span-5 space-y-4">
                <div className="rounded-2xl bg-white border border-line border-l-2 border-l-good shadow-[0_1px_2px_rgba(20,22,31,0.05)] p-4">
                  <div className="text-[11px] font-medium text-muted">
                    Invoice
                  </div>
                  <div className="text-[13px] font-mono text-muted mt-0.5">
                    INV-001
                  </div>
                  <div className="text-[18px] font-medium font-mono text-ink mt-1 tracking-tight">
                    Rp50.000.000
                  </div>
                  <div className="text-[12px] font-medium text-good mt-1">
                    Fully applied
                  </div>
                </div>

                <div className="rounded-2xl bg-white border border-line border-l-2 border-l-warn-solid shadow-[0_1px_2px_rgba(20,22,31,0.05)] p-4">
                  <div className="text-[11px] font-medium text-muted">
                    Invoice
                  </div>
                  <div className="text-[13px] font-mono text-muted mt-0.5">
                    INV-002
                  </div>
                  <div className="text-[18px] font-medium font-mono text-ink mt-1 tracking-tight">
                    Rp28.000.000
                  </div>
                  <div className="text-[12px] font-medium text-warn mt-1">
                    Rp2.000.000 still open
                  </div>
                </div>
              </div>
            </div>

            {/* Awaiting Reviewer Status Bar (Maker-Checker grammar) */}
            <div className="mt-8 rounded-2xl bg-white border surface-proposed px-4 py-3 flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-accent-soft text-accent border border-dashed border-accent-line text-[12px] font-medium shrink-0">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                Awaiting reviewer
              </span>
              <span className="text-[14px] text-body truncate">
                Proposed by <span className="font-mono text-ink">analyst-1</span>
              </span>
            </div>
          </div>

          {/* Bottom Trust Strip */}
          <div className="mt-8 flex flex-wrap items-center gap-6 text-[13.5px] text-body">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
              Maker-checker approvals
            </span>
            <span className="inline-flex items-center gap-1.5">
              <FileCheck2 className="h-4 w-4 text-accent" aria-hidden="true" />
              Append-only audit trail
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Hash className="h-4 w-4 text-accent" aria-hidden="true" />
              Integer IDR amounts
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
