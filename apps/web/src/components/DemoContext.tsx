"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  DEMO_USERS,
  STORAGE_ENV_KEY,
  STORAGE_USER_KEY,
  apiFetch,
  clearStoredSessionToken,
  getStoredSessionToken,
  setStoredSessionToken,
  type AuthMeResponse,
  type AuthSessionResponse,
  type AuthUser,
  type DemoEnv,
  type DemoUser,
  type DemoUserOption,
} from "@/lib/api";

interface DemoContextValue {
  demoUser: DemoUser;
  demoEnv: DemoEnv;
  authUser: AuthUser | null;
  authReady: boolean;
  workspaceName: string;
  setWorkspaceName: (name: string) => void;
  refreshAuthSession: () => Promise<void>;
  activeUserMeta: DemoUserOption;
  setDemoUser: (user: DemoUser) => void;
  switchDemoRole: (user: DemoUser) => Promise<void>;
  setDemoEnv: (env: DemoEnv) => void;
  loginWithSession: (token: string, user: AuthUser, persist?: boolean) => void;
  logoutSession: () => Promise<void>;
  contextVersion: number;
}

function normalizeAuthUser(raw: unknown): AuthUser | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const userId = String(r.userId ?? r.id ?? "");
  const email = String(r.email ?? "");
  const userName = String(r.userName ?? r.name ?? email ?? "User");
  const roles = Array.isArray(r.roles) ? (r.roles as string[]) : [];
  const rawStatus =
    typeof r.status === "string" ? r.status.toUpperCase() : undefined;
  const status: "ACTIVE" | "PENDING" | undefined =
    rawStatus === "ACTIVE" || rawStatus === "PENDING" ? rawStatus : undefined;
  if (!userId && !email) return null;
  return { userId, email, userName, roles, ...(status ? { status } : {}) };
}

const DemoContext = createContext<DemoContextValue | null>(null);

export function DemoProvider({ children }: { children: React.ReactNode }) {
  const [demoUser, setDemoUserState] = useState<DemoUser>("analyst-1");
  const [demoEnv, setDemoEnvState] = useState<DemoEnv>("PRODUCTION");
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [workspaceName, setWorkspaceName] = useState<string>("ReconcileOps Workspace");
  const [authReady, setAuthReady] = useState(false);
  const [contextVersion, setContextVersion] = useState(0);

  const refreshAuthSession = useCallback(async () => {
    try {
      const res = await apiFetch<AuthMeResponse>("/internal/v1/auth/me");
      if (res.authenticated && res.user) {
        const normalized = normalizeAuthUser(res.user);
        setAuthUser(normalized);
        if (res.workspaceName && res.workspaceName.trim()) {
          setWorkspaceName(res.workspaceName.trim());
        }
        const matchedDemo = DEMO_USERS.find(
          (u) => u.email.toLowerCase() === normalized?.email.toLowerCase()
        );
        if (matchedDemo) {
          setDemoUserState(matchedDemo.id);
          window.localStorage.setItem(STORAGE_USER_KEY, matchedDemo.id);
        }
      } else {
        if (getStoredSessionToken()) {
          clearStoredSessionToken();
        }
        setAuthUser(null);
      }
    } catch {
      setAuthUser(null);
    } finally {
      setAuthReady(true);
      setContextVersion((v) => v + 1);
    }
  }, []);

  useEffect(() => {
    const savedUser = window.localStorage.getItem(STORAGE_USER_KEY) as DemoUser | null;
    const savedEnv = window.localStorage.getItem(STORAGE_ENV_KEY) as DemoEnv | null;
    if (savedUser && DEMO_USERS.some((u) => u.id === savedUser)) {
      setDemoUserState(savedUser);
    }
    if (savedEnv === "SANDBOX" || savedEnv === "PRODUCTION") {
      setDemoEnvState(savedEnv);
    }

    void refreshAuthSession();
  }, [refreshAuthSession]);

  const setDemoUser = useCallback((user: DemoUser) => {
    setDemoUserState(user);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_USER_KEY, user);
    }
    setContextVersion((v) => v + 1);
  }, []);

  const setDemoEnv = useCallback((env: DemoEnv) => {
    setDemoEnvState(env);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_ENV_KEY, env);
    }
    setContextVersion((v) => v + 1);
  }, []);

  const loginWithSession = useCallback(
    (token: string, user: AuthUser, persist = true) => {
      setStoredSessionToken(token, persist);
      const normalized = normalizeAuthUser(user);
      setAuthUser(normalized);
      const matchedDemo = DEMO_USERS.find(
        (u) => u.email.toLowerCase() === normalized?.email.toLowerCase()
      );
      if (matchedDemo) {
        setDemoUserState(matchedDemo.id);
        if (typeof window !== "undefined") {
          window.localStorage.setItem(STORAGE_USER_KEY, matchedDemo.id);
        }
      }
      setAuthReady(true);
      setContextVersion((v) => v + 1);
    },
    []
  );

  const switchDemoRole = useCallback(
    async (user: DemoUser) => {
      const target = DEMO_USERS.find((u) => u.id === user);
      if (!target) return;
      const res = await apiFetch<AuthSessionResponse>("/internal/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: target.email,
          password: "reconcile123",
        }),
      });
      loginWithSession(res.token, res.user);
    },
    [loginWithSession]
  );

  const logoutSession = useCallback(async () => {
    try {
      await apiFetch<{ ok: boolean }>("/internal/v1/auth/logout", {
        method: "POST",
      });
    } catch {
      // Ignore network/session errors during logout cleanup
    } finally {
      clearStoredSessionToken();
      setAuthUser(null);
      setContextVersion((v) => v + 1);
    }
  }, []);

  const activeUserMeta = useMemo(
    () => DEMO_USERS.find((u) => u.id === demoUser) ?? DEMO_USERS[0],
    [demoUser]
  );

  const value = useMemo(
    () => ({
      demoUser,
      demoEnv,
      authUser,
      authReady,
      workspaceName,
      setWorkspaceName,
      refreshAuthSession,
      activeUserMeta,
      setDemoUser,
      switchDemoRole,
      setDemoEnv,
      loginWithSession,
      logoutSession,
      contextVersion,
    }),
    [
      demoUser,
      demoEnv,
      authUser,
      authReady,
      workspaceName,
      refreshAuthSession,
      activeUserMeta,
      setDemoUser,
      switchDemoRole,
      setDemoEnv,
      loginWithSession,
      logoutSession,
      contextVersion,
    ]
  );

  return <DemoContext.Provider value={value}>{children}</DemoContext.Provider>;
}

export function useDemoContext(): DemoContextValue {
  const ctx = useContext(DemoContext);
  if (!ctx) {
    throw new Error("useDemoContext must be used inside DemoProvider");
  }
  return ctx;
}
