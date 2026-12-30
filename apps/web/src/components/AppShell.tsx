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
  PanelLeft,
  Search,
  Bell,
  HelpCircle,
  ChevronDown,
  LogIn,
  LogOut,
  Check,
  CheckCheck,
  X,
  RefreshCw,
  ArrowRight,
  Clock,
  UserCog,
  Users,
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
import { CommandPalette } from "./CommandPalette";
import { BrandMark } from "./BrandLogo";
import { ThemeToggle } from "./ThemeToggle";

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
  const [readNotifIds, setReadNotifIds] = useState<string[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifError, setNotifError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [switchingRoleId, setSwitchingRoleId] = useState<DemoUser | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const notifRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMobileOpen(false);
    setNotifOpen(false);
    setCommandOpen(false);
  }, [pathname]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setMenuOpen(false);
        setNotifOpen(false);
        setCommandOpen((prev) => !prev);
      }
      if (e.key === "Escape") {
        setMenuOpen(false);
        setNotifOpen(false);
        setMobileOpen(false);
        setCommandOpen(false);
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
  const isStudioRoute = pathname === "/developer/flows/new";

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
    pathname === "/help" ||
    pathname.startsWith("/help/") ||
    pathname === "/profile" ||
    pathname.startsWith("/profile/") ||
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
        err instanceof Error ? err.message : "Could not load notifications"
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

  const routeSearchQuery = useCallback(
    (rawInput: string) => {
      const raw = rawInput.trim();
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
    },
    [router]
  );

  const notifStorageKey = `reconcileops:read-notifs:${
    authUser?.userId || demoUser
  }:${demoEnv}`;

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(notifStorageKey);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      setReadNotifIds(Array.isArray(parsed) ? parsed.map(String) : []);
    } catch {
      setReadNotifIds([]);
    }
  }, [notifStorageKey]);

  const markNotifRead = useCallback(
    (id: string) => {
      setReadNotifIds((prev) => {
        if (prev.includes(id)) return prev;
        const next = [...prev, id].slice(-200);
        try {
          window.localStorage.setItem(notifStorageKey, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
        return next;
      });
    },
    [notifStorageKey]
  );

  const markAllNotifsRead = useCallback(() => {
    const allIds = notifications.map((n) => n.id);
    if (allIds.length === 0) return;
    setReadNotifIds((prev) => {
      const next = Array.from(new Set([...prev, ...allIds])).slice(-200);
      try {
        window.localStorage.setItem(notifStorageKey, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, [notifications, notifStorageKey]);

  if (isLoginRoute) {
    return <div className="min-h-dvh bg-white text-ink">{children}</div>;
  }

  const canRenderWorkspace =
    authReady && Boolean(authUser) && !isPendingAccount && isRouteAllowed;

  if (isStudioRoute) {
    return (
      <div className="min-h-dvh bg-canvas text-ink">
        {canRenderWorkspace ? (
          children
        ) : (
          <div className="p-8 space-y-6 max-w-4xl mx-auto" aria-label="Loading studio">
            <PageHeaderSkeleton />
            <KpiStripSkeleton cols={3} />
          </div>
        )}
      </div>
    );
  }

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
    pathname === "/help" || pathname.startsWith("/help/")
      ? {
          href: "/help",
          label: "Help & guide",
          section: "Workspace",
          icon: HelpCircle,
          allowedRoles: [],
        }
      : pathname === "/profile" || pathname.startsWith("/profile/")
      ? {
          href: "/profile",
          label: "Profile & preferences",
          section: "Workspace",
          icon: UserCog,
          allowedRoles: [],
        }
      : ALL_NAV_ITEMS.find((item) =>
          item.href === "/" ? pathname === "/" : pathname.startsWith(item.href)
        ) ?? ALL_NAV_ITEMS[0];

  const displayName =
    authUser?.userName ||
    (authUser as { name?: string } | null)?.name ||
    authUser?.email ||
    activeUserMeta.name;
  const shortDisplayName = displayName.replace(/\s*\(.*\)$/, "").trim() || displayName;
  const displaySub = authUser ? authUser.email : demoUser;
  const initials = getInitials(shortDisplayName);

  const handleSidebarToggle = () => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileOpen((o) => !o);
    } else {
      setCollapsed((c) => !c);
    }
  };

  const readNotifSet = new Set(readNotifIds);
  const unreadNotifCount = notifications.filter(
    (n) => !readNotifSet.has(n.id)
  ).length;
  const bellLabel = notifError
    ? "Notifications failed to load"
    : unreadNotifCount > 0
    ? `Notifications (${unreadNotifCount} unread)`
    : "Notifications (all read)";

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
    <div className="h-dvh overflow-hidden bg-canvas text-ink flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2 focus:rounded-lg focus:bg-accent focus:text-white focus:text-[13px] focus:font-medium"
      >
        Skip to main content
      </a>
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
            <BrandMark size="sm" />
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

        {/* Center: Command Palette Trigger */}
        <div className="hidden md:flex items-center flex-1 max-w-[360px] mx-2">
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setNotifOpen(false);
              setCommandOpen(true);
            }}
            aria-label="Open command palette (⌘K)"
            className="w-full h-9 px-3 rounded-lg bg-white border border-line hover:border-line-strong text-[13.5px] text-muted flex items-center justify-between gap-2 transition-colors focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20"
          >
            <span className="inline-flex items-center gap-2 truncate">
              <Search className="h-3.5 w-3.5 text-muted shrink-0" aria-hidden="true" />
              <span className="truncate">Jump to page, invoice, or case…</span>
            </span>
            <kbd className="text-[12px] font-mono text-muted bg-subtle border border-line rounded px-1.5 py-0.5 leading-none shrink-0">
              ⌘&nbsp;K
            </kbd>
          </button>
        </div>

        {/* Right: Env Segmented Pill + Bell + User Menu */}
        <div className="flex items-center gap-1 sm:gap-2.5 shrink-0">
          {/* Production | Sandbox Segmented Pill (hidden below sm; available in mobile drawer) */}
          <div className="hidden sm:inline-flex items-center bg-sunken p-0.5 rounded-lg">
            <button
              type="button"
              onClick={() => setDemoEnv("PRODUCTION")}
              className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-md text-[13px] font-medium transition-colors ${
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
              className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-md text-[13px] font-medium transition-colors ${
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

          {/* Theme Toggle (Light / Dark) */}
          <ThemeToggle />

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
              ) : unreadNotifCount > 0 ? (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-bad text-white text-[11px] font-medium flex items-center justify-center leading-none">
                  {unreadNotifCount > 9 ? "9+" : unreadNotifCount}
                </span>
              ) : null}
            </button>

            {notifOpen && (
              <div
                role="dialog"
                aria-label="Notifications"
                className="fixed sm:absolute right-2 sm:right-0 top-14 sm:top-auto sm:mt-1.5 w-[calc(100vw-16px)] sm:w-96 max-w-sm rounded-2xl bg-white border border-line shadow-lg z-50 overflow-hidden overscroll-contain"
              >
                <div className="px-3.5 py-2.5 border-b border-line flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] font-medium text-ink">
                      Notifications
                    </span>
                    {unreadNotifCount > 0 && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[12px] font-medium bg-bad-soft text-bad">
                        {unreadNotifCount}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {unreadNotifCount > 0 && (
                      <button
                        type="button"
                        onClick={markAllNotifsRead}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12.5px] font-medium text-accent hover:bg-accent-soft transition-colors"
                      >
                        <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        Mark all read
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void loadNotifications()}
                      disabled={notifLoading}
                      aria-label="Refresh notifications"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12.5px] text-muted hover:text-ink hover:bg-subtle disabled:opacity-50 transition-colors"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${notifLoading ? "animate-spin" : ""}`}
                        aria-hidden="true"
                      />
                      Refresh
                    </button>
                  </div>
                </div>

                <div className="max-h-80 overflow-y-auto overscroll-contain divide-y divide-line">
                  {notifError && (
                    <div className="px-4 py-4 bg-bad-soft text-center">
                      <div className="text-[14px] font-medium text-bad">
                        Could not load notifications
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
                          aria-hidden="true"
                        />
                        Try again
                      </button>
                    </div>
                  )}
                  {notifLoading && notifications.length === 0 && !notifError ? (
                    <div className="px-4 py-6 text-center text-[13px] text-muted">
                      Loading notifications…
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
                    notifications.slice(0, 12).map((item) => {
                      const isRead = readNotifSet.has(item.id);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            markNotifRead(item.id);
                            setNotifOpen(false);
                            router.push(item.href);
                          }}
                          className={`w-full px-3.5 py-2.5 text-left hover:bg-subtle transition-colors flex items-start gap-2.5 ${
                            isRead ? "opacity-70" : ""
                          }`}
                        >
                          <span
                            className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${
                              isRead
                                ? "bg-line-strong"
                                : item.kind === "PROPOSAL"
                                ? "bg-accent"
                                : "bg-bad"
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`text-[13px] truncate ${
                                  isRead
                                    ? "font-normal text-body"
                                    : "font-medium text-ink"
                                }`}
                              >
                                {item.title}
                              </span>
                              <span
                                className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                  isRead
                                    ? "bg-subtle text-muted"
                                    : item.kind === "PROPOSAL"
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
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              <span>{formatJakartaTime(item.timestamp)}</span>
                            </div>
                          </div>
                          <ArrowRight
                            className="h-3.5 w-3.5 text-muted mt-1 shrink-0"
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })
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
              aria-label={`Account menu for ${shortDisplayName}`}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              className="flex items-center gap-2 p-1 sm:pl-1.5 sm:pr-2 sm:py-1 rounded-lg hover:bg-subtle transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            >
              <div className="h-7 w-7 rounded-full bg-accent-soft text-accent text-[12px] font-medium flex items-center justify-center shrink-0">
                {initials}
              </div>
              <div className="hidden lg:block text-left leading-tight">
                <div className="text-[13px] font-medium text-ink max-w-[140px] truncate">
                  {shortDisplayName}
                </div>
                <div className="text-[11.5px] font-mono text-muted max-w-[140px] truncate">
                  {displaySub}
                </div>
              </div>
              <ChevronDown
                className={`hidden sm:block h-3.5 w-3.5 text-muted transition-transform ${
                  menuOpen ? "rotate-180" : ""
                }`}
                aria-hidden="true"
              />
            </button>

            {menuOpen && (
              <div className="absolute right-0 mt-1.5 w-64 rounded-2xl bg-white border border-line shadow-lg py-2 z-50 overscroll-contain">
                <div className="px-3.5 pb-2.5 border-b border-line flex items-start gap-2.5">
                  <div className="h-9 w-9 rounded-full bg-accent-soft text-accent text-[13px] font-medium flex items-center justify-center shrink-0 mt-0.5">
                    {initials}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-medium text-ink truncate">
                      {displayName}
                    </div>
                    <div className="text-[12px] font-mono text-muted truncate">
                      {displaySub}
                    </div>
                    <div className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-accent-soft text-accent">
                      {isPendingAccount
                        ? "Pending approval"
                        : authUser
                        ? authUser.roles.join(" · ")
                        : activeUserMeta.role}
                    </div>
                  </div>
                </div>

                <div className="p-1.5 space-y-0.5">
                  {authUser && (
                    <Link
                      href="/profile"
                      onClick={() => setMenuOpen(false)}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
                    >
                      <UserCog className="h-4 w-4 text-muted" aria-hidden="true" />
                      Profile &amp; preferences
                    </Link>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      void logoutSession().then(() => {
                        router.replace("/login");
                      });
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
                  >
                    <Users className="h-4 w-4 text-muted" aria-hidden="true" />
                    Switch persona
                  </button>
                </div>

                {authUser && (
                  <div className="pt-1.5 px-1.5 border-t border-line">
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        void logoutSession().then(() => {
                          router.replace("/login");
                        });
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium text-bad hover:bg-bad-soft transition-colors"
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      Sign out
                    </button>
                  </div>
                )}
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
          <aside className="relative z-10 w-[256px] max-w-[82vw] h-full bg-white border-r border-line flex flex-col justify-between overflow-y-auto overscroll-contain shadow-xl">
            <div>
              <div className="h-14 px-4 border-b border-line flex items-center justify-between">
                <Link
                  href="/"
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center gap-2"
                >
                  <BrandMark size="sm" />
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
                    className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-[13px] font-medium transition-colors ${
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
                    className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-[13px] font-medium transition-colors ${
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

            <div className="p-2.5 border-t border-line space-y-0.5">
              <Link
                href="/help"
                onClick={() => setMobileOpen(false)}
                className={`flex items-center gap-2.5 px-2.5 h-9 rounded-lg text-[14px] font-medium transition-colors ${
                  pathname.startsWith("/help")
                    ? "bg-accent-soft text-accent"
                    : "text-muted hover:bg-subtle hover:text-ink"
                }`}
              >
                <HelpCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Help &amp; guide</span>
              </Link>
              {authUser && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    void logoutSession().then(() => {
                      router.replace("/login");
                    });
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 h-9 rounded-lg text-[14px] font-medium text-muted hover:bg-bad-soft/70 hover:text-bad transition-colors"
                >
                  <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Sign out</span>
                </button>
              )}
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

          {/* Footer: Help & guide + Sign out */}
          <div className="p-2.5 border-t border-line space-y-0.5">
            <Link
              href="/help"
              title={collapsed ? "Help & guide" : undefined}
              className={`flex items-center ${
                collapsed ? "justify-center px-0" : "gap-2.5 px-2.5"
              } h-9 rounded-lg text-[14px] font-medium transition-colors ${
                pathname.startsWith("/help")
                  ? "bg-white text-ink shadow-[0_1px_2px_rgba(20,22,31,0.08)]"
                  : "text-muted hover:bg-sunken hover:text-ink"
              }`}
            >
              <HelpCircle
                className={`h-4 w-4 shrink-0 ${
                  pathname.startsWith("/help") ? "text-accent" : ""
                }`}
                aria-hidden="true"
              />
              {!collapsed && <span>Help &amp; guide</span>}
            </Link>
            {authUser && (
              <button
                type="button"
                title={collapsed ? "Sign out" : undefined}
                aria-label="Sign out"
                onClick={() => {
                  void logoutSession().then(() => {
                    router.replace("/login");
                  });
                }}
                className={`w-full flex items-center ${
                  collapsed ? "justify-center px-0" : "gap-2.5 px-2.5"
                } h-9 rounded-lg text-[14px] font-medium text-muted hover:bg-bad-soft/70 hover:text-bad transition-colors`}
              >
                <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                {!collapsed && <span>Sign out</span>}
              </button>
            )}
          </div>
        </aside>

        {/* Scrollable Content Area */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white border-t border-line lg:border-l lg:rounded-tl-2xl">
          {demoEnv === "SANDBOX" && (
            <div className="shrink-0 bg-warn-soft/80 border-b border-warn-line px-4 sm:px-6 lg:px-8 h-9 flex items-center justify-between gap-3 text-[12.5px] text-warn">
              <span className="truncate">
                <strong>Sandbox mode</strong> — Isolated from Production for
                safe reconciliation testing.
              </span>
              <button
                type="button"
                onClick={() => setDemoEnv("PRODUCTION")}
                className="font-medium underline hover:opacity-80 shrink-0"
              >
                Switch to Production
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto">
            <main
              id="main-content"
              className="px-4 sm:px-6 lg:px-8 py-7 max-w-[1680px] w-full mx-auto"
            >
              {authReady && isPendingAccount ? (
                <div className="max-w-lg mx-auto my-12 rounded-2xl border border-line bg-white p-6 shadow-sm space-y-4">
                  <div className="inline-flex items-center px-2.5 py-1 rounded-md bg-warn-soft text-warn text-[12px] font-medium">
                    Pending Admin Approval
                  </div>
                  <div className="space-y-1.5">
                    <h1 className="text-[18px] font-medium text-ink">
                      Your account is registered at {workspaceName}
                    </h1>
                    <p className="text-[14px] text-muted leading-relaxed">
                      To protect financial records, every new account must be
                      activated and assigned a role (Analyst, Reviewer, or
                      Viewer) by a Workspace Admin. Contact your Admin, then
                      click <strong>Check status again</strong> below.
                    </p>
                  </div>
                  <div className="rounded-lg bg-subtle border border-line px-3.5 py-2.5 text-[13px] text-body">
                    Signed in as{" "}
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
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      Check status again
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
                      <LogOut className="h-4 w-4" aria-hidden="true" />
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

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        navItems={visibleNavItems}
        demoEnv={demoEnv}
        onSwitchEnv={setDemoEnv}
        onNavigate={(href) => router.push(href)}
        onSearchQuery={routeSearchQuery}
      />
    </div>
  );
}
