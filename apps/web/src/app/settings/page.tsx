"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Building2,
  CheckCircle2,
  KeyRound,
  Lock,
  Send,
  UserPlus,
  XCircle,
} from "lucide-react";
import {
  ApiError,
  DEMO_USERS,
  apiFetch,
  formatIdr,
  formatJakartaTime,
  type ApiBatchMode,
  type DomainKind,
  type PolicyStateResponse,
  type ProposalRecord,
  type RoundingPolicy,
} from "@/lib/api";
import { isPendingProposalStatus } from "@/lib/ap-view";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { TableCardSkeleton } from "@/components/Skeleton";

type SettingsTab = "policies" | "requests" | "members" | "security";
type AssignableRole = "ANALYST" | "REVIEWER" | "ADMIN" | "VIEWER" | "DEVELOPER";

interface AdminUserRecord {
  id: string;
  name: string;
  email: string;
  roles: string[];
  status: "ACTIVE" | "PENDING" | "DISABLED" | string;
}

const ALL_DOMAINS: DomainKind[] = ["AR", "AP", "PG", "CR"];
const ASSIGNABLE_ROLES: AssignableRole[] = [
  "ANALYST",
  "REVIEWER",
  "ADMIN",
  "VIEWER",
  "DEVELOPER",
];

const ROLE_HINTS: Record<AssignableRole, string> = {
  ANALYST: "Maker — upload data and propose matches",
  REVIEWER: "Checker — verify and approve proposals",
  ADMIN: "Admin — manage members, workspace profile, and policies",
  VIEWER: "Auditor — read-only access to ledgers and audit log",
  DEVELOPER: "Integration — API keys, webhooks, and automation flows",
};

function formatRoundingLabel(p: RoundingPolicy): string {
  return p === "QUARANTINE_FRACTIONAL" ? "Quarantine fractional" : "Half up";
}

function formatBatchModeLabel(m: ApiBatchMode): string {
  return m === "QUARANTINE_INVALID" ? "Quarantine invalid" : "Strict";
}

