import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { Role } from "@reconcileops/domain";
import { HttpError } from "../db/store.js";

export const SESSION_COOKIE_NAME = "ro_session";
export const SESSION_TTL_SECONDS = 86400; // 24h

const COMMON_PASSWORDS = new Set<string>([
  "password",
  "password1",
  "password123",
  "password1234",
  "password12345",
  "12345678",
  "123456789",
  "1234567890",
  "123456789012",
  "qwerty123",
  "qwertyuiop",
  "qwertyuiop12",
  "reconcile123",
  "admin123",
  "admin1234",
  "admin1234567",
  "welcome123",
  "welcome12345",
  "letmein123",
  "letmein12345",
  "changeme",
  "changeme1234",
  "iloveyou",
  "iloveyou1234",
  "abc123456",
  "abc123456789",
]);

export function validateStrongPassword(password: string): void {
  if (!password || password.length < 8) {
    throw new HttpError(
      400,
      "WEAK_PASSWORD",
      "Password must be at least 8 characters long"
    );
  }
  if (/^(.)\1+$/.test(password)) {
    throw new HttpError(
      400,
      "WEAK_PASSWORD",
      "Password cannot consist of a single repeated character"
    );
  }
  if (COMMON_PASSWORDS.has(password.trim().toLowerCase())) {
    throw new HttpError(
      400,
      "WEAK_PASSWORD",
      "Password is too common. Please choose a stronger password"
    );
  }
}

export interface AuthStateSnapshot {
  usersByEmail: Map<string, AuthUserRecord>;
  usersById: Map<string, AuthUserRecord>;
  revokedTokens: Set<string>;
  revokedJtis: Set<string>;
}

let ephemeralSessionSecret: string | null = null;

export function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) {
    return envSecret;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET environment variable is required in production");
  }
  if (!ephemeralSessionSecret) {
    ephemeralSessionSecret = randomBytes(32).toString("hex");
  }
  return ephemeralSessionSecret;
}

export type AuthUserStatus = "ACTIVE" | "PENDING" | "DISABLED";

export interface AuthUserRecord {
  id: string;
  email: string;
  name: string;
  roles: Role[];
  status: AuthUserStatus;
  isDemo?: boolean;
  passwordHash: string;
  tokenVersion?: number;
  createdAt: string;
}

export interface PublicAuthUser {
  id: string;
  email: string;
  name: string;
  roles: Role[];
  status: AuthUserStatus;
}

export interface SessionPayload {
  jti: string;
  userId: string;
  email: string;
  name: string;
  roles: Role[];
  tv?: number;
  iat: number;
  exp: number;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) {
    return false;
  }
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  try {
    const derived = scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) {
      return false;
    }
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) {
    return result;
  }
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

function toPublicUser(user: AuthUserRecord): PublicAuthUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    roles: [...user.roles],
    status: user.status,
  };
}

const SEEDED_USERS: Array<{
  id: string;
  email: string;
  name: string;
  roles: Role[];
  isDemo: true;
}> = [
  {
    id: "analyst-1",
    email: "analyst@reconcileops.id",
    name: "Rina (AR/AP Analyst)",
    roles: ["ANALYST"],
    isDemo: true,
  },
  {
    id: "reviewer-1",
    email: "reviewer@reconcileops.id",
    name: "Budi (Finance Reviewer)",
    roles: ["REVIEWER"],
    isDemo: true,
  },
  {
    id: "admin-1",
    email: "admin@reconcileops.id",
    name: "Dewi (Workspace Admin)",
    roles: ["ADMIN"],
    isDemo: true,
  },
  {
    id: "viewer-1",
    email: "viewer@reconcileops.id",
    name: "Andi (Internal Auditor)",
    roles: ["VIEWER"],
    isDemo: true,
  },
  {
    id: "dev-1",
    email: "dev@reconcileops.id",
    name: "Eko (Integration Developer)",
    roles: ["DEVELOPER"],
    isDemo: true,
  },
];

