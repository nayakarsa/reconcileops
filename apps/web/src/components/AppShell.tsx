"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutGrid,
  BarChart3,
  Upload,
  AlertTriangle,
  History,
  ArrowDownLeft,
  Layers,
  CreditCard,
  FileText,
  Code2,
  Settings,
  Scale,
  PanelLeft,
  Search,
  Bell,
  HelpCircle,
  ChevronDown,
  LogIn,
  LogOut,
  Check,
  X,
  RefreshCw,
  ArrowRight,
  Clock,
  type LucideIcon,
} from "lucide-react";
import {
  API_BASE_URL,
  ApiError,
  DEMO_USERS,
  SHOW_DEMO_UI,
  apiFetch,
  formatEnumLabel,
  formatJakartaTime,
  type CaseItem,
  type DemoUser,
  type ProposalRecord,
} from "@/lib/api";
import { useDemoContext } from "./DemoContext";
import { KpiStripSkeleton, PageHeaderSkeleton } from "./Skeleton";

interface NavItem {
  href: string;
  label: string;
  section: string;
  icon: LucideIcon;
  allowedRoles: string[];
  allowDeveloperInSandbox?: boolean;
}

interface NavGroup {
  title?: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    items: [
      {
        href: "/",
        label: "Overview",
        section: "Workspace",
        icon: LayoutGrid,
        allowedRoles: ["ADMIN", "ANALYST", "REVIEWER", "VIEWER"],
        allowDeveloperInSandbox: true,
      },
      {
        href: "/analytics",
        label: "Analytics",
        section: "Workspace",
        icon: BarChart3,
        allowedRoles: ["ADMIN", "ANALYST", "REVIEWER", "VIEWER"],
      },
      {
        href: "/ingestion",
        label: "Ingestion",
        section: "Workspace",
        icon: Upload,
        allowedRoles: ["ADMIN", "ANALYST"],
        allowDeveloperInSandbox: true,
      },
      {
        href: "/exceptions",
        label: "Exceptions",
        section: "Workspace",
        icon: AlertTriangle,
        allowedRoles: ["ADMIN", "ANALYST", "REVIEWER", "VIEWER"],
      },
      {
        href: "/audit",
        label: "Audit log",
        section: "Workspace",
        icon: History,
        allowedRoles: ["ADMIN", "ANALYST", "REVIEWER", "VIEWER"],
      },
    ],
  },
  {
    title: "Reconcile",
    items: [
      {
        href: "/ar",
        label: "AR Workbench",
        section: "Reconciliation",
        icon: ArrowDownLeft,
        allowedRoles: ["ADMIN", "ANALYST", "REVIEWER", "VIEWER"],
      },
      {
        href: "/ap",
        label: "AP 3-Way Match",
        section: "Reconciliation",
        icon: Layers,
        allowedRoles: ["ADMIN", "ANALYST", "REVIEWER", "VIEWER"],
      },
      {
        href: "/pg",
        label: "PG Settlement",
        section: "Reconciliation",
        icon: CreditCard,
        allowedRoles: ["ADMIN", "ANALYST", "REVIEWER", "VIEWER"],
      },
      {
        href: "/contracts",
        label: "Contracts",
        section: "Reconciliation",
        icon: FileText,
        allowedRoles: ["ADMIN", "ANALYST", "REVIEWER", "VIEWER"],
      },
    ],
  },
  {
    title: "Admin",
    items: [
      {
        href: "/developer",
        label: "Developer",
        section: "Admin",
        icon: Code2,
        allowedRoles: ["ADMIN", "DEVELOPER", "REVIEWER"],
      },
      {
        href: "/settings",
        label: "Settings",
        section: "Admin",
        icon: Settings,
        allowedRoles: ["ADMIN", "REVIEWER"],
      },
    ],
  },
];

function canAccessNavItem(
  item: NavItem,
  roles: string[],
  env: "PRODUCTION" | "SANDBOX"
): boolean {
  if (roles.some((r) => item.allowedRoles.includes(r.toUpperCase()))) {
    return true;
  }
  if (
    env === "SANDBOX" &&
    item.allowDeveloperInSandbox &&
    roles.some((r) => r.toUpperCase() === "DEVELOPER")
  ) {
    return true;
  }
  return false;
}

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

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