export default function SettingsPoliciesPage() {
  const router = useRouter();
  const {
    demoUser,
    demoEnv,
    authUser,
    workspaceName,
    setWorkspaceName,
    activeUserMeta,
    contextVersion,
    logoutSession,
  } = useDemoContext();

  const [activeTab, setActiveTab] = useState<SettingsTab>("policies");
  const [workspaceNameDraft, setWorkspaceNameDraft] = useState(workspaceName);
  const [showAddMember, setShowAddMember] = useState(false);
  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberEmail, setNewMemberEmail] = useState("");
  const [newMemberPassword, setNewMemberPassword] = useState("");
  const [newMemberRole, setNewMemberRole] = useState<AssignableRole>("ANALYST");

  useEffect(() => {
    setWorkspaceNameDraft(workspaceName);
  }, [workspaceName]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const tab = params.get("tab");
    if (
      tab === "policies" ||
      tab === "requests" ||
      tab === "members" ||
      tab === "security"
    ) {
      setActiveTab(tab);
    }
  }, []);
  const [state, setState] = useState<PolicyStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<BannerNotice | null>(null);

  // Proposal form fields
  const [enabledDomains, setEnabledDomains] = useState<DomainKind[]>([
    "AR",
    "AP",
    "PG",
    "CR",
  ]);
  const [amountToleranceIdr, setAmountToleranceIdr] = useState("0");
  const [roundingPolicy, setRoundingPolicy] = useState<RoundingPolicy>(
    "QUARANTINE_FRACTIONAL"
  );
  const [apiBatchMode, setApiBatchMode] = useState<ApiBatchMode>(
    "QUARANTINE_INVALID"
  );
  const [pph23SuggestionEnabled, setPph23SuggestionEnabled] = useState(true);
  const [changeReason, setChangeReason] = useState("");

  // Admin members management state
  const [adminUsers, setAdminUsers] = useState<AdminUserRecord[]>([]);
  const [adminUsersLoading, setAdminUsersLoading] = useState(false);
  const [adminUsersError, setAdminUsersError] = useState<string | null>(null);
  const [selectedRolesByUser, setSelectedRolesByUser] = useState<
    Record<string, AssignableRole>
  >({});

  // Change own password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  // Admin reset password state
  const [resetTargetUser, setResetTargetUser] = useState<AdminUserRecord | null>(
    null
  );
  const [adminResetNewPassword, setAdminResetNewPassword] = useState("");

  const isAdmin = authUser
    ? authUser.roles.includes("ADMIN")
    : activeUserMeta.role === "ADMIN";

  const loadAdminUsers = useCallback(async () => {
    if (!isAdmin) {
      setAdminUsers([]);
      setAdminUsersError(null);
      return;
    }
    setAdminUsersLoading(true);
    setAdminUsersError(null);
    try {
      const res = await apiFetch<{ users?: Array<Record<string, unknown>> }>(
        "/internal/v1/admin/users",
        { demoUser, demoEnv }
      );
      const rawList = Array.isArray(res)
        ? (res as unknown as Array<Record<string, unknown>>)
        : res.users ?? [];
      const normalized: AdminUserRecord[] = rawList.map((u) => {
        const roles = Array.isArray(u.roles) ? (u.roles as string[]) : [];
        const rawStatus =
          typeof u.status === "string"
            ? u.status.toUpperCase()
            : roles.length > 0
            ? "ACTIVE"
            : "PENDING";
        return {
          id: String(u.id ?? u.userId ?? ""),
          name: String(u.name ?? u.userName ?? u.email ?? "User"),
          email: String(u.email ?? ""),
          roles,
          status:
            rawStatus === "DISABLED"
              ? "DISABLED"
              : rawStatus === "PENDING"
              ? "PENDING"
              : "ACTIVE",
        };
      });
      setAdminUsers(normalized);
      setSelectedRolesByUser((prev) => {
        const next: Record<string, AssignableRole> = { ...prev };
        for (const u of normalized) {
          const firstRole = u.roles[0]?.toUpperCase() as AssignableRole | undefined;
          next[u.id] =
            firstRole && ASSIGNABLE_ROLES.includes(firstRole)
              ? firstRole
              : "VIEWER";
        }
        return next;
      });
    } catch (err) {
      setAdminUsersError(
        err instanceof Error ? err.message : "Failed to load workspace users"
      );
    } finally {
      setAdminUsersLoading(false);
    }
  }, [isAdmin, demoUser, demoEnv]);

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<PolicyStateResponse>("/internal/v1/policy", {
        demoUser,
        demoEnv,
      });
      setState(res);
      if (res.policy) {
        setEnabledDomains(res.policy.enabledDomains);
        setAmountToleranceIdr(res.policy.amountToleranceIdr);
        setRoundingPolicy(res.policy.roundingPolicy);
        setApiBatchMode(res.policy.apiBatchMode);
        setPph23SuggestionEnabled(res.policy.pph23SuggestionEnabled);
      }
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to load tenant policies",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setLoading(false);
    }
  }, [demoUser, demoEnv]);

  useEffect(() => {
    void loadState();
  }, [loadState, contextVersion]);

  useEffect(() => {
    void loadAdminUsers();
  }, [loadAdminUsers, contextVersion]);

  const handleSaveUserRole = async (user: AdminUserRecord) => {
    const selectedRole = selectedRolesByUser[user.id] ?? "VIEWER";
    const key = `save-role-${user.id}`;
    setBusyKey(key);
    setNotice(null);
    try {
      await apiFetch(`/internal/v1/admin/users/${user.id}/roles`, {
        method: "PATCH",
        body: JSON.stringify({
          roles: [selectedRole],
          status: "ACTIVE",
        }),
        demoUser,
        demoEnv,
      });
      setNotice({
        type: "success",
        title: `Updated role for ${user.name}`,
        message: `Assigned ${selectedRole} and marked ${user.email} as ACTIVE.`,
      });
      await loadAdminUsers();
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && (err.status === 403 || err.status === 409)
            ? "forbidden"
            : "error",
        title:
          err instanceof ApiError && err.status === 409
            ? "Cannot update last active Admin (HTTP 409)"
            : err instanceof ApiError && err.status === 403
            ? "Admin role required (HTTP 403)"
            : `Failed to update role for ${user.email}`,
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleUserStatus = async (
    user: AdminUserRecord,
    nextStatus: "ACTIVE" | "DISABLED"
  ) => {
    const key = `toggle-status-${user.id}`;
    setBusyKey(key);
    setNotice(null);
    const rolesToSend =
      nextStatus === "ACTIVE" && user.roles.length === 0
        ? [selectedRolesByUser[user.id] ?? "VIEWER"]
        : user.roles;
    try {
      await apiFetch(`/internal/v1/admin/users/${user.id}/roles`, {
        method: "PATCH",
        body: JSON.stringify({
          roles: rolesToSend,
          status: nextStatus,
        }),
        demoUser,
        demoEnv,
      });
      setNotice({
        type: "success",
        title:
          nextStatus === "DISABLED"
            ? `Deactivated ${user.name}`
            : `Activated ${user.name}`,
        message: `${user.email} is now marked as ${nextStatus}.`,
      });
      await loadAdminUsers();
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && (err.status === 403 || err.status === 409)
            ? "forbidden"
            : "error",
        title:
          err instanceof ApiError && err.status === 409
            ? "Last active Admin cannot be deactivated (HTTP 409)"
            : err instanceof ApiError && err.status === 403
            ? "Admin role required (HTTP 403)"
            : `Failed to ${
                nextStatus === "DISABLED" ? "deactivate" : "activate"
              } ${user.email}`,
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const activeAdminCount = adminUsers.filter(
    (u) =>
      u.status === "ACTIVE" &&
      u.roles.some((r) => r.toUpperCase() === "ADMIN")
  ).length;

  const toggleDomain = (domain: DomainKind) => {
    setEnabledDomains((prev) =>
      prev.includes(domain)
        ? prev.filter((d) => d !== domain)
        : [...prev, domain]
    );
  };

  const handleProposePolicyChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey("propose-policy");
    setNotice(null);
    const cleanedTolerance = amountToleranceIdr.replace(/[^\d]/g, "") || "0";
    try {
      const res = await apiFetch<{ proposal: ProposalRecord }>(
        "/internal/v1/proposals",
        {
          method: "POST",
          body: JSON.stringify({
            type: "POLICY_CHANGE",
            ...(state?.policy?.tenantId
              ? { targetEntityId: state.policy.tenantId }
              : {}),
            payload: {
              patch: {
                enabledDomains,
                amountToleranceIdr: cleanedTolerance,
                roundingPolicy,
                apiBatchMode,
                pph23SuggestionEnabled,
              },
            },
            reason:
              changeReason.trim() ||
              "Update tenant reconciliation policy parameters",
          }),
          demoUser,
          demoEnv,
        }
      );
      setChangeReason("");
      const actorName =
        authUser?.userName ||
        authUser?.email ||
        res.proposal.proposerName ||
        demoUser;
      setNotice({
        type: "success",
        title: `Policy change ${res.proposal.id} proposed`,
        message: `Submitted by ${actorName}. Switch to a Finance Reviewer to approve.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Admin role required (HTTP 403)"
            : "Failed to propose policy change",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDecision = async (
    proposalId: string,
    decision: "APPROVE" | "REJECT"
  ) => {
    const key = `${decision}-${proposalId}`;
    setBusyKey(key);
    setNotice(null);
    const actorDisplay = authUser?.userName || authUser?.email || demoUser;
    try {
      const res = await apiFetch<{ proposal: ProposalRecord }>(
        `/internal/v1/proposals/${proposalId}/decision`,
        {
          method: "POST",
          body: JSON.stringify({
            decision,
            reason:
              decision === "APPROVE"
                ? `Approved policy change by ${actorDisplay}`
                : `Rejected policy change by ${actorDisplay}`,
          }),
          demoUser,
          demoEnv,
        }
      );
      const deciderName =
        authUser?.userName ||
        authUser?.email ||
        res.proposal.decidedByName ||
        demoUser;
      setNotice({
        type: "success",
        title: `Proposal ${res.proposal.id} ${
          decision === "APPROVE" ? "approved & applied" : "rejected"
        }`,
        message: `Decision recorded by ${deciderName}.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type:
          err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Maker-checker / RBAC violation (HTTP 403)"
            : `Failed to ${decision.toLowerCase()} proposal`,
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const policy = state?.policy;
  const proposals = state?.proposals ?? [];
  const activeRole = authUser
    ? authUser.roles.join(", ")
    : activeUserMeta.role;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div>
        <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
          Settings
        </h1>
        <p className="text-[14px] text-muted mt-0.5">
          Tenant policies for{" "}
          <span className="font-mono text-body">
            {policy?.tenantId ?? "tenant-prod-01"}
          </span>
          . Changes need an Admin to propose and a different Reviewer to
          approve.
        </p>
      </div>

      {/* Underline Tabs */}
      <div className="border-b border-line flex items-center gap-6">
        <button
          type="button"
          onClick={() => setActiveTab("policies")}
          className={`pb-2.5 text-[14px] font-medium border-b-2 transition-colors ${
            activeTab === "policies"
              ? "border-accent text-ink"
              : "border-transparent text-muted hover:text-ink"
          }`}
        >
          Policies
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("requests")}
          className={`pb-2.5 text-[14px] font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 ${
            activeTab === "requests"
              ? "border-accent text-ink"
              : "border-transparent text-muted hover:text-ink"
          }`}
        >
          <span>Change requests</span>
          <span className="text-[12px] font-mono px-2 py-0.5 rounded-full bg-sunken text-body">
            {proposals.length}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("members")}
          className={`pb-2.5 text-[14px] font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 ${
            activeTab === "members"
              ? "border-accent text-ink"
              : "border-transparent text-muted hover:text-ink"
          }`}
        >
          <span>Members</span>
          <span className="text-[12px] font-mono px-2 py-0.5 rounded-full bg-sunken text-body">
            {isAdmin && adminUsers.length > 0
              ? adminUsers.length
              : DEMO_USERS.length}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("security")}
          className={`pb-2.5 text-[14px] font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 ${
            activeTab === "security"
              ? "border-accent text-ink"
              : "border-transparent text-muted hover:text-ink"
          }`}
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span>Password</span>
        </button>
      </div>

      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {loading && !state ? (
        <TableCardSkeleton rows={5} cols={3} />
      ) : (
        <>
          {/* TAB 1: POLICIES */}
          {activeTab === "policies" && (
        <div className="space-y-6">
          {isAdmin && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const trimmed = workspaceNameDraft.trim();
                if (trimmed.length < 2) {
                  setNotice({
                    type: "error",
                    title: "Workspace name is too short",
                    message: "Enter at least 2 characters for your company or workspace name.",
                  });
                  return;
                }
                setBusyKey("workspace-profile");
                setNotice(null);
                try {
                  const res = await apiFetch<{
                    tenantId: string;
                    workspaceName: string;
                  }>("/internal/v1/workspace/profile", {
                    method: "PATCH",
                    body: JSON.stringify({ workspaceName: trimmed }),
                    demoUser,
                    demoEnv,
                  });
                  setWorkspaceName(res.workspaceName);
                  setNotice({
                    type: "success",
                    title: "Workspace profile updated",
                    message: `Workspace name is now: ${res.workspaceName}`,
                  });
                } catch (err) {
                  setNotice({
                    type: "error",
                    title: "Could not update workspace name",
                    message: err instanceof Error ? err.message : "Unknown error",
                  });
                } finally {
                  setBusyKey(null);
                }
              }}
              className="rounded-2xl border border-line bg-white p-5 flex flex-wrap items-end justify-between gap-4"
            >
              <div className="min-w-[240px] flex-1 space-y-1.5">
                <label
                  htmlFor="workspace-name-input"
                  className="inline-flex items-center gap-1.5 text-[14px] font-medium text-ink"
                >
                  <Building2 className="h-4 w-4 text-accent" aria-hidden="true" />
                  Company / Workspace Name
                </label>
                <p className="text-[13px] text-muted">
                  Displayed in the app header and on the pending-approval screen for new members.
                </p>
                <input
                  id="workspace-name-input"
                  name="workspaceName"
                  type="text"
                  minLength={2}
                  maxLength={80}
                  value={workspaceNameDraft}
                  onChange={(e) => setWorkspaceNameDraft(e.target.value)}
                  placeholder="e.g. PT Nayakarsa Utama"
                  className="w-full max-w-md h-9 rounded-lg border border-line-strong bg-white px-3 text-[14px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                />
              </div>
              <button
                type="submit"
                disabled={
                  busyKey === "workspace-profile" ||
                  workspaceNameDraft.trim() === workspaceName.trim()
                }
                className="inline-flex items-center h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
              >
                {busyKey === "workspace-profile"
                  ? "Saving…"
                  : "Save workspace name"}
              </button>
            </form>
          )}

        <form onSubmit={handleProposePolicyChange} className="space-y-5">
          <div className="rounded-2xl border border-line bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium text-muted">
                    <th className="py-2.5 px-5 w-[44%]">Setting</th>
                    <th className="py-2.5 px-5 w-[24%]">Current</th>
                    <th className="py-2.5 px-5 w-[32%]">Proposed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[14px]">
                  {/* Enabled domains */}
                  <tr>
                    <td className="py-4 px-5">
                      <div className="font-medium text-ink">
                        Enabled domains
                      </div>
                      <div className="text-[13px] text-muted">
                        Which ledgers the tenant reconciles
                      </div>
                    </td>
                    <td className="py-4 px-5 font-mono text-[13px] font-medium text-ink">
                      {loading
                        ? "—"
                        : policy?.enabledDomains.join(", ") ?? "AR, AP, PG, CR"}
                    </td>
                    <td className="py-4 px-5">
                      <div className="flex flex-wrap items-center gap-3">
                        {ALL_DOMAINS.map((dom) => {
                          const checked = enabledDomains.includes(dom);
                          return (
                            <label
                              key={dom}
                              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink cursor-pointer select-none"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleDomain(dom)}
                                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                              />
                              {dom}
                            </label>
                          );
                        })}
                      </div>
                    </td>
                  </tr>

                  {/* Amount tolerance */}
                  <tr>
                    <td className="py-4 px-5">
                      <div className="font-medium text-ink">
                        Amount tolerance
                      </div>
                      <div className="text-[13px] text-muted">
                        Largest difference still treated as a match
                      </div>
                    </td>
                    <td className="py-4 px-5 font-mono text-[13px] font-medium text-ink">
                      {policy ? formatIdr(policy.amountToleranceIdr) : "Rp0"}
                    </td>
                    <td className="py-4 px-5">
                      <input
                        type="text"
                        value={amountToleranceIdr}
                        onChange={(e) => setAmountToleranceIdr(e.target.value)}
                        className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] font-mono text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                      />
                    </td>
                  </tr>

                  {/* Rounding policy */}
                  <tr>
                    <td className="py-4 px-5">
                      <div className="font-medium text-ink">
                        Rounding policy
                      </div>
                      <div className="text-[13px] text-muted">
                        What happens to fractional rupiah
                      </div>
                    </td>
                    <td className="py-4 px-5 text-[13px] font-medium text-ink">
                      {policy
                        ? formatRoundingLabel(policy.roundingPolicy)
                        : "Quarantine fractional"}
                    </td>
                    <td className="py-4 px-5">
                      <select
                        value={roundingPolicy}
                        onChange={(e) =>
                          setRoundingPolicy(e.target.value as RoundingPolicy)
                        }
                        className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                      >
                        <option value="QUARANTINE_FRACTIONAL">
                          Quarantine fractional
                        </option>
                        <option value="HALF_UP">Half up</option>
                      </select>
                    </td>
                  </tr>

                  {/* API batch mode */}
                  <tr>
                    <td className="py-4 px-5">
                      <div className="font-medium text-ink">
                        API batch mode
                      </div>
                      <div className="text-[13px] text-muted">
                        How invalid API records are handled
                      </div>
                    </td>
                    <td className="py-4 px-5 text-[13px] font-medium text-ink">
                      {policy
                        ? formatBatchModeLabel(policy.apiBatchMode)
                        : "Quarantine invalid"}
                    </td>
                    <td className="py-4 px-5">
                      <select
                        value={apiBatchMode}
                        onChange={(e) =>
                          setApiBatchMode(e.target.value as ApiBatchMode)
                        }
                        className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                      >
                        <option value="QUARANTINE_INVALID">
                          Quarantine invalid
                        </option>
                        <option value="STRICT">Strict</option>
                      </select>
                    </td>
                  </tr>

                  {/* PPh 23 suggestions */}
                  <tr>
                    <td className="py-4 px-5">
                      <div className="font-medium text-ink">
                        PPh 23 suggestions
                      </div>
                      <div className="text-[13px] text-muted">
                        Suggest 2% withholding deductions (tier 4)
                      </div>
                    </td>
                    <td className="py-4 px-5 text-[13px] font-medium text-ink">
                      {policy?.pph23SuggestionEnabled ? "On" : "Off"}
                    </td>
                    <td className="py-4 px-5">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={pph23SuggestionEnabled}
                        onClick={() =>
                          setPph23SuggestionEnabled((prev) => !prev)
                        }
                        className="inline-flex items-center gap-2.5"
                      >
                        <span
                          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                            pph23SuggestionEnabled
                              ? "bg-accent"
                              : "bg-line-strong"
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-0.5 ${
                              pph23SuggestionEnabled
                                ? "translate-x-4.5 ml-[18px]"
                                : "ml-[2px]"
                            }`}
                          />
                        </span>
                        <span className="text-[13px] font-medium text-ink">
                          {pph23SuggestionEnabled ? "On" : "Off"}
                        </span>
                      </button>
                    </td>
                  </tr>

                  {/* Bank fee range */}
                  <tr>
                    <td className="py-4 px-5">
                      <div className="font-medium text-ink">
                        Bank fee range
                      </div>
                      <div className="text-[13px] text-muted">
                        Fees accepted without extra evidence
                      </div>
                    </td>
                    <td className="py-4 px-5 font-mono text-[13px] font-medium text-ink">
                      {policy?.bankFeeMinIdr !== undefined
                        ? `${formatIdr(policy.bankFeeMinIdr)} – ${formatIdr(
                            policy.bankFeeMaxIdr
                          )}`
                        : "Rp2.500 – Rp25.000"}
                    </td>
                    <td className="py-4 px-5 text-[13px] text-muted">
                      Read-only
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Reason + Submit Row */}
          <div className="space-y-2">
            <label className="block text-[13px] font-medium text-ink">
              Reason for change (saved to audit log)
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={changeReason}
                onChange={(e) => setChangeReason(e.target.value)}
                placeholder="Why is this change needed?"
                className="flex-1 min-w-[240px] h-10 rounded-lg border border-line-strong bg-white px-3.5 text-[14px] text-ink placeholder:text-muted focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                required
              />
              <button
                type="submit"
                disabled={busyKey === "propose-policy"}
                className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[14px] font-medium transition-colors disabled:opacity-50 shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
                {busyKey === "propose-policy"
                  ? "Submitting…"
                  : "Propose change"}
              </button>
            </div>
            {!isAdmin && (
              <div className="flex items-center gap-1.5 text-[13px] text-muted pt-1">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                <span>
                  You&apos;re signed in as{" "}
                  <strong className="font-medium text-body">
                    {activeRole}
                  </strong>
                  . Switch to an Admin to propose and a Finance Reviewer to
                  approve.
                </span>
              </div>
            )}
          </div>
        </form>
        </div>
      )}

      {/* TAB 2: CHANGE REQUESTS */}
      {activeTab === "requests" && (
        <div className="rounded-2xl border border-line bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line text-[12px] font-medium text-muted">
                  <th className="py-2.5 px-4">Proposal</th>
                  <th className="py-2.5 px-4">Proposer</th>
                  <th className="py-2.5 px-4">Patch &amp; reason</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[14px]">
                {proposals.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="py-8 px-4 text-center text-muted"
                    >
                      No policy change requests yet.
                    </td>
                  </tr>
                ) : (
                  proposals.map((prop) => {
                    const isPending = isPendingProposalStatus(prop.status);
                    const stCls =
                      prop.status === "APPROVED"
                        ? "bg-good-soft text-good"
                        : prop.status === "REJECTED"
                        ? "bg-bad-soft text-bad"
                        : "bg-warn-soft text-warn";
                    return (
                      <tr key={prop.id} className="hover:bg-subtle/60">
                        <td className="py-3.5 px-4 font-mono text-[13px] font-medium text-ink">
                          {prop.id}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[13px] text-body">
                          <div>{prop.proposerName}</div>
                          {prop.createdAt && (
                            <div className="text-[12px] font-sans text-muted">
                              {formatJakartaTime(prop.createdAt)}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 space-y-1.5 max-w-md">
                          <div className="text-[14px] text-ink">
                            {prop.rationale}
                          </div>
                          <pre className="text-[12px] font-mono bg-subtle border border-line rounded-lg p-2 overflow-x-auto text-body">
                            {JSON.stringify(prop.payload, null, 2)}
                          </pre>
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium ${stCls}`}
                          >
                            {prop.status}
                          </span>
                          {prop.decidedByName && (
                            <div className="text-[12px] text-muted mt-0.5">
                              by <span className="font-mono">{prop.decidedByName}</span>
                              {prop.decidedAt ? ` · ${formatJakartaTime(prop.decidedAt)}` : ""}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          {isPending ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void handleDecision(prop.id, "APPROVE")
                                }
                                disabled={busyKey === `APPROVE-${prop.id}`}
                                className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleDecision(prop.id, "REJECT")
                                }
                                disabled={busyKey === `REJECT-${prop.id}`}
                                className="inline-flex items-center gap-1 h-8 px-3 rounded-lg border border-bad-line bg-bad-soft text-bad text-[13px] font-medium hover:bg-bad-soft disabled:opacity-50"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                Reject
                              </button>
                            </div>
                          ) : (
                            <span className="text-[13px] text-muted">
                              Finalized{" "}
                              {prop.decidedByName ? `by ${prop.decidedByName}` : ""}
                              {prop.decidedAt ? ` · ${formatJakartaTime(prop.decidedAt)}` : ""}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: MEMBERS */}
      {activeTab === "members" && (
        <div className="rounded-2xl border border-line bg-white overflow-hidden">
          {isAdmin ? (
            <>
              <div className="px-5 py-3 border-b border-line bg-subtle flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] text-muted">
                  Add active team members directly, or approve newly registered accounts.
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAddMember((v) => !v)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors"
                  >
                    <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    {showAddMember ? "Close form" : "Add member"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadAdminUsers()}
                    disabled={adminUsersLoading}
                    className="text-[13px] font-medium text-accent hover:text-accent-hover disabled:opacity-50"
                  >
                    {adminUsersLoading ? "Refreshing…" : "Refresh"}
                  </button>
                </div>
              </div>
              {showAddMember && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusyKey("create-member");
                    setNotice(null);
                    try {
                      const res = await apiFetch<{ user: AdminUserRecord }>(
                        "/internal/v1/admin/users",
                        {
                          method: "POST",
                          body: JSON.stringify({
                            name: newMemberName.trim(),
                            email: newMemberEmail.trim(),
                            password: newMemberPassword,
                            roles: [newMemberRole],
                          }),
                          demoUser,
                          demoEnv,
                        }
                      );
                      setNotice({
                        type: "success",
                        title: `Added ${res.user.name}`,
                        message: `${res.user.email} (${newMemberRole}) is active and ready to sign in.`,
                      });
                      setNewMemberName("");
                      setNewMemberEmail("");
                      setNewMemberPassword("");
                      setNewMemberRole("ANALYST");
                      setShowAddMember(false);
                      await loadAdminUsers();
                    } catch (err) {
                      setNotice({
                        type: "error",
                        title: "Could not add member",
                        message:
                          err instanceof Error ? err.message : "Unknown error",
                      });
                    } finally {
                      setBusyKey(null);
                    }
                  }}
                  className="px-5 py-4 border-b border-line bg-subtle/40 space-y-3"
                >
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <label htmlFor="new-member-name" className="block text-[12px] font-medium text-muted mb-1">
                        Full name
                      </label>
                      <input
                        id="new-member-name"
                        name="memberName"
                        type="text"
                        required
                        minLength={2}
                        value={newMemberName}
                        onChange={(e) => setNewMemberName(e.target.value)}
                        placeholder="Budi Santoso"
                        className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                      />
                    </div>
                    <div>
                      <label htmlFor="new-member-email" className="block text-[12px] font-medium text-muted mb-1">
                        Work email
                      </label>
                      <input
                        id="new-member-email"
                        name="memberEmail"
                        type="email"
                        spellCheck={false}
                        required
                        value={newMemberEmail}
                        onChange={(e) => setNewMemberEmail(e.target.value)}
                        placeholder="budi@company.id"
                        className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                      />
                    </div>
                    <div>
                      <label htmlFor="new-member-password" className="block text-[12px] font-medium text-muted mb-1">
                        Initial password (min 8 chars)
                      </label>
                      <input
                        id="new-member-password"
                        name="memberPassword"
                        type="password"
                        autoComplete="new-password"
                        required
                        minLength={8}
                        value={newMemberPassword}
                        onChange={(e) => setNewMemberPassword(e.target.value)}
                        placeholder="At least 8 characters"
                        className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                      />
                    </div>
                    <div>
                      <label htmlFor="new-member-role" className="block text-[12px] font-medium text-muted mb-1">
                        Role
                      </label>
                      <select
                        id="new-member-role"
                        name="memberRole"
                        value={newMemberRole}
                        onChange={(e) =>
                          setNewMemberRole(e.target.value as AssignableRole)
                        }
                        className="w-full h-9 rounded-lg border border-line-strong bg-white px-2.5 text-[13px] font-medium text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                      >
                        {ASSIGNABLE_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] text-muted">
                      {ROLE_HINTS[newMemberRole]}
                    </span>
                    <button
                      type="submit"
                      disabled={busyKey === "create-member"}
                      className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
                    >
                      <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                      {busyKey === "create-member"
                        ? "Adding…"
                        : "Create member account"}
                    </button>
                  </div>
                </form>
              )}
              {adminUsersError && (
                <div className="px-5 py-3 bg-bad-soft border-b border-bad-line text-[13px] text-bad">
                  {adminUsersError}
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line text-[12px] font-medium text-muted">
                      <th className="py-2.5 px-5">Member</th>
                      <th className="py-2.5 px-5">Email</th>
                      <th className="py-2.5 px-5">Status</th>
                      <th className="py-2.5 px-5">Role</th>
                      <th className="py-2.5 px-5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[14px]">
                    {adminUsersLoading && adminUsers.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="py-8 px-5 text-center text-muted"
                        >
                          Loading workspace users…
                        </td>
                      </tr>
                    ) : adminUsers.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="py-8 px-5 text-center text-muted"
                        >
                          No workspace users found.
                        </td>
                      </tr>
                    ) : (
                      adminUsers.map((u) => {
                        const isDisabled = u.status === "DISABLED";
                        const isPending =
                          !isDisabled &&
                          (u.status === "PENDING" || u.roles.length === 0);
                        const isActive = !isDisabled && !isPending;
                        const isLastActiveAdmin =
                          isActive &&
                          u.roles.some((r) => r.toUpperCase() === "ADMIN") &&
                          activeAdminCount <= 1;
                        const selectedRole =
                          selectedRolesByUser[u.id] ??
                          ((u.roles[0]?.toUpperCase() as AssignableRole) ||
                            "VIEWER");
                        const saving = busyKey === `save-role-${u.id}`;
                        const toggling = busyKey === `toggle-status-${u.id}`;
                        const statusLabel = isDisabled
                          ? "DISABLED"
                          : isPending
                          ? "PENDING"
                          : "ACTIVE";
                        const statusBadgeClass = isDisabled
                          ? "bg-bad-soft text-bad"
                          : isPending
                          ? "bg-warn-soft text-warn"
                          : "bg-good-soft text-good";
                        return (
                          <tr key={u.id} className="hover:bg-subtle/60">
                            <td className="py-3.5 px-5 font-medium text-ink">
                              {u.name}
                            </td>
                            <td className="py-3.5 px-5 font-mono text-[13px] text-body">
                              {u.email}
                            </td>
                            <td className="py-3.5 px-5">
                              <span
                                className={`inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium ${statusBadgeClass}`}
                              >
                                {statusLabel}
                              </span>
                            </td>
                            <td className="py-3.5 px-5">
                              <select
                                aria-label={`Role for ${u.email}`}
                                value={selectedRole}
                                onChange={(e) =>
                                  setSelectedRolesByUser((prev) => ({
                                    ...prev,
                                    [u.id]: e.target.value as AssignableRole,
                                  }))
                                }
                                className="h-8 rounded-lg border border-line-strong bg-white px-2.5 text-[13px] font-medium text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                              >
                                {ASSIGNABLE_ROLES.map((role) => (
                                  <option key={role} value={role}>
                                    {role}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-3.5 px-5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleSaveUserRole(u)}
                                  disabled={saving || toggling}
                                  className="inline-flex items-center h-8 px-3 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
                                >
                                  {saving ? "Saving…" : "Save role"}
                                </button>
                                {isActive ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleToggleUserStatus(u, "DISABLED")
                                    }
                                    disabled={
                                      saving || toggling || isLastActiveAdmin
                                    }
                                    title={
                                      isLastActiveAdmin
                                        ? "Last active Admin cannot be deactivated"
                                        : undefined
                                    }
                                    className="inline-flex items-center h-8 px-3 rounded-lg border border-bad-line bg-bad-soft text-bad hover:bg-bad-soft text-[13px] font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                  >
                                    {toggling ? "Updating…" : "Deactivate"}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleToggleUserStatus(u, "ACTIVE")
                                    }
                                    disabled={saving || toggling}
                                    className="inline-flex items-center h-8 px-3 rounded-lg border border-good-line bg-good-soft text-good hover:bg-good-soft text-[13px] font-medium transition-colors disabled:opacity-50"
                                  >
                                    {toggling ? "Updating…" : "Activate"}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setResetTargetUser(u);
                                    setAdminResetNewPassword("");
                                  }}
                                  disabled={saving || toggling}
                                  className="inline-flex items-center h-8 px-3 rounded-lg border border-line-strong bg-white text-ink hover:bg-subtle text-[13px] font-medium transition-colors disabled:opacity-50"
                                >
                                  Reset password
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
              {resetTargetUser && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!resetTargetUser) return;
                    setBusyKey(`reset-pw-${resetTargetUser.id}`);
                    setNotice(null);
                    try {
                      await apiFetch(
                        `/internal/v1/users/${encodeURIComponent(
                          resetTargetUser.id
                        )}/reset-password`,
                        {
                          method: "POST",
                          body: JSON.stringify({
                            newPassword: adminResetNewPassword,
                          }),
                          demoUser,
                          demoEnv,
                        }
                      );
                      setNotice({
                        type: "success",
                        title: `Password reset for ${resetTargetUser.email}`,
                        message:
                          "Password diperbarui dan semua sesi lama user tersebut telah dicabut.",
                      });
                      setResetTargetUser(null);
                      setAdminResetNewPassword("");
                    } catch (err) {
                      setNotice({
                        type: "error",
                        title: "Failed to reset password",
                        message:
                          err instanceof Error ? err.message : "Unknown error",
                      });
                    } finally {
                      setBusyKey(null);
                    }
                  }}
                  className="px-5 py-4 border-t border-line bg-subtle flex flex-wrap items-end gap-3"
                >
                  <div className="min-w-[220px] flex-1">
                    <label className="block text-[12px] font-medium text-ink mb-1">
                      New password for{" "}
                      <span className="font-mono">{resetTargetUser.email}</span>{" "}
                      (min. 8 characters)
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={adminResetNewPassword}
                      onChange={(e) => setAdminResetNewPassword(e.target.value)}
                      placeholder="Enter strong new password"
                      className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busyKey === `reset-pw-${resetTargetUser.id}`}
                    className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50"
                  >
                    {busyKey === `reset-pw-${resetTargetUser.id}`
                      ? "Resetting…"
                      : "Confirm reset"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResetTargetUser(null);
                      setAdminResetNewPassword("");
                    }}
                    className="h-9 px-3 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-body hover:bg-subtle"
                  >
                    Cancel
                  </button>
                </form>
              )}
            </>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium text-muted">
                    <th className="py-2.5 px-5">Member</th>
                    <th className="py-2.5 px-5">Actor ID</th>
                    <th className="py-2.5 px-5">Role</th>
                    <th className="py-2.5 px-5">Permissions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[14px]">
                  {DEMO_USERS.map((u) => (
                    <tr key={u.id} className="hover:bg-subtle/60">
                      <td className="py-3.5 px-5 font-medium text-ink">
                        {u.name}
                      </td>
                      <td className="py-3.5 px-5 font-mono text-[13px] text-body">
                        {u.id}
                      </td>
                      <td className="py-3.5 px-5">
                        <span className="inline-flex px-2 py-0.5 rounded-full bg-accent-soft text-accent text-[12px] font-medium">
                          {u.role}
                        </span>
                      </td>
                      <td className="py-3.5 px-5 text-[13px] text-muted">
                        {u.description}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {activeTab === "security" && (
        <div className="rounded-2xl border border-line bg-white p-5 max-w-lg space-y-4">
          <div>
            <h2 className="text-[16px] font-medium text-ink">Change password</h2>
            <p className="text-[13px] text-muted mt-0.5">
              Mengganti password akan mencabut semua sesi login lama di semua
              perangkat. Anda perlu login ulang dengan password baru.
            </p>
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (newPassword !== confirmPassword) {
                setNotice({
                  type: "error",
                  title: "Password tidak cocok",
                  message: "Konfirmasi password baru harus sama dengan password baru.",
                });
                return;
              }
              setBusyKey("change-own-password");
              setNotice(null);
              try {
                await apiFetch("/internal/v1/auth/change-password", {
                  method: "POST",
                  body: JSON.stringify({
                    currentPassword,
                    newPassword,
                  }),
                  demoUser,
                  demoEnv,
                });
                setCurrentPassword("");
                setNewPassword("");
                setConfirmPassword("");
                await logoutSession();
                router.replace("/login");
              } catch (err) {
                setNotice({
                  type: "error",
                  title: "Gagal mengganti password",
                  message: err instanceof Error ? err.message : "Unknown error",
                });
              } finally {
                setBusyKey(null);
              }
            }}
            className="space-y-3"
          >
            <div>
              <label className="block text-[13px] font-medium text-ink mb-1">
                Password lama
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-ink mb-1">
                Password baru (min. 8 karakter)
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>
            <div>
              <label htmlFor="confirm-new-password" className="block text-[13px] font-medium text-ink mb-1">
                Confirm new password
              </label>
              <input
                id="confirm-new-password"
                name="confirmPassword"
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                className="w-full h-9 rounded-lg border border-line-strong bg-white px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
              />
            </div>
            <button
              type="submit"
              disabled={busyKey === "change-own-password"}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors disabled:opacity-50"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              {busyKey === "change-own-password"
                ? "Saving…"
                : "Update password"}
            </button>
          </form>
        </div>
      )}
        </>
      )}
    </div>
  );
}