export const DEMO_USER_EMAILS: readonly string[] = SEEDED_USERS.map((u) =>
  u.email.toLowerCase()
);

function isDemoAccount(user?: AuthUserRecord | null, email?: string): boolean {
  if (user?.isDemo === true) {
    return true;
  }
  const normalized = (user?.email ?? email ?? "").trim().toLowerCase();
  return Boolean(normalized && DEMO_USER_EMAILS.includes(normalized));
}

// Cache seeded password hash per process so server startup in tests stays fast
const SEEDED_PASSWORD_HASH = hashPassword("reconcile123");

export class AuthService {
  private readonly usersByEmail = new Map<string, AuthUserRecord>();
  private readonly usersById = new Map<string, AuthUserRecord>();
  private readonly revokedTokens = new Set<string>();
  private readonly revokedJtis = new Set<string>();

  constructor() {
    const now = new Date().toISOString();
    if (process.env.NODE_ENV !== "production") {
      for (const seed of SEEDED_USERS) {
        const record: AuthUserRecord = {
          id: seed.id,
          email: seed.email.toLowerCase(),
          name: seed.name,
          roles: [...seed.roles],
          status: "ACTIVE",
          isDemo: true,
          passwordHash: SEEDED_PASSWORD_HASH,
          createdAt: now,
        };
        this.putUser(record);
      }
    }
    this.ensureBootstrapAdmin();
  }

  private putUser(record: AuthUserRecord): void {
    this.usersByEmail.set(record.email, record);
    this.usersById.set(record.id, record);
  }

  private ensureBootstrapAdmin(): void {
    const bootstrapEmail = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
    const bootstrapPassword = process.env.BOOTSTRAP_ADMIN_PASSWORD?.trim();
    if (!bootstrapEmail || !bootstrapPassword) {
      return;
    }
    if (this.usersByEmail.has(bootstrapEmail)) {
      return;
    }
    if (process.env.NODE_ENV === "production") {
      validateStrongPassword(bootstrapPassword);
    }
    const bootstrapName = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || "Workspace Admin";
    const record: AuthUserRecord = {
      id: "admin-bootstrap",
      email: bootstrapEmail,
      name: bootstrapName,
      roles: ["ADMIN"],
      status: "ACTIVE",
      isDemo: false,
      passwordHash: hashPassword(bootstrapPassword),
      createdAt: new Date().toISOString(),
    };
    this.putUser(record);
  }

  private issueToken(user: AuthUserRecord): string {
    const iat = Math.floor(Date.now() / 1000);
    const payload: SessionPayload = {
      jti: randomUUID(),
      userId: user.id,
      email: user.email,
      name: user.name,
      roles: [...user.roles],
      tv: user.tokenVersion ?? 1,
      iat,
      exp: iat + SESSION_TTL_SECONDS,
    };
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = createHmac("sha256", getSessionSecret()).update(encoded, "utf8").digest("hex");
    return `${encoded}.${sig}`;
  }

  exportUsers(): AuthUserRecord[] {
    return Array.from(this.usersByEmail.values()).map((u) => ({
      ...u,
      roles: [...u.roles],
    }));
  }

  cloneState(): AuthStateSnapshot {
    const usersByEmail = new Map<string, AuthUserRecord>();
    const usersById = new Map<string, AuthUserRecord>();
    for (const user of this.usersById.values()) {
      const copy = structuredClone(user);
      usersByEmail.set(copy.email, copy);
      usersById.set(copy.id, copy);
    }
    return {
      usersByEmail,
      usersById,
      revokedTokens: new Set(this.revokedTokens),
      revokedJtis: new Set(this.revokedJtis),
    };
  }