interface NotificationItem {
  id: string;
  kind: "PROPOSAL" | "EXCEPTION";
  title: string;
  subtitle: string;
  badge: string;
  href: string;
  timestamp: string;
}

function getProposalRoute(type: string): string {
  if (type.startsWith("AR_")) return "/ar";
  if (type.startsWith("AP_")) return "/ap";
  if (type.startsWith("PG_")) return "/pg";
  if (type.startsWith("CONTRACT_")) return "/contracts";
  if (type === "POLICY_CHANGE") return "/settings";
  if (type === "CASE_RESOLUTION") return "/exceptions";
  return "/";
}

const PENDING_PROPOSAL_STATUSES = new Set([
  "SUBMITTED",
  "PENDING_APPROVAL",
  "PROPOSED_DRAFT",
]);

const OPEN_CASE_STATUSES = new Set([
  "OPEN",
  "IN_REVIEW",
  "REOPENED",
  "RESOLUTION_SUBMITTED",
]);

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    demoUser,
    demoEnv,
    authUser,
    authReady,
    workspaceName,
    refreshAuthSession,
    activeUserMeta,
    switchDemoRole,
    setDemoEnv,
    logoutSession,
    contextVersion,
  } = useDemoContext();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifError, setNotifError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [switchingRoleId, setSwitchingRoleId] = useState<DemoUser | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [searchValue, setSearchValue] = useState("");
  const menuRef = useRef<HTMLDivElement | null>(null);
  const notifRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setMobileOpen(false);
    setNotifOpen(false);
  }, [pathname]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === "Escape") {
        setMenuOpen(false);
        setNotifOpen(false);
        setMobileOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    if (menuOpen || notifOpen) {
      document.addEventListener("mousedown", onClickOutside);
    }
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [menuOpen, notifOpen]);

  const isLoginRoute = pathname === "/login" || pathname.startsWith("/login/");

  const isPendingAccount = Boolean(
    authUser && (authUser.status === "PENDING" || authUser.roles.length === 0)
  );

  const activeRoles = isPendingAccount
    ? []
    : authUser && authUser.roles.length > 0
    ? authUser.roles
    : [activeUserMeta.role];

  const visibleNavGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) =>
      canAccessNavItem(item, activeRoles, demoEnv)
    ),
  })).filter((group) => group.items.length > 0);

  const visibleNavItems = visibleNavGroups.flatMap((g) => g.items);

  const isRouteAllowed =
    isLoginRoute ||
    isPendingAccount ||
    visibleNavItems.some((item) =>
      item.href === "/" ? pathname === "/" : pathname.startsWith(item.href)
    );

  const defaultAllowedHref = visibleNavItems[0]?.href ?? "/developer";

  useEffect(() => {
    if (isLoginRoute || !authReady) return;
    if (!authUser) {
      router.replace("/login");
      return;
    }
    if (isPendingAccount) return;
    if (!isRouteAllowed) {
      router.replace(defaultAllowedHref);
    }
  }, [
    isLoginRoute,
    authReady,
    authUser,
    isPendingAccount,
    isRouteAllowed,
    defaultAllowedHref,
    router,
  ]);

  const loadNotifications = useCallback(async () => {
    if (isLoginRoute || !authReady || !authUser || isPendingAccount) {
      setNotifications([]);
      setNotifError(null);
      return;
    }
    setNotifLoading(true);
    setNotifError(null);
    try {
      const [casesResult, proposalsResult] = await Promise.allSettled([
        apiFetch<{ cases: CaseItem[] }>("/internal/v1/cases", {
          demoUser,
          demoEnv,
        }),
        apiFetch<{ proposals: ProposalRecord[] }>("/internal/v1/proposals", {
          demoUser,
          demoEnv,
        }),
      ]);

      const failures: string[] = [];
      let cases: CaseItem[] = [];
      let proposals: ProposalRecord[] = [];

      if (casesResult.status === "fulfilled") {
        cases = casesResult.value.cases ?? [];
      } else {
        const err = casesResult.reason;
        if (!(err instanceof ApiError && err.status === 403)) {
          failures.push(err instanceof Error ? err.message : "Failed to load cases");
        }
      }

      if (proposalsResult.status === "fulfilled") {
        proposals = proposalsResult.value.proposals ?? [];
      } else {
        const err = proposalsResult.reason;
        if (!(err instanceof ApiError && err.status === 403)) {
          failures.push(err instanceof Error ? err.message : "Failed to load proposals");
        }
      }

      if (failures.length > 0) {
        setNotifError(failures[0]);
      }

      const pendingProposalItems: NotificationItem[] = proposals
        .filter((p) => PENDING_PROPOSAL_STATUSES.has(p.status))
        .map((p) => ({
          id: `prop-${p.id}`,
          kind: "PROPOSAL",
          title: `${formatEnumLabel(p.type)} awaiting approval`,
          subtitle: `${p.proposerName}${p.rationale ? ` · ${p.rationale}` : ""}`,
          badge: "Approval",
          href: getProposalRoute(p.type),
          timestamp: p.createdAt,
        }));

      const openCaseItems: NotificationItem[] = cases
        .filter((c) => OPEN_CASE_STATUSES.has(c.status))
        .map((c) => ({
          id: `case-${c.id}`,
          kind: "EXCEPTION",
          title: c.title || `${c.domain} exception (${c.reasonCode})`,
          subtitle: `${c.domain} · ${formatEnumLabel(c.status)}`,
          badge: c.domain,
          href: `/exceptions?q=${encodeURIComponent(c.id)}`,
          timestamp: c.updatedAt || c.createdAt || "",
        }));

      const combined = [...pendingProposalItems, ...openCaseItems].sort(
        (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
      );
      setNotifications(combined);
    } catch (err) {
      setNotifError(
        err instanceof Error ? err.message : "Gagal memuat notifikasi"
      );
    } finally {
      setNotifLoading(false);
    }
  }, [isLoginRoute, authReady, authUser, isPendingAccount, demoUser, demoEnv]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications, contextVersion]);

  useEffect(() => {
    const onRefresh = () => {
      void loadNotifications();
    };
    window.addEventListener("reconcileops:notifications-refresh", onRefresh);
    return () => {
      window.removeEventListener("reconcileops:notifications-refresh", onRefresh);
    };
  }, [loadNotifications]);

  if (isLoginRoute) {
    return <div className="min-h-screen bg-white text-ink">{children}</div>;
  }

  const canRenderWorkspace =
    authReady && Boolean(authUser) && !isPendingAccount && isRouteAllowed;

  const handleSwitchDemoRole = async (targetUserId: DemoUser) => {
    if (switchingRoleId) return;
    setSwitchingRoleId(targetUserId);
    setSwitchError(null);
    try {
      await switchDemoRole(targetUserId);
      setMenuOpen(false);
    } catch (err) {
      setSwitchError(
        err instanceof Error ? err.message : "Failed to switch role."
      );
    } finally {
      setSwitchingRoleId(null);
    }
  };

  const currentNav =
    ALL_NAV_ITEMS.find((item) =>
      item.href === "/" ? pathname === "/" : pathname.startsWith(item.href)
    ) ?? ALL_NAV_ITEMS[0];

  const displayName =
    authUser?.userName ||
    (authUser as { name?: string } | null)?.name ||
    authUser?.email ||
    activeUserMeta.name;
  const displaySub = authUser ? authUser.email : demoUser;
  const initials = getInitials(displayName);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = searchValue.trim();
    const q = raw.toLowerCase();
    if (!q) return;
    const qs = `?q=${encodeURIComponent(raw)}`;
    if (q.includes("case") || q.includes("exc")) {
      router.push(`/exceptions${qs}`);
    } else if (q.includes("audit") || q.includes("log")) {
      router.push(`/audit${qs}`);
    } else if (q.includes("inv") || q.includes("ar")) {
      router.push(`/ar${qs}`);
    } else if (q.includes("po") || q.includes("ap") || q.includes("pinv")) {
      router.push(`/ap${qs}`);
    } else if (q.includes("pg") || q.includes("set")) {
      router.push(`/pg${qs}`);
    } else if (q.includes("ctr") || q.includes("contract")) {
      router.push(`/contracts${qs}`);
    } else if (q.includes("ana")) {
      router.push(`/analytics${qs}`);
    } else {
      router.push(`/audit${qs}`);
    }
  };

  const handleSidebarToggle = () => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileOpen((o) => !o);
    } else {
      setCollapsed((c) => !c);
    }
  };

  const notifCount = notifications.length;
  const bellLabel = notifError
    ? "Notifikasi gagal dimuat"
    : notifCount > 0
    ? `Notifications (${notifCount} action items)`
    : "Notifications (all caught up)";

  const handleToggleNotif = () => {
    setMenuOpen(false);
    setNotifOpen((prev) => {
      const next = !prev;
      if (next) {
        void loadNotifications();
      }
      return next;
    });
  };

  return (
    <div className="h-screen overflow-hidden bg-canvas text-ink flex flex-col">
      {/* Top Navbar (56px, fixed) */}
      <header className="h-14 shrink-0 bg-canvas px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-4 z-30">
        {/* Left: Collapse Toggle + Logo + Breadcrumb */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={handleSidebarToggle}
            className="h-8 w-8 rounded-md flex items-center justify-center text-muted hover:text-ink hover:bg-subtle transition-colors shrink-0"
            aria-label={collapsed ? "Expand sidebar" : "Toggle sidebar"}
            title={collapsed ? "Expand sidebar" : "Toggle sidebar"}
          >
            <PanelLeft className="h-4 w-4" />
          </button>

          <Link href="/" className="flex items-center gap-2 shrink-0 min-w-0">
            <div className="h-7 w-7 rounded-lg bg-ink text-white flex items-center justify-center shrink-0">
              <Scale className="h-4 w-4" />
            </div>
            <div className="flex flex-col leading-none min-w-0">
              <span className="font-medium text-[15px] tracking-tight text-ink truncate">
                {workspaceName && workspaceName !== "ReconcileOps Workspace"
                  ? workspaceName
                  : "ReconcileOps"}
              </span>
              {workspaceName && workspaceName !== "ReconcileOps Workspace" && (
                <span className="text-[11px] text-muted truncate mt-0.5">
                  ReconcileOps
                </span>
              )}
            </div>
          </Link>

          <span className="h-4 w-px bg-line mx-1 hidden sm:inline-block" />

          <nav
            aria-label="Breadcrumb"
            className="hidden sm:flex items-center gap-1.5 text-[14px] min-w-0 truncate"
          >
            <span className="text-muted">{currentNav.section}</span>
            <span className="text-faint">›</span>
            <span className="font-medium text-ink truncate">
              {currentNav.label}
            </span>
          </nav>
        </div>

        {/* Center: Search */}
        <form
          onSubmit={handleSearchSubmit}
          className="hidden md:flex items-center flex-1 max-w-[360px] mx-2"
        >
          <div className="relative w-full">
            <Search className="h-3.5 w-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchRef}
              type="text"
              value={searchValue}
              onChange={(e) => setSearchValue(e.target.value)}
              aria-label="Search invoices, receipts, cases"
              placeholder="Search invoices, receipts, cases"
              className="w-full h-9 pl-8 pr-11 rounded-lg bg-white border border-line text-[14px] text-ink placeholder:text-muted focus:bg-white focus:border-accent focus:outline-none transition-colors"
            />
            <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[12px] font-mono text-muted bg-white border border-line rounded px-1.5 py-0.5 leading-none">
              ⌘K
            </span>
          </div>
        </form>

        {/* Right: Env Segmented Pill + Bell + User Menu */}
        <div className="flex items-center gap-1 sm:gap-2.5 shrink-0">
          {/* Production | Sandbox Segmented Pill (hidden below sm; available in mobile drawer) */}
          <div className="hidden sm:inline-flex items-center bg-sunken p-0.5 rounded-lg">
            <button
              type="button"
              onClick={() => setDemoEnv("PRODUCTION")}
              className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-md text-[13px] font-medium transition-all ${
                demoEnv === "PRODUCTION"
                  ? "bg-white text-ink shadow-sm font-medium"
                  : "text-muted hover:text-ink"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  demoEnv === "PRODUCTION" ? "bg-good" : "bg-faint"
                }`}
              />
              Production
            </button>
            <button
              type="button"
              onClick={() => setDemoEnv("SANDBOX")}
              className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-md text-[13px] font-medium transition-all ${
                demoEnv === "SANDBOX"
                  ? "bg-white text-warn shadow-sm font-medium"
                  : "text-muted hover:text-ink"
              }`}
            >
              {demoEnv === "SANDBOX" && (
                <span className="h-1.5 w-1.5 rounded-full bg-warn-solid" />
              )}
              Sandbox
            </button>
          </div>

          {/* Notification Bell + Interactive Popover */}
          <div className="relative shrink-0" ref={notifRef}>
            <button
              type="button"
              onClick={handleToggleNotif}
              aria-expanded={notifOpen}
              aria-haspopup="dialog"
              className={`relative h-8 w-8 rounded-md flex items-center justify-center transition-colors shrink-0 ${
                notifOpen
                  ? "bg-accent-soft text-accent"
                  : "text-muted hover:text-ink hover:bg-subtle"
              }`}
              title={bellLabel}
              aria-label={bellLabel}
            >
              <Bell className="h-4 w-4" />
              {notifError ? (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-bad text-white text-[11px] font-medium flex items-center justify-center leading-none">
                  !
                </span>
              ) : notifCount > 0 ? (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-bad text-white text-[11px] font-medium flex items-center justify-center leading-none">
                  {notifCount > 9 ? "9+" : notifCount}
                </span>
              ) : null}
            </button>

            {notifOpen && (
              <div
                role="dialog"
                aria-label="Notifications"
                className="fixed sm:absolute right-2 sm:right-0 top-14 sm:top-auto sm:mt-1.5 w-[calc(100vw-16px)] sm:w-96 max-w-sm rounded-2xl bg-white border border-line shadow-lg z-50 overflow-hidden"
              >
                <div className="px-3.5 py-2.5 border-b border-line flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] font-medium text-ink">
                      Notifications
                    </span>
                    {notifCount > 0 && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[12px] font-medium bg-bad-soft text-bad">
                        {notifCount}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadNotifications()}
                    disabled={notifLoading}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[13px] text-muted hover:text-ink hover:bg-subtle disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${notifLoading ? "animate-spin" : ""}`}
                    />
                    Refresh
                  </button>
                </div>

                <div className="max-h-80 overflow-y-auto divide-y divide-line">
                  {notifError && (
                    <div className="px-4 py-4 bg-bad-soft text-center">
                      <div className="text-[14px] font-medium text-bad">
                        Gagal memuat
                      </div>
                      <div className="mt-0.5 text-[13px] text-bad">
                        {notifError}
                      </div>
                      <button
                        type="button"
                        onClick={() => void loadNotifications()}
                        disabled={notifLoading}
                        className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-bad-line text-[13px] font-medium text-bad hover:bg-bad-soft disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${notifLoading ? "animate-spin" : ""}`}
                        />
                        Coba lagi
                      </button>
                    </div>
                  )}
                  {notifLoading && notifications.length === 0 && !notifError ? (
                    <div className="px-4 py-6 text-center text-[13px] text-muted">
                      Loading notifications...
                    </div>
                  ) : notifications.length === 0 && !notifError ? (
                    <div className="px-4 py-6 text-center">
                      <div className="text-[14px] font-medium text-ink">
                        All caught up
                      </div>
                      <div className="mt-0.5 text-[13px] text-muted">
                        No pending approvals or open exceptions in {demoEnv}.
                      </div>
                    </div>
                  ) : (
                    notifications.slice(0, 12).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setNotifOpen(false);
                          router.push(item.href);
                        }}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-subtle transition-colors flex items-start gap-2.5"
                      >
                        <span
                          className={`mt-0.5 h-2 w-2 rounded-full shrink-0 ${
                            item.kind === "PROPOSAL"
                              ? "bg-accent"
                              : "bg-bad"
                          }`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] font-medium text-ink truncate">
                              {item.title}
                            </span>
                            <span
                              className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                item.kind === "PROPOSAL"
                                  ? "bg-accent-soft text-accent"
                                  : "bg-bad-soft text-bad"
                              }`}
                            >
                              {item.badge}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[13px] text-muted line-clamp-2">
                            {item.subtitle}
                          </div>
                          <div className="mt-1 flex items-center gap-1 text-[12px] text-muted">
                            <Clock className="h-3 w-3" />
                            <span>{formatJakartaTime(item.timestamp)}</span>
                          </div>
                        </div>
                        <ArrowRight className="h-3.5 w-3.5 text-muted mt-1 shrink-0" />
                      </button>
                    ))
                  )}
                </div>

                <div className="px-3.5 py-2 border-t border-line bg-white flex items-center justify-between text-[13px]">
                  <Link
                    href="/exceptions"
                    onClick={() => setNotifOpen(false)}
                    className="font-medium text-accent hover:underline"
                  >
                    View all exceptions
                  </Link>
                  <Link
                    href="/audit"
                    onClick={() => setNotifOpen(false)}
                    className="text-muted hover:text-ink"
                  >
                    Audit log
                  </Link>
                </div>
              </div>
            )}
          </div>

          {/* User Avatar + Dropdown */}
          <div className="relative shrink-0" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              className="flex items-center gap-1.5 sm:gap-2 p-1 sm:pl-1.5 sm:pr-2 sm:py-1 rounded-lg hover:bg-subtle transition-colors"
            >
              <div className="h-7 w-7 rounded-full bg-accent-soft text-accent text-[12px] font-medium flex items-center justify-center shrink-0">
                {initials}
              </div>
              <div className="hidden lg:block text-left leading-tight">
                <div className="text-[13px] font-medium text-ink max-w-[120px] truncate">
                  {displayName}
                </div>
                <div className="text-[12px] font-mono text-muted max-w-[120px] truncate">
                  {displaySub}
                </div>
              </div>
              <ChevronDown className="hidden sm:block h-3.5 w-3.5 text-muted" />
            </button>

            {menuOpen && (
              <div className="absolute right-0 mt-1.5 w-64 rounded-2xl bg-white border border-line shadow-lg py-1.5 z-50">
                <div className="px-3 py-2 border-b border-line">
                  <div className="text-[13px] font-medium text-ink truncate">
                    {displayName}
                  </div>
                  <div className="text-[12px] font-mono text-muted truncate">
                    {displaySub}
                  </div>
                  <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-accent-soft text-accent">
                    {isPendingAccount
                      ? "PENDING APPROVAL"
                      : authUser
                      ? authUser.roles.join(" · ")
                      : activeUserMeta.role}
                  </div>
                </div>

                {SHOW_DEMO_UI && (
                  <div className="py-1.5 border-b border-line">
                    <div className="px-3 pb-1 text-[11px] font-medium text-muted">
                      Switch demo role
                    </div>
                    {switchError && (
                      <div className="mx-3 mb-1.5 rounded bg-bad-soft px-2 py-1 text-[12px] text-bad">
                        {switchError}
                      </div>
                    )}
                    {DEMO_USERS.map((u) => {
                      const active = authUser
                        ? authUser.email.toLowerCase() === u.email.toLowerCase()
                        : u.id === demoUser;
                      const isSwitching = switchingRoleId === u.id;
                      return (
                        <button
                          key={u.id}
                          type="button"
                          disabled={switchingRoleId !== null}
                          onClick={() => void handleSwitchDemoRole(u.id as DemoUser)}
                          className={`w-full px-3 py-1.5 text-left flex items-center justify-between text-[13px] transition-colors disabled:opacity-60 ${
                            active
                              ? "bg-accent-soft text-accent font-medium"
                              : "text-ink hover:bg-subtle"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="truncate">
                              {isSwitching ? "Signing in..." : u.name}
                            </div>
                            <div className="text-[11px] font-mono text-muted truncate">
                              {u.email}
                            </div>
                          </div>
                          {active && !isSwitching && (
                            <Check className="h-3.5 w-3.5 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="pt-1 px-1.5 space-y-0.5">
                  <Link
                    href="/login"
                    onClick={() => setMenuOpen(false)}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[13px] font-medium text-ink hover:bg-subtle"
                  >
                    <LogIn className="h-3.5 w-3.5 text-muted" />
                    {authUser ? "Switch account" : "Sign in with email"}
                  </Link>
                  {authUser && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        void logoutSession();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[13px] font-medium text-bad hover:bg-bad-soft"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Sign out
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Slide-Over Sidebar Drawer (< lg) */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/30"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[256px] max-w-[82vw] h-full bg-white border-r border-line flex flex-col justify-between overflow-y-auto shadow-xl">
            <div>
              <div className="h-14 px-4 border-b border-line flex items-center justify-between">
                <Link
                  href="/"
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center gap-2"
                >
                  <div className="h-7 w-7 rounded-lg bg-ink text-white flex items-center justify-center">
                    <Scale className="h-4 w-4" />
                  </div>
                  <span className="font-medium text-[15px] tracking-tight text-ink">
                    ReconcileOps
                  </span>
                </Link>
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  aria-label="Close navigation menu"
                  className="h-8 w-8 rounded-md flex items-center justify-center text-muted hover:text-ink hover:bg-subtle"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="px-3 pt-3 pb-2 border-b border-line">
                <div className="text-[11px] font-medium text-muted mb-1.5">
                  Environment
                </div>
                <div className="grid grid-cols-2 bg-sunken p-0.5 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setDemoEnv("PRODUCTION")}
                    className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-[13px] font-medium transition-all ${
                      demoEnv === "PRODUCTION"
                        ? "bg-white text-ink shadow-sm font-medium"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        demoEnv === "PRODUCTION" ? "bg-good" : "bg-faint"
                      }`}
                    />
                    Production
                  </button>
                  <button
                    type="button"
                    onClick={() => setDemoEnv("SANDBOX")}
                    className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-[13px] font-medium transition-all ${
                      demoEnv === "SANDBOX"
                        ? "bg-white text-warn shadow-sm font-medium"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    {demoEnv === "SANDBOX" && (
                      <span className="h-1.5 w-1.5 rounded-full bg-warn-solid" />
                    )}
                    Sandbox
                  </button>
                </div>
              </div>
              <nav className="p-2.5 space-y-5">
                {visibleNavGroups.map((group, gIdx) => (
                  <div
                    key={group.title ?? `mobile-group-${gIdx}`}
                    className="space-y-0.5"
                  >
                    {group.title && (
                      <div className="px-2.5 pb-1.5 text-[11px] font-medium text-muted">
                        {group.title}
                      </div>
                    )}
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const active =
                        item.href === "/"
                          ? pathname === "/"
                          : pathname.startsWith(item.href);

                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={() => setMobileOpen(false)}
                          className={`flex items-center gap-2.5 px-2.5 h-9 rounded-lg text-[14px] transition-colors ${
                            active
                              ? "bg-accent-soft text-accent font-medium"
                              : "text-body font-medium hover:bg-subtle hover:text-ink"
                          }`}
                        >
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              active ? "text-accent" : "text-faint"
                            }`}
                          />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      );
                    })}
                  </div>
                ))}
              </nav>
            </div>

            <div className="p-2.5 border-t border-line">
              <a
                href={`${API_BASE_URL}/openapi/v1/docs`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-2.5 px-2.5 h-9 rounded-lg text-[14px] font-medium text-muted hover:bg-subtle hover:text-ink transition-colors"
              >
                <HelpCircle className="h-4 w-4 shrink-0" />
                <span>Help &amp; docs</span>
              </a>
            </div>
          </aside>
        </div>
      )}

      {/* Body: Fixed Sidebar + Scrollable Main Content */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* White Collapsible Sidebar (Desktop >= lg) */}
        <aside
          className={`${
            collapsed ? "w-[64px]" : "w-[232px]"
          } hidden lg:flex shrink-0 bg-canvas flex-col justify-between transition-[width] duration-150 overflow-y-auto`}
        >
          <nav className="p-2.5 space-y-5">
            {visibleNavGroups.map((group, gIdx) => (
              <div key={group.title ?? `group-${gIdx}`} className="space-y-0.5">
                {group.title && !collapsed && (
                  <div className="px-2.5 pb-1.5 text-[11px] font-medium text-muted">
                    {group.title}
                  </div>
                )}
                {group.title && collapsed && (
                  <div className="mx-2 my-2 border-t border-line" />
                )}
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active =
                    item.href === "/"
                      ? pathname === "/"
                      : pathname.startsWith(item.href);

                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      title={collapsed ? item.label : undefined}
                      className={`flex items-center ${
                        collapsed ? "justify-center px-0" : "gap-2.5 px-2.5"
                      } h-9 rounded-lg text-[14px] transition-colors ${
                        active
                          ? "bg-white text-ink font-medium shadow-[0_1px_2px_rgba(20,22,31,0.08)]"
                          : "text-body hover:bg-sunken hover:text-ink"
                      }`}
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          active ? "text-accent" : "text-faint"
                        }`}
                      />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                    </Link>
                  );
                })}
              </div>
            ))}
          </nav>

          {/* Footer: Help & docs */}
          <div className="p-2.5 border-t border-line">
            <a
              href={`${API_BASE_URL}/openapi/v1/docs`}
              target="_blank"
              rel="noreferrer"
              title={collapsed ? "API & docs" : undefined}
              className={`flex items-center ${
                collapsed ? "justify-center px-0" : "gap-2.5 px-2.5"
              } h-9 rounded-lg text-[14px] font-medium text-muted hover:bg-subtle hover:text-ink transition-colors`}
            >
              <HelpCircle className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Help &amp; docs</span>}
            </a>
          </div>
        </aside>

        {/* Scrollable Content Area */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white border-t border-line lg:border-l lg:rounded-tl-2xl">
          {demoEnv === "SANDBOX" && (
            <div className="shrink-0 bg-warn-soft border-b border-warn-line px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-[13px] text-warn">
              <span>
                <strong>Mode Latihan (Sandbox)</strong> — Data di sini terpisah dari
                Production, aman untuk uji coba alur rekonsiliasi.
              </span>
              <button
                type="button"
                onClick={() => setDemoEnv("PRODUCTION")}
                className="font-medium underline hover:opacity-80"
              >
                Kembali ke Production
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto">
            <main className="px-4 sm:px-6 lg:px-10 py-7 max-w-[1280px] w-full mx-auto">
              {authReady && isPendingAccount ? (
                <div className="max-w-lg mx-auto my-12 rounded-2xl border border-line bg-white p-6 shadow-sm space-y-4">
                  <div className="inline-flex items-center px-2.5 py-1 rounded-md bg-warn-soft text-warn text-[12px] font-medium">
                    Menunggu Persetujuan Admin
                  </div>
                  <div className="space-y-1.5">
                    <h1 className="text-[18px] font-medium text-ink">
                      Akun kamu sudah terdaftar di {workspaceName}
                    </h1>
                    <p className="text-[14px] text-muted leading-relaxed">
                      Demi keamanan data keuangan, setiap akun baru perlu diaktifkan
                      dan diberi peran (Analyst / Reviewer / Viewer) oleh Admin
                      workspace terlebih dahulu. Hubungi Admin kamu, lalu klik{" "}
                      <strong>Cek ulang status</strong> di bawah.
                    </p>
                  </div>
                  <div className="rounded-lg bg-subtle border border-line px-3.5 py-2.5 text-[13px] text-body">
                    Login sebagai{" "}
                    <span className="font-mono font-medium text-ink">
                      {authUser?.email}
                    </span>
                  </div>
                  <div className="pt-1 flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void refreshAuthSession()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[14px] font-medium transition-colors"
                    >
                      <RefreshCw className="h-4 w-4" />
                      Cek ulang status
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void logoutSession().then(() => {
                          router.replace("/login");
                        });
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-line-strong bg-white hover:bg-subtle text-ink text-[14px] font-medium transition-colors"
                    >
                      <LogOut className="h-4 w-4" />
                      Sign out
                    </button>
                  </div>
                </div>
              ) : canRenderWorkspace ? (
                children
              ) : (
                <div className="space-y-6" aria-label="Loading authorized workspace">
                  <PageHeaderSkeleton />
                  <KpiStripSkeleton cols={4} />
                </div>
              )}
            </main>
          </div>
        </div>
      </div>
    </div>
  );
}
