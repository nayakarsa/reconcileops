"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Check,
  KeyRound,
  Moon,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { applyTheme, useTheme } from "@/components/ThemeToggle";

type ProfileTab = "profile" | "appearance" | "security";

function getInitials(name?: string | null): string {
  const words = (name ?? "")
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "RO";
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return words[0].slice(0, 2).toUpperCase();
}

export default function ProfilePage() {
  const router = useRouter();
  const {
    demoUser,
    demoEnv,
    authUser,
    activeUserMeta,
    workspaceName,
    refreshAuthSession,
    logoutSession,
  } = useDemoContext();
  const { theme, mounted: themeMounted } = useTheme();

  const [activeTab, setActiveTab] = useState<ProfileTab>("profile");
  const [notice, setNotice] = useState<BannerNotice | null>(null);

  const currentName =
    authUser?.userName ||
    (authUser as { name?: string } | null)?.name ||
    activeUserMeta.name;
  const email = authUser?.email || demoUser;
  const roles =
    authUser && authUser.roles.length > 0
      ? authUser.roles
      : [activeUserMeta.role];
  const upperRoles = roles.map((r) => r.toUpperCase());
  const userId = authUser?.userId || demoUser;
  const status = authUser?.status || "ACTIVE";

  const [displayName, setDisplayName] = useState(currentName);
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);

  useEffect(() => {
    setDisplayName(currentName);
  }, [currentName]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = displayName.trim();
    if (trimmed.length < 2) {
      setNotice({
        type: "error",
        title: "Display name is too short",
        message: "Enter at least 2 characters for your display name.",
      });
      return;
    }
    setSavingProfile(true);
    setNotice(null);
    try {
      await apiFetch<{ ok: boolean }>("/internal/v1/auth/profile", {
        method: "PATCH",
        body: JSON.stringify({ name: trimmed }),
        demoUser,
        demoEnv,
      });
      await refreshAuthSession();
      setNotice({
        type: "success",
        title: "Display name saved",
        message: `Your name is now displayed as ${trimmed}.`,
      });
    } catch (err) {
      setNotice({
        type: "error",
        title: "Could not update profile",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      setNotice({
        type: "error",
        title: "Password too short",
        message: "New password must be at least 8 characters.",
      });
      return;
    }
    if (newPassword !== confirmPassword) {
      setNotice({
        type: "error",
        title: "Passwords do not match",
        message: "Confirm password must match the new password.",
      });
      return;
    }
    setSavingPassword(true);
    setNotice(null);
    try {
      await apiFetch("/internal/v1/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
        demoUser,
        demoEnv,
      });
      await logoutSession();
      router.replace("/login");
    } catch (err) {
      setNotice({
        type: "error",
        title: "Could not update password",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setSavingPassword(false);
    }
  };

  const shortName = currentName.replace(/\s*\(.*\)$/, "").trim() || currentName;
  const initials = getInitials(shortName);

  const isAdmin = upperRoles.includes("ADMIN");
  const isAnalyst = upperRoles.includes("ANALYST");
  const isReviewer = upperRoles.includes("REVIEWER");
  const isDeveloper = upperRoles.includes("DEVELOPER");

  const capabilities = [
    {
      label: "Upload files & propose matches (Maker)",
      allowed: isAnalyst || isAdmin,
    },
    {
      label: "Approve or reject proposals (Checker)",
      allowed: isReviewer,
    },
    {
      label: "Manage members & workspace policies",
      allowed: isAdmin,
    },
    {
      label: "API keys, webhooks & automation flows",
      allowed: isDeveloper || isAdmin,
    },
    {
      label: "Self-approve own financial proposals",
      allowed: false,
    },
  ];

  return (
    <div className="space-y-6">
      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* Page Header — native ReconcileOps Operate style */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
            Profile &amp; preferences
          </h1>
          <p className="text-[14px] text-muted mt-0.5">
            Manage your display name, theme preference, and password for{" "}
            <span className="text-ink font-medium">{workspaceName}</span>.
          </p>
        </div>
        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-line bg-subtle text-[12.5px] text-body">
          <span
            className={`h-2 w-2 rounded-full ${
              status === "ACTIVE" ? "bg-good" : "bg-warn-solid"
            }`}
            aria-hidden="true"
          />
          <span className="font-medium text-ink">
            {status === "ACTIVE" ? "Active" : status}
          </span>
          <span className="text-faint">·</span>
          <span className="font-mono text-muted">{demoEnv}</span>
        </div>
      </header>

      {/* Clean Underline Tabs */}
      <div className="border-b border-line flex items-center gap-6">
        {(
          [
            { id: "profile", label: "Profile" },
            { id: "appearance", label: "Appearance" },
            { id: "security", label: "Password & security" },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`pb-2.5 text-[14px] font-medium border-b-2 transition-colors -mb-px ${
                active
                  ? "border-accent text-ink"
                  : "border-transparent text-muted hover:text-ink"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: PROFILE */}
      {activeTab === "profile" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Main Ledger-Style Settings Table */}
          <form
            onSubmit={handleSaveProfile}
            className="lg:col-span-8 rounded-2xl border border-line bg-white overflow-hidden divide-y divide-line"
          >
            {/* Identity strip */}
            <div className="px-5 py-4 bg-subtle/60 flex items-center gap-3.5">
              <div className="h-11 w-11 rounded-full bg-accent-soft text-accent border border-accent-line/50 text-[15px] font-medium flex items-center justify-center shrink-0">
                {initials}
              </div>
              <div className="min-w-0">
                <div className="text-[15px] font-medium text-ink truncate">
                  {currentName}
                </div>
                <div className="text-[12.5px] font-mono text-muted truncate">
                  {email}
                </div>
              </div>
            </div>

            {/* Editable Display Name Row */}
            <div className="px-5 py-4 grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
              <div className="sm:col-span-4">
                <label
                  htmlFor="profile-display-name"
                  className="block text-[13.5px] font-medium text-ink"
                >
                  Display name
                </label>
                <p className="text-[12px] text-muted mt-0.5">
                  Shown in greetings, proposals, and audit logs.
                </p>
              </div>
              <div className="sm:col-span-8 flex flex-wrap sm:flex-nowrap items-center gap-2">
                <input
                  id="profile-display-name"
                  name="displayName"
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="e.g. Dewi Kusuma"
                  className="flex-1 min-w-[200px] h-9 rounded-lg border border-line-strong bg-white px-3 text-[13.5px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                />
                <button
                  type="submit"
                  disabled={
                    savingProfile ||
                    displayName.trim() === currentName.trim()
                  }
                  className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50 shrink-0"
                >
                  {savingProfile ? "Saving…" : "Save"}
                </button>
              </div>
            </div>

            {/* Read-only Metadata Rows */}
            <div className="px-5 py-4 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
              <div className="sm:col-span-4 text-[13.5px] font-medium text-ink">
                Work email
              </div>
              <div className="sm:col-span-8 text-[13.5px] font-mono text-body">
                {email}
              </div>
            </div>

            <div className="px-5 py-4 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
              <div className="sm:col-span-4 text-[13.5px] font-medium text-ink">
                Workspace
              </div>
              <div className="sm:col-span-8 flex items-center justify-between gap-2">
                <span className="text-[13.5px] text-body">{workspaceName}</span>
                {isAdmin && (
                  <Link
                    href="/settings"
                    className="text-[12.5px] font-medium text-accent hover:underline"
                  >
                    Edit in Settings
                  </Link>
                )}
              </div>
            </div>

            <div className="px-5 py-4 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
              <div className="sm:col-span-4 text-[13.5px] font-medium text-ink">
                Actor ID
              </div>
              <div className="sm:col-span-8 text-[13px] font-mono text-muted">
                {userId}
              </div>
            </div>
          </form>

          {/* Right Governance Card — Signature ReconcileOps Maker-Checker Scope */}
          <aside className="lg:col-span-4 rounded-2xl border border-line bg-white p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck
                  className="h-4 w-4 text-accent shrink-0"
                  aria-hidden="true"
                />
                <h2 className="text-[14px] font-medium text-ink">
                  Your Maker–Checker scope
                </h2>
              </div>
              <span className="inline-flex px-2 py-0.5 rounded-full bg-accent-soft text-accent text-[11px] font-medium">
                {roles.join(" · ")}
              </span>
            </div>

            <ul className="space-y-2.5 text-[13px]">
              {capabilities.map((cap) => (
                <li key={cap.label} className="flex items-start gap-2.5">
                  <span
                    className={`mt-0.5 h-4 w-4 rounded-full flex items-center justify-center shrink-0 ${
                      cap.allowed
                        ? "bg-good-soft text-good"
                        : "bg-subtle text-faint"
                    }`}
                  >
                    {cap.allowed ? (
                      <Check className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <X className="h-3 w-3" aria-hidden="true" />
                    )}
                  </span>
                  <span className={cap.allowed ? "text-ink" : "text-muted"}>
                    {cap.label}
                  </span>
                </li>
              ))}
            </ul>

            <p className="text-[12px] text-muted pt-3 border-t border-line leading-relaxed">
              Separation of duties is enforced server-side. To request a role
              change, contact your Workspace Admin.
            </p>
          </aside>
        </div>
      )}

      {/* TAB 2: APPEARANCE */}
      {activeTab === "appearance" && (
        <div className="rounded-2xl border border-line bg-white p-6 space-y-5 max-w-2xl">
          <div>
            <h2 className="text-[15px] font-medium text-ink">Interface theme</h2>
            <p className="text-[13px] text-muted mt-0.5">
              Saved locally in this browser. You can also toggle anytime from
              the top bar or <kbd className="font-mono px-1 py-0.5 rounded border border-line bg-subtle text-[11.5px]">⌘K</kbd>.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Light Preview Card */}
            <button
              type="button"
              onClick={() => applyTheme("light")}
              className={`rounded-2xl border p-4 text-left transition-colors space-y-3 ${
                themeMounted && theme === "light"
                  ? "border-accent ring-2 ring-accent/15"
                  : "border-line hover:border-line-strong"
              }`}
            >
              {/* Miniature Light UI Wireframe */}
              <div className="rounded-xl border border-[#E7E9EF] bg-[#F3F4F8] p-2.5 space-y-2">
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[#3352E8]" />
                  <span className="h-1.5 w-16 rounded bg-[#CFD3DE]" />
                </div>
                <div className="rounded-lg bg-[#FFFFFF] border border-[#E7E9EF] p-2 space-y-1.5">
                  <div className="h-2 w-20 rounded bg-[#14161F]" />
                  <div className="h-1.5 w-full rounded bg-[#ECEFFE]" />
                </div>
              </div>
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[14px] font-medium text-ink">
                  <Sun className="h-4 w-4 text-accent" aria-hidden="true" />
                  Light
                </span>
                {themeMounted && theme === "light" && (
                  <span className="text-[12px] font-medium text-accent">
                    Selected
                  </span>
                )}
              </div>
            </button>

            {/* Dark Preview Card */}
            <button
              type="button"
              onClick={() => applyTheme("dark")}
              className={`rounded-2xl border p-4 text-left transition-colors space-y-3 ${
                themeMounted && theme === "dark"
                  ? "border-accent ring-2 ring-accent/15"
                  : "border-line hover:border-line-strong"
              }`}
            >
              {/* Miniature Dark UI Wireframe */}
              <div className="rounded-xl border border-[#252A38] bg-[#0F1117] p-2.5 space-y-2">
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[#5B78FF]" />
                  <span className="h-1.5 w-16 rounded bg-[#353C4F]" />
                </div>
                <div className="rounded-lg bg-[#161922] border border-[#252A38] p-2 space-y-1.5">
                  <div className="h-2 w-20 rounded bg-[#F1F3F9]" />
                  <div className="h-1.5 w-full rounded bg-[#1D2542]" />
                </div>
              </div>
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[14px] font-medium text-ink">
                  <Moon className="h-4 w-4 text-accent" aria-hidden="true" />
                  Dark
                </span>
                {themeMounted && theme === "dark" && (
                  <span className="text-[12px] font-medium text-accent">
                    Selected
                  </span>
                )}
              </div>
            </button>
          </div>
        </div>
      )}

      {/* TAB 3: SECURITY */}
      {activeTab === "security" && (
        <div className="rounded-2xl border border-line bg-white p-6 space-y-5 max-w-xl">
          <div>
            <h2 className="text-[15px] font-medium text-ink">
              Change password
            </h2>
            <p className="text-[13px] text-muted mt-0.5">
              Changing your password revokes all active sessions and returns you
              to the sign-in screen.
            </p>
          </div>

          <form onSubmit={handleChangePassword} className="space-y-4">
            <div>
              <label
                htmlFor="prof-current-pw"
                className="block text-[13px] font-medium text-ink mb-1"
              >
                Current password
              </label>
              <input
                id="prof-current-pw"
                name="currentPassword"
                type="password"
                required
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13.5px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>
            <div>
              <label
                htmlFor="prof-new-pw"
                className="block text-[13px] font-medium text-ink mb-1"
              >
                New password (min 8 characters)
              </label>
              <input
                id="prof-new-pw"
                name="newPassword"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13.5px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>
            <div>
              <label
                htmlFor="prof-confirm-pw"
                className="block text-[13px] font-medium text-ink mb-1"
              >
                Confirm new password
              </label>
              <input
                id="prof-confirm-pw"
                name="confirmPassword"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13.5px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>
            <button
              type="submit"
              disabled={savingPassword}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              {savingPassword ? "Updating…" : "Update password"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