  restoreState(snapshot: AuthStateSnapshot): void {
    this.usersByEmail.clear();
    this.usersById.clear();
    for (const user of snapshot.usersById.values()) {
      const copy = structuredClone(user);
      this.usersByEmail.set(copy.email, copy);
      this.usersById.set(copy.id, copy);
    }
    this.revokedTokens.clear();
    for (const token of snapshot.revokedTokens) {
      this.revokedTokens.add(token);
    }
    this.revokedJtis.clear();
    for (const jti of snapshot.revokedJtis) {
      this.revokedJtis.add(jti);
    }
  }

  listUsers(): PublicAuthUser[] {
    return Array.from(this.usersByEmail.values()).map((u) => toPublicUser(u));
  }

  hydrateUsers(users: AuthUserRecord[]): void {
    for (const user of users) {
      const email = user.email.trim().toLowerCase();
      if (!email) {
        continue;
      }
      const record: AuthUserRecord = {
        id: user.id,
        email,
        name: user.name,
        roles: [...user.roles],
        status:
          user.status === "PENDING" || user.status === "DISABLED"
            ? user.status
            : "ACTIVE",
        isDemo: user.isDemo ?? DEMO_USER_EMAILS.includes(email),
        passwordHash: user.passwordHash,
        createdAt: user.createdAt,
      };
      this.putUser(record);
    }
    this.ensureBootstrapAdmin();
  }

  updateUserRoles(
    userId: string,
    input: { roles: Role[]; status?: AuthUserStatus }
  ): PublicAuthUser {
    const user = this.usersById.get(userId);
    if (!user) {
      throw new HttpError(404, "NOT_FOUND", `User not found: ${userId}`);
    }
    const nextRoles = Array.from(new Set(input.roles));
    let nextStatus: AuthUserStatus = user.status;
    if (input.status !== undefined) {
      nextStatus = input.status;
    } else if (user.status === "PENDING" && nextRoles.length > 0) {
      nextStatus = "ACTIVE";
    }

    const isProduction = process.env.NODE_ENV === "production";
    let remainingActiveAdmins = 0;
    for (const candidate of this.usersById.values()) {
      if (isProduction && isDemoAccount(candidate)) {
        continue;
      }
      const candidateRoles = candidate.id === user.id ? nextRoles : candidate.roles;
      const candidateStatus = candidate.id === user.id ? nextStatus : candidate.status;
      if (candidateStatus === "ACTIVE" && candidateRoles.includes("ADMIN")) {
        remainingActiveAdmins += 1;
      }
    }
    if (remainingActiveAdmins === 0) {
      throw new HttpError(
        409,
        "LAST_ACTIVE_ADMIN",
        "Cannot remove ADMIN role from or deactivate the last active Admin"
      );
    }

    user.roles = nextRoles;
    user.status = nextStatus;
    return toPublicUser(user);
  }

  updateProfile(userId: string, input: { name: string }): PublicAuthUser {
    const user = this.usersById.get(userId);
    if (!user) {
      throw new HttpError(404, "NOT_FOUND", `User not found: ${userId}`);
    }
    const trimmed = input.name.trim();
    if (trimmed.length < 2 || trimmed.length > 80) {
      throw new HttpError(
        422,
        "VALIDATION_ERROR",
        "Display name must be between 2 and 80 characters"
      );
    }
    user.name = trimmed;
    return toPublicUser(user);
  }

  register(input: {
    email: string;
    password: string;
    name: string;
    role?: Role;
  }): { token: string; user: PublicAuthUser } {
    const email = input.email.trim().toLowerCase();
    const name = input.name.trim();

    if (!email || !email.includes("@")) {
      throw new HttpError(400, "INVALID_EMAIL", "A valid email address is required");
    }
    validateStrongPassword(input.password);
    if (!name) {
      throw new HttpError(400, "INVALID_NAME", "Name is required");
    }
    if (this.usersByEmail.has(email)) {
      throw new HttpError(409, "EMAIL_ALREADY_EXISTS", `Email is already registered: ${email}`);
    }

    // Security invariant: self-registration ALWAYS starts PENDING with zero roles until Admin approves
    const user: AuthUserRecord = {
      id: `user-${randomUUID().slice(0, 8)}`,
      email,
      name,
      roles: [],
      status: "PENDING",
      isDemo: false,
      passwordHash: hashPassword(input.password),
      createdAt: new Date().toISOString(),
    };

    this.putUser(user);
    const token = this.issueToken(user);
    return { token, user: toPublicUser(user) };
  }

  login(input: { email: string; password: string }): { token: string; user: PublicAuthUser } {
    const email = input.email.trim().toLowerCase();
    const user = this.usersByEmail.get(email);
    if (process.env.NODE_ENV === "production" && isDemoAccount(user, email)) {
      throw new HttpError(401, "UNAUTHORIZED", "Demo accounts are disabled in production");
    }
    if (!user || !verifyPassword(input.password, user.passwordHash)) {
      throw new HttpError(401, "UNAUTHORIZED", "Invalid email or password");
    }
    if (user.status === "DISABLED") {
      throw new HttpError(401, "ACCOUNT_DISABLED", "User account is disabled");
    }
    const token = this.issueToken(user);
    return { token, user: toPublicUser(user) };
  }

  verifySessionToken(token: string): PublicAuthUser {
    const trimmed = token.trim();
    if (!trimmed) {
      throw new HttpError(401, "UNAUTHORIZED", "Missing session token");
    }
    if (this.revokedTokens.has(trimmed)) {
      throw new HttpError(401, "UNAUTHORIZED", "Session token has been revoked");
    }

    const parts = trimmed.split(".");
    if (parts.length !== 2) {
      throw new HttpError(401, "UNAUTHORIZED", "Malformed session token");
    }
    const [encoded, sigHex] = parts;
    if (!encoded || !sigHex) {
      throw new HttpError(401, "UNAUTHORIZED", "Malformed session token");
    }

    const expectedHex = createHmac("sha256", getSessionSecret())
      .update(encoded, "utf8")
      .digest("hex");

    try {
      const providedBuf = Buffer.from(sigHex, "hex");
      const expectedBuf = Buffer.from(expectedHex, "hex");
      if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
        throw new HttpError(401, "UNAUTHORIZED", "Invalid session token signature");
      }
    } catch (err) {
      if (err instanceof HttpError) {
        throw err;
      }
      throw new HttpError(401, "UNAUTHORIZED", "Invalid session token signature");
    }

    let payload: SessionPayload;
    try {
      payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SessionPayload;
    } catch {
      throw new HttpError(401, "UNAUTHORIZED", "Invalid session token payload");
    }

    if (this.revokedJtis.has(payload.jti)) {
      throw new HttpError(401, "UNAUTHORIZED", "Session token has been revoked");
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number" || nowSec >= payload.exp) {
      throw new HttpError(401, "UNAUTHORIZED", "Session token has expired");
    }

    const liveUser =
      this.usersById.get(payload.userId) ??
      this.usersByEmail.get(String(payload.email ?? "").trim().toLowerCase());

    if (
      process.env.NODE_ENV === "production" &&
      isDemoAccount(liveUser, payload.email)
    ) {
      throw new HttpError(401, "UNAUTHORIZED", "Demo accounts are disabled in production");
    }

    if (!liveUser) {
      throw new HttpError(401, "UNAUTHORIZED", "Session user not found");
    }

    if (liveUser.status === "DISABLED") {
      throw new HttpError(401, "ACCOUNT_DISABLED", "User account is disabled");
    }

    const tokenVersion = typeof payload.tv === "number" ? payload.tv : 1;
    const currentVersion = liveUser.tokenVersion ?? 1;
    if (tokenVersion !== currentVersion) {
      throw new HttpError(
        401,
        "UNAUTHORIZED",
        "Session has been revoked after password change. Please sign in again."
      );
    }

    return {
      id: liveUser.id,
      email: liveUser.email,
      name: liveUser.name,
      roles: liveUser.status === "ACTIVE" ? [...liveUser.roles] : [],
      status: liveUser.status,
    };
  }

  changePassword(input: {
    userId: string;
    currentPassword: string;
    newPassword: string;
  }): PublicAuthUser {
    const user = this.usersById.get(input.userId);
    if (!user) {
      throw new HttpError(404, "USER_NOT_FOUND", `User not found: ${input.userId}`);
    }
    if (process.env.NODE_ENV === "production" && isDemoAccount(user)) {
      throw new HttpError(401, "UNAUTHORIZED", "Demo accounts are disabled in production");
    }
    if (!verifyPassword(input.currentPassword, user.passwordHash)) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "Current password is incorrect");
    }
    validateStrongPassword(input.newPassword);
    user.passwordHash = hashPassword(input.newPassword);
    user.tokenVersion = (user.tokenVersion ?? 1) + 1;
    return toPublicUser(user);
  }

  adminResetPassword(input: {
    userId: string;
    newPassword: string;
  }): PublicAuthUser {
    const user = this.usersById.get(input.userId);
    if (!user) {
      throw new HttpError(404, "USER_NOT_FOUND", `User not found: ${input.userId}`);
    }
    validateStrongPassword(input.newPassword);
    user.passwordHash = hashPassword(input.newPassword);
    user.tokenVersion = (user.tokenVersion ?? 1) + 1;
    return toPublicUser(user);
  }

  adminCreateUser(input: {
    email: string;
    name: string;
    password: string;
    roles: Role[];
  }): PublicAuthUser {
    const email = input.email.trim().toLowerCase();
    const name = input.name.trim();
    if (!email || !email.includes("@")) {
      throw new HttpError(400, "INVALID_EMAIL", "A valid email address is required");
    }
    if (!name || name.length < 2) {
      throw new HttpError(400, "INVALID_NAME", "Full name must be at least 2 characters");
    }
    if (this.usersByEmail.has(email)) {
      throw new HttpError(409, "EMAIL_ALREADY_EXISTS", `Email is already registered: ${email}`);
    }
    if (!input.roles || input.roles.length === 0) {
      throw new HttpError(400, "INVALID_ROLES", "At least one role is required");
    }
    validateStrongPassword(input.password);

    const uniqueRoles = Array.from(new Set(input.roles));
    const record: AuthUserRecord = {
      id: `usr-${randomUUID().slice(0, 8)}`,
      email,
      name,
      roles: uniqueRoles,
      status: "ACTIVE",
      isDemo: false,
      passwordHash: hashPassword(input.password),
      tokenVersion: 1,
      createdAt: new Date().toISOString(),
    };
    this.putUser(record);
    return toPublicUser(record);
  }

  logout(token?: string | null): void {
    const trimmed = token?.trim();
    if (!trimmed) {
      return;
    }
    this.revokedTokens.add(trimmed);
    const parts = trimmed.split(".");
    if (parts.length === 2) {
      try {
        const payload = JSON.parse(
          Buffer.from(parts[0], "base64url").toString("utf8")
        ) as Partial<SessionPayload>;
        if (typeof payload.jti === "string" && payload.jti) {
          this.revokedJtis.add(payload.jti);
        }
      } catch {
        // ignore malformed token during logout
      }
    }
  }

  buildSessionCookie(token: string, options?: { keepSignedIn?: boolean }): string {
    const keepSignedIn = options?.keepSignedIn ?? true;
    const secureFlag = process.env.NODE_ENV === "production" ? "; Secure" : "";
    const base = `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/${secureFlag}`;
    return keepSignedIn ? `${base}; Max-Age=${SESSION_TTL_SECONDS}` : base;
  }

  buildClearSessionCookie(): string {
    const secureFlag = process.env.NODE_ENV === "production" ? "; Secure" : "";
    return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`;
  }
}
