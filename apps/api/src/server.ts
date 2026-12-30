import { createHash } from "node:crypto";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import {
  hasPermission,
  type ActorContext,
  type Environment,
  type Permission,
  type Role,
} from "@reconcileops/domain";
import {
  ExtractionError,
  detectFileMimeFromBytes,
  extractDocument,
} from "./ai/extractor.js";
import {
  StorageError,
  createObjectStorageFromEnv,
  type ObjectStorageService,
} from "./storage/s3.js";
import {
  isPersistTimeoutError,
  type PostgresPersistenceBridge,
} from "./db/persistence.js";
import {
  createDefaultStore,
  HttpError,
  INGESTION_DATASETS,
  policyPatchSchema,
  type IntegrationAppRecord,
  type ReconcileOpsStore,
  type StoreStateSnapshot,
} from "./db/store.js";
import { buildOpenApiV1Spec } from "./openapi.js";
import {
  AuthService,
  getSessionSecret,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  type AuthStateSnapshot,
} from "./security/auth.js";
import { getMasterKey } from "./security/crypto.js";

const DEMO_USERS: Record<string, { userId: string; userName: string; roles: Role[] }> = {
  "analyst-1": {
    userId: "analyst-1",
    userName: "Rina (AR/AP Analyst)",
    roles: ["ANALYST"],
  },
  "reviewer-1": {
    userId: "reviewer-1",
    userName: "Budi (Finance Reviewer)",
    roles: ["REVIEWER"],
  },
  "admin-1": {
    userId: "admin-1",
    userName: "Siti (Finance Admin)",
    roles: ["ADMIN"],
  },
  "viewer-1": {
    userId: "viewer-1",
    userName: "Dedi (Auditor / Viewer)",
    roles: ["VIEWER"],
  },
  "dev-1": {
    userId: "dev-1",
    userName: "Andi (Integration Developer)",
    roles: ["DEVELOPER"],
  },
};

function extractSessionToken(
  req: FastifyRequest,
  includeBearer = false
): string | null {
  const headerToken = req.headers["x-session-token"];
  if (typeof headerToken === "string" && headerToken.trim()) {
    return headerToken.trim();
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]?.trim()) {
    return cookies[SESSION_COOKIE_NAME].trim();
  }
  if (includeBearer) {
    const authHeader = String(req.headers.authorization ?? "").trim();
    if (authHeader.toLowerCase().startsWith("bearer ")) {
      const token = authHeader.slice(7).trim();
      if (token) {
        return token;
      }
    }
  }
  return null;
}

function resolveActorWithAuth(
  req: FastifyRequest,
  authService: AuthService,
  allowDemoAuth: boolean
): ActorContext {
  const rawEnv = String(req.headers["x-demo-env"] ?? "PRODUCTION")
    .trim()
    .toUpperCase();
  const environment: Environment = rawEnv === "SANDBOX" ? "SANDBOX" : "PRODUCTION";
  const tenantId = environment === "SANDBOX" ? "tenant-sandbox-01" : "tenant-prod-01";

  const sessionToken = extractSessionToken(req, false);
  if (sessionToken) {
    const user = authService.verifySessionToken(sessionToken);
    return {
      tenantId,
      environment,
      userId: user.id,
      userName: user.name,
      roles: user.status === "ACTIVE" ? user.roles : [],
    };
  }

  if (allowDemoAuth) {
    const rawUser = String(req.headers["x-demo-user"] ?? "analyst-1").trim();
    const userProfile = DEMO_USERS[rawUser] ?? DEMO_USERS["analyst-1"];

    return {
      tenantId,
      environment,
      userId: userProfile.userId,
      userName: userProfile.userName,
      roles: userProfile.roles,
    };
  }

  throw new HttpError(401, "UNAUTHORIZED", "Authentication required. Please sign in.");
}

function requirePermission(actor: ActorContext, permission: Permission): void {
  if (!hasPermission(actor, permission)) {
    throw new HttpError(
      403,
      "FORBIDDEN",
      `Actor ${actor.userId} (${actor.roles.join(",")}) in ${actor.environment} lacks permission "${permission}"`
    );
  }
}

function requireAnyPermission(actor: ActorContext, permissions: Permission[]): void {
  if (!permissions.some((p) => hasPermission(actor, p))) {
    throw new HttpError(
      403,
      "FORBIDDEN",
      `Actor ${actor.userId} (${actor.roles.join(",")}) in ${actor.environment} lacks required permissions (${permissions.join(" | ")})`
    );
  }
}

function requireApiScope(
  app: IntegrationAppRecord,
  allowedScopes: readonly string[]
): void {
  const allowed = new Set(allowedScopes.map((s) => s.trim().toLowerCase()));
  const hasScope = app.scopes.some((s) => allowed.has(s.trim().toLowerCase()));
  if (!hasScope) {
    throw new HttpError(
      403,
      "INSUFFICIENT_SCOPE",
      `API key for app "${app.name}" lacks required scope (${allowedScopes.join(" | ")})`
    );
  }
}

const revisedApInvoiceSchema = z.object({
  purchaseInvoiceId: z.string().min(1),
  poLineId: z.string().min(1).optional(),
  billedQty: z.number().int().positive(),
  billedUnitPrice: z.string().regex(/^\d+$/),
  billedAmount: z.string().regex(/^\d+$/).optional(),
  supersedesInvoiceId: z.string().min(1),
  vendorKey: z.string().min(1).optional(),
  itemKey: z.string().min(1).optional(),
  unit: z.string().min(1).optional(),
  currency: z.string().min(1).optional(),
  taxBasis: z.enum(["EXCLUSIVE", "INCLUSIVE", "EXEMPT"]).optional(),
});

const csvBankCreditsSchema = z.object({
  csvText: z.string().min(1),
  preset: z.enum(["GENERIC_BANK", "BCA_MUTASI", "MANDIRI_MUTASI"]),
  sourceNamespace: z.string().min(1),
  batchMode: z.enum(["STRICT", "QUARANTINE_INVALID"]).optional(),
});

const csvDatasetSchema = z.object({
  dataset: z.enum(INGESTION_DATASETS),
  csvText: z.string().min(1),
  sourceNamespace: z.string().min(1),
  batchMode: z.enum(["STRICT", "QUARANTINE_INVALID"]).optional(),
});

const aiExtractSchema = z
  .object({
    documentKind: z.enum(["VENDOR_INVOICE", "GOODS_RECEIPT", "CONTRACT"]),
    fileName: z.string().min(1),
    rawText: z.string().optional().default(""),
    fileBase64: z.string().min(1).optional(),
    mimeType: z.string().min(1).optional(),
  })
  .refine((data) => Boolean(data.rawText.trim() || data.fileBase64), {
    message: "Either rawText or fileBase64 must be provided",
  });

const submitProposalSchema = z
  .object({
    type: z.enum([
      "AR_ALLOCATION",
      "AR_ADJUSTMENT",
      "AR_REVERSAL",
      "AP_ELIGIBILITY",
      "PG_SETTLEMENT_LINK",
      "CONTRACT_VERSION_APPROVAL",
      "POLICY_CHANGE",
      "CASE_RESOLUTION",
    ]),
    targetEntityId: z.string().min(1).optional(),
    expectedVersion: z.number().int().positive().optional(),
    payload: z.record(z.string(), z.unknown()),
    rationale: z.string().min(1).optional(),
    reason: z.string().min(1).optional(),
  })
  .refine((d) => Boolean(d.rationale || d.reason), {
    message: "rationale or reason is required",
  });

const createCrContractSchema = z.object({
  contractRef: z.string().min(1),
  counterpartyKey: z.string().min(1),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  terms: z
    .array(
      z.object({
        id: z.string().min(1).optional(),
        itemKey: z.string().min(1),
        kind: z.enum(["FIXED_FEE", "UNIT_PRICE", "TIERED_UNSUPPORTED"]),
        priceIdr: z.string().regex(/^\d+$/),
        discountIdr: z.string().regex(/^\d+$/).optional(),
        currency: z.string().min(1).optional(),
        taxBasis: z.enum(["EXCLUSIVE", "INCLUSIVE", "EXEMPT"]).optional(),
        page: z.number().int().positive().optional(),
        quote: z.string().optional(),
      })
    )
    .min(1),
});

const createIntegrationAppSchema = z.object({
  name: z.string().min(1),
  sourceNamespaces: z.array(z.string().min(1)).min(1),
  scopes: z.array(z.string().min(1)).min(1),
});

const createWebhookSchema = z.object({
  url: z.string().min(1),
  eventTypes: z.array(z.string().min(1)).min(1),
});

const apiIngestionBatchSchema = z.object({
  schema_version: z.string().min(1),
  source_namespace: z.string().min(1),
  dataset: z.enum(INGESTION_DATASETS),
  records: z.array(z.record(z.string(), z.unknown())).min(1),
});

const decisionProposalSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED", "APPROVE", "REJECT"]),
  expectedVersion: z.number().int().positive().optional(),
  comment: z.string().optional(),
  reason: z.string().optional(),
});

const caseEventSchema = z.object({
  note: z.string().min(1),
  status: z
    .enum(["OPEN", "IN_REVIEW", "RESOLUTION_SUBMITTED", "RESOLVED", "REOPENED"])
    .optional(),
});

const authRegisterSchema = z.object({
  email: z.string().email(),
  password: z.string(),
  name: z.string().min(1),
  role: z.enum(["ADMIN", "ANALYST", "REVIEWER", "VIEWER", "DEVELOPER"]).optional(),
});

const authLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  keepSignedIn: z.boolean().optional(),
});

const adminUpdateUserRolesSchema = z.object({
  roles: z.array(z.enum(["ADMIN", "ANALYST", "REVIEWER", "VIEWER", "DEVELOPER"])),
  status: z.enum(["ACTIVE", "PENDING", "DISABLED"]).optional(),
});

const analyticsAssignSchema = z.object({
  itemIds: z.array(z.string().min(1)).min(1),
  owner: z.string().min(1),
});

const automationFlowStepSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["TRIGGER", "VALIDATE", "TRANSFORM", "ACTION", "CONDITION"]),
  title: z.string().min(1),
  subtitle: z.string(),
  config: z.record(z.string(), z.unknown()).optional(),
  branches: z
    .array(
      z.object({
        label: z.string().min(1),
        target: z.string().min(1),
      })
    )
    .optional(),
});

const createDeveloperFlowSchema = z.object({
  name: z.string().min(1),
  trigger: z.string().min(1),
  templateId: z.string().min(1).optional(),
});

const patchDeveloperFlowSchema = z.object({
  name: z.string().min(1).optional(),
  trigger: z.string().min(1).optional(),
  status: z
    .enum(["DRAFT", "PENDING_APPROVAL", "ACTIVE", "NEEDS_ATTENTION", "PAUSED"])
    .optional(),
  steps: z.array(automationFlowStepSchema).min(1).optional(),
});

const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const API_KEY_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MUTATING_HTTP_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
const MAX_REQUEST_BODY_BYTES = 5 * 1024 * 1024; // 5 MB
const AI_EXTRACT_BODY_LIMIT_BYTES = 7 * 1024 * 1024; // 7 MB

interface MutexWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
  settled: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

class MutationMutex {
  private locked = false;
  private readonly waiters: MutexWaiter[] = [];

  async acquire(timeoutMs?: number): Promise<() => void> {
    if (!this.locked) {
      this.locked = true;
      return this.createReleaseHandle();
    }
    await new Promise<void>((resolve, reject) => {
      const waiter: MutexWaiter = {
        resolve,
        reject,
        settled: false,
      };
      if (timeoutMs !== undefined && timeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          if (waiter.settled) return;
          waiter.settled = true;
          const idx = this.waiters.indexOf(waiter);
          if (idx !== -1) {
            this.waiters.splice(idx, 1);
          }
          reject(
            new HttpError(
              503,
              "LOCK_TIMEOUT",
              "Service busy: timed out waiting for mutation lock"
            )
          );
        }, timeoutMs);
        waiter.timer.unref?.();
      }
      this.waiters.push(waiter);
    });
    return this.createReleaseHandle();
  }

  private createReleaseHandle(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      while (this.waiters.length > 0) {
        const next = this.waiters.shift()!;
        if (next.settled) continue;
        next.settled = true;
        if (next.timer) clearTimeout(next.timer);
        next.resolve();
        return;
      }
      this.locked = false;
    };
  }
}

export function parseTrustProxyConfig(raw?: string): number | string[] | false {
  if (raw === undefined) {
    return false;
  }
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "false" || trimmed === "0") {
    return false;
  }
  if (trimmed.toLowerCase() === "true") {
    throw new Error(
      "TRUST_PROXY=true is not allowed; use an integer hop count (e.g. 1) or comma-separated CIDR/IP allowlist"
    );
  }
  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    if (Number.isSafeInteger(hops) && hops > 0) {
      return hops;
    }
    throw new Error(`Invalid TRUST_PROXY hop count: "${raw}"`);
  }
  const entries = trimmed
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (entries.length === 0) {
    return false;
  }
  return entries;
}

function parseCorsAllowedOrigins(override?: string[]): Set<string> {
  if (override) {
    return new Set(override.map((o) => o.trim()).filter(Boolean));
  }
  const raw = process.env.CORS_ALLOWED_ORIGINS;
  if (raw !== undefined) {
    return new Set(
      raw
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean)
    );
  }
  if (process.env.NODE_ENV === "production") {
    return new Set();
  }
  return new Set(["http://localhost:3000", "http://127.0.0.1:3000"]);
}

export interface BuildServerOptions {
  store?: ReconcileOpsStore;
  authService?: AuthService;
  persistence?: PostgresPersistenceBridge;
  logger?: boolean;
  allowDemoAuth?: boolean;
  allowLoopbackForTest?: boolean;
  webhookRetryBaseDelayMs?: number;
  authRateLimitMax?: number;
  authRateLimitIpMax?: number;
  apiKeyRateLimitMax?: number;
  lockWaitTimeoutMs?: number;
  persistTimeoutMs?: number;
  trustProxy?: number | string[] | boolean | string;
  corsAllowedOrigins?: string[];
  objectStorage?: ObjectStorageService;
}

export async function buildServer(
  options: BuildServerOptions = {}
): Promise<FastifyInstance> {
  // Fail fast in production if required cryptographic secrets are not configured
  getSessionSecret();
  getMasterKey();

  const allowDemoAuth =
    process.env.NODE_ENV === "production"
      ? false
      : (options.allowDemoAuth ?? process.env.ALLOW_DEMO_AUTH === "true");

  const store =
    options.store ??
    createDefaultStore({
      allowLoopbackForTest: options.allowLoopbackForTest,
      jobQueueOptions:
        options.webhookRetryBaseDelayMs !== undefined
          ? { baseDelayMs: options.webhookRetryBaseDelayMs, maxJitterMs: 10 }
          : undefined,
    });
  const authService = options.authService ?? new AuthService();
  const persistence = options.persistence;
  const objectStorage = options.objectStorage ?? createObjectStorageFromEnv();
  const trustProxy =
    options.trustProxy !== undefined
      ? options.trustProxy === true
        ? parseTrustProxyConfig("true")
        : typeof options.trustProxy === "string"
          ? parseTrustProxyConfig(options.trustProxy)
          : options.trustProxy
      : parseTrustProxyConfig(process.env.TRUST_PROXY);
  const fastifyTrustProxy =
    typeof trustProxy === "number"
      ? (_addr: string, hop: number) => hop < trustProxy
      : trustProxy;
  const app = Fastify({
    logger: options.logger ?? false,
    trustProxy: fastifyTrustProxy,
    bodyLimit: MAX_REQUEST_BODY_BYTES,
  });
  const resolveActor = (req: FastifyRequest) =>
    resolveActorWithAuth(req, authService, allowDemoAuth);
  const resolveAuthWorkspace = (req: FastifyRequest) => {
    const rawEnv = String(req.headers["x-demo-env"] ?? "PRODUCTION")
      .trim()
      .toUpperCase();
    const environment: Environment = rawEnv === "SANDBOX" ? "SANDBOX" : "PRODUCTION";
    return store.getWorkspace(environment);
  };

  const envAuthRateLimit = Number(process.env.AUTH_RATE_LIMIT_MAX);
  const authRateLimitMax =
    options.authRateLimitMax ??
    (Number.isFinite(envAuthRateLimit) && envAuthRateLimit > 0 ? envAuthRateLimit : 10);
  const envAuthRateLimitIpMax = Number(process.env.AUTH_RATE_LIMIT_IP_MAX);
  const authRateLimitIpMax =
    options.authRateLimitIpMax ??
    (Number.isFinite(envAuthRateLimitIpMax) && envAuthRateLimitIpMax > 0
      ? envAuthRateLimitIpMax
      : Math.max(authRateLimitMax * 5, 50));
  interface AuthRateLimitBucket {
    count: number;
    resetAt: number;
    auditEventId?: string;
    rateLimitedAudited?: boolean;
  }

  const authRateLimitBuckets = new Map<string, AuthRateLimitBucket>();
  const auditPersistRequests = new WeakSet<FastifyRequest>();
  const markAuditPersistNeeded = (req: FastifyRequest): void => {
    auditPersistRequests.add(req);
  };

  const pruneExpiredRateLimitBuckets = (now: number): void => {
    for (const [key, bucket] of authRateLimitBuckets.entries()) {
      if (now >= bucket.resetAt) {
        authRateLimitBuckets.delete(key);
      }
    }
  };

  const assertWithinRateLimits = (
    req: FastifyRequest,
    reply: FastifyReply,
    checks: Array<{ key: string; limit: number }>,
    now: number,
    emailForAudit?: string
  ): void => {
    for (const { key, limit } of checks) {
      const bucket = authRateLimitBuckets.get(key);
      if (bucket && now < bucket.resetAt && bucket.count >= limit) {
        const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
        reply.header("Retry-After", String(retryAfterSeconds));
        if (!bucket.rateLimitedAudited) {
          bucket.rateLimitedAudited = true;
          const ws = resolveAuthWorkspace(req);
          const normalizedEmail = emailForAudit?.trim().toLowerCase() || "";
          const ip = req.ip || "unknown";
          store.recordAudit(
            ws,
            {
              tenantId: ws.tenantId,
              environment: ws.environment,
              userId: "anonymous",
              userName: normalizedEmail || ip,
              roles: [],
            },
            "AUTH_RATE_LIMITED",
            "AUTH",
            normalizedEmail || ip,
            {
              route: req.url,
              email: normalizedEmail || undefined,
              ip,
            }
          );
          markAuditPersistNeeded(req);
        }
        throw new HttpError(
          429,
          "TOO_MANY_REQUESTS",
          "Too many authentication attempts. Please try again later.",
          { retryAfterSeconds }
        );
      }
    }
  };

  const incrementRateLimitBuckets = (keys: string[], now: number): AuthRateLimitBucket[] => {
    const updated: AuthRateLimitBucket[] = [];
    for (const key of keys) {
      const existing = authRateLimitBuckets.get(key);
      if (!existing || now >= existing.resetAt) {
        const fresh: AuthRateLimitBucket = {
          count: 1,
          resetAt: now + AUTH_RATE_LIMIT_WINDOW_MS,
          rateLimitedAudited: false,
        };
        authRateLimitBuckets.set(key, fresh);
        updated.push(fresh);
      } else {
        existing.count += 1;
        updated.push(existing);
      }
    }
    return updated;
  };

  const getLoginRateLimitKeys = (req: FastifyRequest, email: string) => {
    const ip = req.ip || "unknown";
    return {
      emailKey: `${ip}::${email.trim().toLowerCase()}`,
      ipKey: `login:ip::${ip}`,
    };
  };

  const checkLoginRateLimit = (
    req: FastifyRequest,
    reply: FastifyReply,
    email: string
  ): void => {
    const now = Date.now();
    pruneExpiredRateLimitBuckets(now);
    const { emailKey, ipKey } = getLoginRateLimitKeys(req, email);
    assertWithinRateLimits(
      req,
      reply,
      [
        { key: emailKey, limit: authRateLimitMax },
        { key: ipKey, limit: authRateLimitIpMax },
      ],
      now,
      email
    );
  };

  const recordFailedLoginAttempt = (
    req: FastifyRequest,
    email: string
  ): AuthRateLimitBucket => {
    const now = Date.now();
    pruneExpiredRateLimitBuckets(now);
    const { emailKey, ipKey } = getLoginRateLimitKeys(req, email);
    const [emailBucket] = incrementRateLimitBuckets([emailKey, ipKey], now);
    return emailBucket;
  };

  const resetLoginEmailRateLimit = (req: FastifyRequest, email: string): void => {
    const { emailKey } = getLoginRateLimitKeys(req, email);
    authRateLimitBuckets.delete(emailKey);
  };

  const enforceRegisterRateLimit = (
    req: FastifyRequest,
    reply: FastifyReply,
    email?: string
  ): void => {
    const now = Date.now();
    pruneExpiredRateLimitBuckets(now);
    const ip = req.ip || "unknown";
    const ipKey = `register:ip::${ip}`;
    assertWithinRateLimits(
      req,
      reply,
      [{ key: ipKey, limit: authRateLimitMax }],
      now,
      email
    );
    incrementRateLimitBuckets([ipKey], now);
  };

  const envApiKeyRateLimit = Number(process.env.API_RATE_LIMIT_MAX);
  const apiKeyRateLimitMax =
    options.apiKeyRateLimitMax ??
    (Number.isFinite(envApiKeyRateLimit) && envApiKeyRateLimit > 0
      ? envApiKeyRateLimit
      : 60);
  const apiKeyRateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

  const enforceApiKeyRateLimit = (reply: FastifyReply, appId: string): void => {
    const now = Date.now();
    for (const [key, bucket] of apiKeyRateLimitBuckets.entries()) {
      if (now >= bucket.resetAt) {
        apiKeyRateLimitBuckets.delete(key);
      }
    }
    const existing = apiKeyRateLimitBuckets.get(appId);
    if (existing && now < existing.resetAt && existing.count >= apiKeyRateLimitMax) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      reply.header("Retry-After", String(retryAfterSeconds));
      throw new HttpError(
        429,
        "TOO_MANY_REQUESTS",
        "API key rate limit exceeded. Please try again later.",
        { retryAfterSeconds }
      );
    }
    if (!existing || now >= existing.resetAt) {
      apiKeyRateLimitBuckets.set(appId, {
        count: 1,
        resetAt: now + API_KEY_RATE_LIMIT_WINDOW_MS,
      });
    } else {
      existing.count += 1;
    }
  };

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "https://unpkg.com"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://unpkg.com"],
        imgSrc: ["'self'", "data:"],
      },
    },
  });

  const allowedOrigins = parseCorsAllowedOrigins(options.corsAllowedOrigins);
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) {
        cb(null, true);
        return;
      }
      if (allowedOrigins.has(origin)) {
        cb(null, true);
        return;
      }
      cb(null, false);
    },
    credentials: true,
  });

  app.addHook("onClose", async () => {
    store.stopWorker();
  });

  // Serialize mutating requests via FIFO mutex wrapped in deterministic try/finally,
  // persist atomically in one PG transaction BEFORE sending < 400 response,
  // defer webhook dispatch until commit succeeds, roll back in-memory state on DB failure,
  // and abort cleanly without running the handler if the client disconnected while queued.
  const mutationMutex = new MutationMutex();
  const envLockTimeoutMs = Number(process.env.MUTATION_LOCK_TIMEOUT_MS);
  const lockWaitTimeoutMs =
    options.lockWaitTimeoutMs !== undefined && options.lockWaitTimeoutMs > 0
      ? options.lockWaitTimeoutMs
      : Number.isFinite(envLockTimeoutMs) && envLockTimeoutMs > 0
        ? Math.floor(envLockTimeoutMs)
        : 10_000;

  const clientDisconnectState = new WeakMap<FastifyRequest, { disconnected: boolean }>();

  app.addHook("onRequest", (req, reply, done) => {
    const state = { disconnected: false };
    clientDisconnectState.set(req, state);
    req.raw.on("aborted", () => {
      state.disconnected = true;
    });
    reply.raw.on("close", () => {
      if (!reply.raw.writableEnded) {
        state.disconnected = true;
      }
    });
    done();
  });

  const isClientDisconnected = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const state = clientDisconnectState.get(req);
    if (state?.disconnected) return true;
    if (req.raw.aborted) return true;
    if (reply.raw.destroyed && !reply.raw.writableEnded) return true;
    if (req.socket?.destroyed && !reply.raw.writableEnded) return true;
    return false;
  };

  let needsRehydrate = false;

  const rehydrateFromDb = async (): Promise<void> => {
    if (!persistence) {
      needsRehydrate = false;
      return;
    }
    if (typeof persistence.rehydrateAll === "function") {
      await persistence.rehydrateAll(store, authService, options.persistTimeoutMs);
    } else {
      if (typeof persistence.hydrateStore === "function") {
        await persistence.hydrateStore(store, { seedMissing: false });
      }
      if (typeof persistence.hydrateAuthUsers === "function") {
        await persistence.hydrateAuthUsers(authService, { seedMissing: false });
      }
    }
    needsRehydrate = false;
  };

  const persistAll = async (): Promise<void> => {
    if (!persistence) return;
    if (typeof persistence.persistAllAtomically === "function") {
      await persistence.persistAllAtomically(
        store.getWorkspace("PRODUCTION"),
        store.getWorkspace("SANDBOX"),
        authService,
        options.persistTimeoutMs
      );
    } else {
      await persistence.persistWorkspace(store.getWorkspace("PRODUCTION"));
      await persistence.persistWorkspace(store.getWorkspace("SANDBOX"));
      await persistence.persistAuthUsers(authService);
    }
  };

  const runWithMutationLock = async <T>(
    req: FastifyRequest,
    reply: FastifyReply,
    fn: () => Promise<T> | T
  ): Promise<unknown> => {
    if (isClientDisconnected(req, reply)) {
      return reply.code(499).send({
        error: "CLIENT_CLOSED_REQUEST",
        message: "Client disconnected before request could be processed",
      });
    }

    const release = await mutationMutex.acquire(lockWaitTimeoutMs);
    let capturedSend = false;
    let capturedPayload: unknown;
    let returnedValue: unknown;
    let persistFailedResponse: Record<string, unknown> | null = null;
    let caughtError: unknown = null;
    let hasError = false;
    let clientAborted = false;

    try {
      if (isClientDisconnected(req, reply)) {
        clientAborted = true;
        return;
      }

      if (persistence && needsRehydrate) {
        try {
          await rehydrateFromDb();
        } catch (err) {
          req.log.error(
            { err, requestId: req.id },
            "Failed to rehydrate authoritative state from database before mutation"
          );
          reply.code(503);
          persistFailedResponse = {
            error: "SERVICE_UNAVAILABLE",
            message: "Database state rehydration failed; refusing mutation",
            requestId: req.id,
          };
          return;
        }
      }

      let snapshot:
        | { storeSnapshot: StoreStateSnapshot; authSnapshot: AuthStateSnapshot }
        | undefined;
      if (persistence) {
        store.setDeferWebhookDispatch(true);
        snapshot = {
          storeSnapshot: store.cloneState(),
          authSnapshot: authService.cloneState(),
        };
      }

      reply.send = ((payload?: unknown) => {
        capturedSend = true;
        capturedPayload = payload;
        // Return undefined (NOT reply) because Fastify Reply is a thenable
        // whose .then() waits for the response to actually finish sending.
        return undefined as unknown as FastifyReply;
      }) as typeof reply.send;

      try {
        returnedValue = await fn();
      } catch (err) {
        hasError = true;
        caughtError = err;
      } finally {
        delete (reply as unknown as { send?: unknown }).send;
      }

      if (persistence) {
        if (!hasError && reply.statusCode < 400) {
          try {
            await persistAll();
            store.setDeferWebhookDispatch(false);
            store.flushPendingWebhooks();
          } catch (err) {
            store.discardPendingWebhooks();
            store.setDeferWebhookDispatch(false);
            if (snapshot) {
              store.restoreState(snapshot.storeSnapshot);
              authService.restoreState(snapshot.authSnapshot);
            }
            const isTimeout = isPersistTimeoutError(err);
            if (isTimeout) {
              needsRehydrate = true;
              req.log.error(
                { err, requestId: req.id },
                "Database persist timed out (in-doubt commit); attempting immediate rehydration"
              );
              try {
                await rehydrateFromDb();
              } catch (rehydrateErr) {
                req.log.error(
                  { err: rehydrateErr, requestId: req.id },
                  "Immediate rehydration after persist timeout failed; will retry before next mutation"
                );
              }
            } else {
              req.log.error(
                { err, requestId: req.id },
                "Failed to persist changes to database; rolled back in-memory state"
              );
            }
            reply.removeHeader("Set-Cookie");
            reply.code(503);
            persistFailedResponse = {
              error: isTimeout ? "PERSIST_TIMEOUT" : "SERVICE_UNAVAILABLE",
              message: isTimeout
                ? "Database persistence timed out; state recovery initiated"
                : "Failed to persist changes to database",
              requestId: req.id,
            };
          }
        } else if (auditPersistRequests.has(req)) {
          auditPersistRequests.delete(req);
          store.discardPendingWebhooks();
          store.setDeferWebhookDispatch(false);
          try {
            await persistAll();
          } catch (err) {
            if (isPersistTimeoutError(err)) {
              needsRehydrate = true;
              try {
                await rehydrateFromDb();
              } catch (rehydrateErr) {
                req.log.error(
                  { err: rehydrateErr, requestId: req.id },
                  "Immediate rehydration after auth audit persist timeout failed"
                );
              }
            }
            req.log.error(
              { err, requestId: req.id },
              "Failed to persist auth audit event to database"
            );
          }
        } else {
          store.discardPendingWebhooks();
          store.setDeferWebhookDispatch(false);
        }
      } else {
        auditPersistRequests.delete(req);
      }
    } finally {
      if (persistence) {
        store.setDeferWebhookDispatch(false);
      }
      release();
    }

    if (clientAborted) {
      return reply.code(499).send({
        error: "CLIENT_CLOSED_REQUEST",
        message: "Client disconnected before request could be processed",
      });
    }
    if (persistFailedResponse) {
      return reply.send(persistFailedResponse);
    }
    if (hasError) {
      throw caughtError;
    }
    if (capturedSend) {
      return reply.send(capturedPayload);
    }
    return returnedValue;
  };

  app.addHook("onRoute", (routeOptions) => {
    const methods = Array.isArray(routeOptions.method)
      ? routeOptions.method
      : [routeOptions.method];
    const isMutating = methods.some((m) =>
      MUTATING_HTTP_METHODS.has(String(m).toUpperCase())
    );
    const routeConfig = routeOptions.config as { manualMutationLock?: boolean } | undefined;
    if (!isMutating || routeConfig?.manualMutationLock) {
      return;
    }
    const originalHandler = routeOptions.handler;
    routeOptions.handler = function wrappedMutatingHandler(req, reply) {
      return runWithMutationLock(req, reply, () => originalHandler.call(this, req, reply));
    };
  });

  // OpenAPI v1 machine-readable spec & interactive docs
  app.get("/openapi/v1", async () => buildOpenApiV1Spec());
  app.get("/openapi/v1/docs", async (_req, reply) => {
    reply.type("text/html").send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>ReconcileOps OpenAPI v1</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.ui = SwaggerUIBundle({ url: '/openapi/v1', dom_id: '#swagger-ui' });
  </script>
</body>
</html>`);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({
        error: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      });
    }
    if (err instanceof z.ZodError) {
      return reply.status(400).send({
        error: "VALIDATION_ERROR",
        message: "Request validation failed",
        issues: err.issues,
      });
    }
    const statusCode =
      typeof (err as { statusCode?: number }).statusCode === "number"
        ? (err as { statusCode: number }).statusCode
        : 500;
    if (statusCode >= 500) {
      req.log.error({ err, requestId: req.id }, "Unhandled internal server error");
      return reply.status(statusCode).send({
        error: "INTERNAL_SERVER_ERROR",
        message: "An unexpected internal error occurred",
        requestId: req.id,
      });
    }
    return reply.status(statusCode).send({
      error: (err as { code?: string }).code ?? "BAD_REQUEST",
      message: err instanceof Error ? err.message : "Bad request",
      requestId: req.id,
    });
  });

  // 1. Health checks
  app.get("/health", async () => ({
    status: "ok",
    service: "reconcileops-api",
    version: "0.4.0",
    aiMode: process.env.AI_MODE || "auto",
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    databaseConfigured: Boolean(process.env.DATABASE_URL?.trim()),
    timestamp: new Date().toISOString(),
  }));

  app.get("/health/ready", async (_req, reply) => {
    const storageStatus = objectStorage.isEnabled()
      ? (await objectStorage.checkHealth())
        ? "ok"
        : "unavailable"
      : "not_configured";

    if (!persistence) {
      return reply.code(200).send({
        status: "ready",
        database: "not_configured",
        storage: storageStatus,
        timestamp: new Date().toISOString(),
      });
    }

    let healthy = false;
    let errorMessage: string | undefined;
    try {
      if (typeof persistence.checkHealth === "function") {
        healthy = await persistence.checkHealth();
      } else {
        healthy = true;
      }
      if (!healthy) {
        errorMessage = "Database health check failed";
      }
    } catch (err) {
      healthy = false;
      errorMessage = err instanceof Error ? err.message : "Database health check failed";
    }

    if (!healthy) {
      return reply.code(503).send({
        status: "not_ready",
        database: "unavailable",
        storage: storageStatus,
        error: errorMessage ?? "Database unavailable",
        timestamp: new Date().toISOString(),
      });
    }

    if (needsRehydrate) {
      let release: (() => void) | undefined;
      try {
        release = await mutationMutex.acquire(lockWaitTimeoutMs);
        if (needsRehydrate) {
          await rehydrateFromDb();
        }
      } catch (err) {
        return reply.code(503).send({
          status: "not_ready",
          database: "unavailable",
          storage: storageStatus,
          error:
            err instanceof Error
              ? `Database rehydration failed: ${err.message}`
              : "Database rehydration failed",
          timestamp: new Date().toISOString(),
        });
      } finally {
        release?.();
      }
    }

    return reply.code(200).send({
      status: "ready",
      database: "ok",
      storage: storageStatus,
      timestamp: new Date().toISOString(),
    });
  });

  // 1b. Email + Password Auth
  app.post("/internal/v1/auth/register", async (req, reply) => {
    const body = authRegisterSchema.parse(req.body);
    enforceRegisterRateLimit(req, reply, body.email);
    // Self-registration always starts PENDING with zero roles until Admin approves
    const { token, user } = authService.register({
      email: body.email,
      password: body.password,
      name: body.name,
    });
    const ws = resolveAuthWorkspace(req);
    store.recordAudit(
      ws,
      {
        tenantId: ws.tenantId,
        environment: ws.environment,
        userId: user.id,
        userName: user.name,
        roles: user.roles,
      },
      "AUTH_REGISTER",
      "AUTH",
      user.id,
      {
        email: user.email,
        userId: user.id,
        status: "PENDING",
        ip: req.ip || "unknown",
      }
    );
    return reply
      .status(201)
      .header("Set-Cookie", authService.buildSessionCookie(token))
      .send({ token, user });
  });

  app.post("/internal/v1/auth/login", async (req, reply) => {
    const body = authLoginSchema.parse(req.body);
    checkLoginRateLimit(req, reply, body.email);
    const ws = resolveAuthWorkspace(req);
    const normalizedEmail = body.email.trim().toLowerCase();
    const ip = req.ip || "unknown";
    let result: { token: string; user: ReturnType<AuthService["login"]>["user"] };
    try {
      result = authService.login({
        email: body.email,
        password: body.password,
      });
    } catch (err) {
      const emailBucket = recordFailedLoginAttempt(req, body.email);
      const reason = err instanceof HttpError ? err.code : "UNAUTHORIZED";
      const attemptAt = new Date().toISOString();
      const existingAudit = emailBucket.auditEventId
        ? ws.auditEvents.find((e) => e.id === emailBucket.auditEventId)
        : undefined;
      if (existingAudit) {
        existingAudit.details.failedAttempts = emailBucket.count;
        existingAudit.details.lastAttemptAt = attemptAt;
        existingAudit.details.reason = reason;
      } else {
        const createdAudit = store.recordAudit(
          ws,
          {
            tenantId: ws.tenantId,
            environment: ws.environment,
            userId: "anonymous",
            userName: normalizedEmail,
            roles: [],
          },
          "AUTH_LOGIN_FAILED",
          "AUTH",
          normalizedEmail,
          {
            email: normalizedEmail,
            ip,
            reason,
            failedAttempts: emailBucket.count,
            lastAttemptAt: attemptAt,
          }
        );
        emailBucket.auditEventId = createdAudit.id;
        markAuditPersistNeeded(req);
      }
      throw err;
    }
    resetLoginEmailRateLimit(req, body.email);
    const keepSignedIn = body.keepSignedIn ?? true;
    store.recordAudit(
      ws,
      {
        tenantId: ws.tenantId,
        environment: ws.environment,
        userId: result.user.id,
        userName: result.user.name,
        roles: result.user.roles,
      },
      "AUTH_LOGIN_SUCCESS",
      "AUTH",
      result.user.id,
      {
        email: result.user.email,
        ip,
        keepSignedIn,
      }
    );
    return reply
      .status(200)
      .header(
        "Set-Cookie",
        authService.buildSessionCookie(result.token, {
          keepSignedIn,
        })
      )
      .send(result);
  });

  app.post("/internal/v1/auth/logout", async (req, reply) => {
    const token = extractSessionToken(req, true);
    authService.logout(token);
    return reply
      .status(200)
      .header("Set-Cookie", authService.buildClearSessionCookie())
      .send({ ok: true });
  });

  app.get("/internal/v1/auth/me", async (req) => {
    const token = extractSessionToken(req, true);
    if (!token) {
      return { authenticated: false, user: null };
    }
    const user = authService.verifySessionToken(token);
    const profile = store.getWorkspaceProfile();
    return { authenticated: true, user, workspaceName: profile.workspaceName };
  });

  const updateOwnProfileSchema = z.object({
    name: z.string().trim().min(2).max(80),
  });

  app.patch("/internal/v1/auth/profile", async (req) => {
    const actor = resolveActor(req);
    const body = updateOwnProfileSchema.parse(req.body);
    const previousName = actor.userName;
    const updatedUser = authService.updateProfile(actor.userId, {
      name: body.name,
    });
    const ws = store.getWorkspace(actor.environment);
    store.recordAudit(ws, actor, "AUTH_PROFILE_UPDATED", "AUTH_USER", updatedUser.id, {
      previousName,
      newName: updatedUser.name,
    });
    return { ok: true, user: updatedUser };
  });

  const changePasswordSchema = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(1),
  });

  app.post("/internal/v1/auth/change-password", async (req, reply) => {
    const actor = resolveActor(req);
    const body = changePasswordSchema.parse(req.body);
    const updatedUser = authService.changePassword({
      userId: actor.userId,
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
    });
    const token = extractSessionToken(req, true);
    authService.logout(token);

    const ws = store.getWorkspace(actor.environment);
    store.recordAudit(ws, actor, "AUTH_PASSWORD_CHANGED", "AUTH_USER", updatedUser.id, {
      email: updatedUser.email,
      sessionsRevoked: true,
    });

    return reply
      .status(200)
      .header("Set-Cookie", authService.buildClearSessionCookie())
      .send({ ok: true, user: updatedUser, sessionsRevoked: true });
  });

  const adminResetPasswordSchema = z.object({
    newPassword: z.string().min(1),
  });

  app.post("/internal/v1/users/:id/reset-password", async (req) => {
    const actor = resolveActor(req);
    if (!actor.roles.includes("ADMIN")) {
      throw new HttpError(403, "FORBIDDEN", "Only ADMIN can reset another user's password");
    }
    const { id } = req.params as { id: string };
    const body = adminResetPasswordSchema.parse(req.body);
    const updatedUser = authService.adminResetPassword({
      userId: id,
      newPassword: body.newPassword,
    });

    const ws = store.getWorkspace(actor.environment);
    store.recordAudit(ws, actor, "AUTH_PASSWORD_RESET_BY_ADMIN", "AUTH_USER", updatedUser.id, {
      targetUserId: updatedUser.id,
      targetEmail: updatedUser.email,
      sessionsRevoked: true,
    });

    return { ok: true, user: updatedUser, sessionsRevoked: true };
  });

  // 1c. Admin User Management & Workspace Profile
  app.get("/internal/v1/admin/users", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "workspace:manage");
    return { users: authService.listUsers() };
  });

  const adminCreateUserSchema = z.object({
    email: z.string().email(),
    name: z.string().min(2).max(100),
    password: z.string().min(1),
    roles: z.array(z.enum(["ADMIN", "ANALYST", "REVIEWER", "VIEWER", "DEVELOPER"])).min(1),
  });

  app.post("/internal/v1/admin/users", async (req, reply) => {
    const actor = resolveActor(req);
    requirePermission(actor, "workspace:manage");
    const body = adminCreateUserSchema.parse(req.body);
    const created = authService.adminCreateUser({
      email: body.email,
      name: body.name,
      password: body.password,
      roles: body.roles,
    });
    const ws = store.getWorkspace(actor.environment);
    store.recordAudit(ws, actor, "AUTH_USER_CREATED_BY_ADMIN", "USER", created.id, {
      email: created.email,
      name: created.name,
      roles: created.roles,
      status: created.status,
    });
    return reply.status(201).send({ user: created });
  });

  app.patch("/internal/v1/admin/users/:id/roles", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "workspace:manage");
    const { id } = req.params as { id: string };
    const body = adminUpdateUserRolesSchema.parse(req.body);
    const updated = authService.updateUserRoles(id, body);
    const ws = store.getWorkspace(actor.environment);
    store.recordAudit(ws, actor, "USER_ROLES_UPDATED", "USER", updated.id, {
      email: updated.email,
      roles: updated.roles,
      status: updated.status,
    });
    return { user: updated };
  });

  app.get("/internal/v1/workspace/profile", async (req) => {
    resolveActor(req);
    return store.getWorkspaceProfile();
  });

  const workspaceProfilePatchSchema = z.object({
    workspaceName: z.string().min(2).max(80),
  });

  app.patch("/internal/v1/workspace/profile", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "workspace:manage");
    const body = workspaceProfilePatchSchema.parse(req.body);
    return store.updateWorkspaceProfile(actor, body);
  });

  // 1d. Sandbox Training / Sample Data Controls (strictly SANDBOX-only)
  app.post("/internal/v1/sandbox/seed-sample", async (req) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["proposal:submit", "workspace:manage"]);
    return store.seedSandboxSample(actor);
  });

  app.post("/internal/v1/sandbox/reset", async (req) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["proposal:submit", "workspace:manage"]);
    return store.resetSandboxWorkspace(actor);
  });

  // 2. Overview
  app.get("/internal/v1/overview", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "financial:read");
    const ws = store.getWorkspace(actor.environment);
    return store.getOverview(ws, actor);
  });

  // 2b. Analytics
  app.get("/internal/v1/analytics", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "financial:read");
    const ws = store.getWorkspace(actor.environment);
    const query = req.query as {
      domain?: string;
      status?: string;
      counterparty?: string;
      owner?: string;
    };
    return store.getAnalytics(ws, query);
  });

  app.post("/internal/v1/analytics/assign", async (req) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["proposal:submit", "proposal:approve", "workspace:manage"]);
    const body = analyticsAssignSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    return store.assignAnalyticsItems(ws, actor, body);
  });

  // 3. Policy
  app.get("/internal/v1/policy", async (req) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["financial:read", "integration:manage"]);
    const ws = store.getWorkspace(actor.environment);
    const proposals = ws.proposals.filter((p) => p.type === "POLICY_CHANGE");
    return { policy: ws.policy, policyVersion: ws.policyVersion, proposals };
  });

  app.patch("/internal/v1/policy", async (req) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["policy:propose", "policy:approve", "workspace:manage"]);
    policyPatchSchema.parse(req.body);
    throw new HttpError(
      403,
      "USE_DUAL_CONTROL_PROPOSAL",
      "Direct policy mutation is disabled per SRS FR-41. Submit a POLICY_CHANGE proposal for independent Reviewer approval."
    );
  });

  // 4. AR State & Matching
  app.get("/internal/v1/ar/state", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "financial:read");
    const ws = store.getWorkspace(actor.environment);
    const candidates = store.computeArCandidates(ws);
    const proposals = ws.proposals.filter(
      (p) =>
        p.type === "AR_ALLOCATION" ||
        p.type === "AR_ADJUSTMENT" ||
        p.type === "AR_REVERSAL"
    );

    return {
      tenantId: ws.tenantId,
      environment: ws.environment,
      invoices: ws.arInvoices,
      payments: ws.paymentEvents,
      candidates,
      allocations: ws.allocationEntries,
      adjustments: ws.adjustmentEntries,
      proposals,
    };
  });

  app.post("/internal/v1/ar/run-match", async (req) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["proposal:submit", "financial:read"]);
    const ws = store.getWorkspace(actor.environment);
    const candidates = store.computeArCandidates(ws);
    store.recordAudit(ws, actor, "AR_MATCH_RUN", "AR_ENGINE", ws.tenantId, {
      evaluatedPayments: candidates.length,
      candidateCount: candidates.filter((c) => c.outcome === "CANDIDATE").length,
      exceptionCount: candidates.filter((c) => c.outcome === "EXCEPTION").length,
    });
    return {
      ranAt: new Date().toISOString(),
      totalPaymentsEvaluated: candidates.length,
      candidates,
    };
  });

  // 5. AP State & Revised Invoice
  app.get("/internal/v1/ap/state", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "financial:read");
    const ws = store.getWorkspace(actor.environment);
    const evaluations = store.computeApEvaluations(ws);
    const proposals = ws.proposals.filter((p) => p.type === "AP_ELIGIBILITY");

    return {
      tenantId: ws.tenantId,
      environment: ws.environment,
      poLines: ws.poLines,
      receiptLines: ws.receiptLines,
      invoiceLines: ws.apInvoiceLines,
      evaluations,
      eligibilityEntries: ws.apEligibilityEntries,
      proposals,
    };
  });

  app.post("/internal/v1/ap/revised-invoice", async (req, reply) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["ingestion:write", "proposal:submit"]);
    const body = revisedApInvoiceSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    const original = ws.apInvoiceLines.find(
      (l) =>
        l.purchaseInvoiceId === body.supersedesInvoiceId ||
        l.id === body.supersedesInvoiceId
    );
    const poLineId = body.poLineId ?? original?.poLineId ?? ws.poLines[0]?.id;
    if (!poLineId) {
      throw new HttpError(400, "MISSING_PO_LINE", "Could not resolve poLineId for revised invoice");
    }
    const billedAmount =
      body.billedAmount ??
      (BigInt(body.billedQty) * BigInt(body.billedUnitPrice)).toString();
    const result = store.addRevisedApInvoice(ws, actor, {
      ...body,
      poLineId,
      billedAmount,
    });
    return reply.status(201).send(result);
  });

  // 6. Ingestion: CSV Bank Credits & Generic Dataset CSV
  app.post("/internal/v1/ingestion/csv/bank-credits", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "ingestion:write");
    const body = csvBankCreditsSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    return store.ingestBankCreditsCsv(ws, actor, body);
  });

  app.post("/internal/v1/ingestion/csv/dataset", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "ingestion:write");
    const body = csvDatasetSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    return store.ingestDatasetCsv(ws, actor, body);
  });

  // 7. Ingestion: Dual-Mode AI Document Extraction (Text + Optional Multimodal Base64)
  // Outbound Gemini call executes OUTSIDE the mutation lock; lock is held only for recording artifact + DB persist.
  app.post(
    "/internal/v1/ingestion/ai/extract",
    {
      bodyLimit: AI_EXTRACT_BODY_LIMIT_BYTES,
      config: { manualMutationLock: true },
    },
    async (req, reply) => {
      const actor = resolveActor(req);
      requirePermission(actor, "ingestion:write");
      const body = aiExtractSchema.parse(req.body);

      const wsRead = store.getWorkspace(actor.environment);
      const knownPoRefs = wsRead.poLines.map((po) => po.poRef);

      const hashInput = body.fileBase64
        ? Buffer.from(body.fileBase64, "base64")
        : Buffer.from(body.rawText, "utf8");
      const sha256Hash = createHash("sha256").update(hashInput).digest("hex");

      // Upload binary file to isolated S3 bucket BEFORE calling Gemini (so Gemini quota is never wasted if S3 fails)
      let storedMeta:
        | { bucket: string; key: string; contentType: string; sizeBytes: number }
        | undefined;
      if (body.fileBase64 && objectStorage.isEnabled()) {
        let detectedMime: string;
        try {
          detectedMime = detectFileMimeFromBytes(hashInput);
        } catch (err) {
          if (err instanceof ExtractionError) {
            throw new HttpError(err.statusCode, err.code, err.message, err.details);
          }
          throw err;
        }
        try {
          storedMeta = await objectStorage.uploadObject({
            environment: actor.environment,
            tenantId: wsRead.tenantId,
            category: body.documentKind,
            fileName: body.fileName,
            buffer: hashInput,
            contentType: detectedMime,
            sha256Hash,
          });
        } catch (err) {
          if (err instanceof StorageError) {
            throw new HttpError(err.statusCode, err.code, err.message);
          }
          throw new HttpError(
            503,
            "STORAGE_UNAVAILABLE",
            "Penyimpanan objek (S3) gagal atau timeout saat mengunggah file. Silakan coba lagi."
          );
        }
      }

      let extraction;
      try {
        extraction = await extractDocument({
          ...body,
          knownPoRefs,
        });
      } catch (err) {
        if (storedMeta?.key && typeof objectStorage.deleteObject === "function") {
          await objectStorage.deleteObject(storedMeta.key).catch(() => {});
        }
        if (err instanceof ExtractionError) {
          throw new HttpError(err.statusCode, err.code, err.message, err.details);
        }
        throw err;
      }

      return runWithMutationLock(req, reply, () => {
        const ws = store.getWorkspace(actor.environment);
        const artifact = store.recordArtifact(ws, actor, {
          documentKind: body.documentKind,
          fileName: body.fileName,
          sha256Hash,
          extractorMode: extraction.extractorMode,
          extractedPayload: extraction.fields,
          evidence: extraction.evidence,
          promptInjectionDetected: extraction.promptInjectionDetected,
          storageBucket: storedMeta?.bucket,
          storageKey: storedMeta?.key,
          storageContentType: storedMeta?.contentType,
          storageSizeBytes: storedMeta?.sizeBytes,
        });
        return { artifact, extraction };
      });
    }
  );

  // 7b. Artifacts & Proof Files (S3 Object Storage)
  app.get("/internal/v1/artifacts", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "financial:read");
    const ws = store.getWorkspace(actor.environment);
    return {
      storageEnabled: objectStorage.isEnabled(),
      bucket: objectStorage.isEnabled() ? objectStorage.bucket : undefined,
      artifacts: ws.artifacts,
    };
  });

  app.get(
    "/internal/v1/artifacts/:id/download-url",
    { config: { manualMutationLock: true } },
    async (req, reply) => {
      const actor = resolveActor(req);
      requirePermission(actor, "financial:read");
      const { id } = req.params as { id: string };
      const wsRead = store.getWorkspace(actor.environment);
      const artifact = wsRead.artifacts.find((a) => a.id === id);
      if (!artifact) {
        throw new HttpError(404, "NOT_FOUND", `Artifact not found: ${id}`);
      }
      if (!artifact.storageKey) {
        throw new HttpError(
          404,
          "NO_STORED_FILE",
          `Artifact ${id} does not have a binary file stored in object storage`
        );
      }
      if (!objectStorage.isEnabled()) {
        throw new HttpError(
          503,
          "STORAGE_UNAVAILABLE",
          "Penyimpanan objek (S3) belum dikonfigurasi."
        );
      }

      let url: string;
      try {
        url = await objectStorage.getPresignedDownloadUrl(artifact.storageKey, 300);
      } catch (err) {
        if (err instanceof StorageError) {
          throw new HttpError(err.statusCode, err.code, err.message);
        }
        throw new HttpError(
          503,
          "STORAGE_UNAVAILABLE",
          "Gagal membuat tautan unduhan S3. Silakan coba lagi."
        );
      }

      const bucket = artifact.storageBucket ?? objectStorage.bucket;
      await runWithMutationLock(req, reply, () => {
        const ws = store.getWorkspace(actor.environment);
        store.recordAudit(ws, actor, "ARTIFACT_DOWNLOAD_URL_CREATED", "ARTIFACT", artifact.id, {
          fileName: artifact.fileName,
          storageBucket: bucket,
          storageKey: artifact.storageKey,
          expiresInSeconds: 300,
        });
        return { ok: true };
      });

      return {
        artifactId: artifact.id,
        fileName: artifact.fileName,
        bucket,
        key: artifact.storageKey,
        expiresInSeconds: 300,
        url,
      };
    }
  );

  const proofUploadSchema = z.object({
    fileName: z.string().min(1).max(200),
    fileBase64: z.string().min(1),
    note: z.string().max(500).optional(),
  });

  app.post(
    "/internal/v1/artifacts/proof",
    {
      bodyLimit: AI_EXTRACT_BODY_LIMIT_BYTES,
      config: { manualMutationLock: true },
    },
    async (req, reply) => {
      const actor = resolveActor(req);
      requireAnyPermission(actor, ["proposal:submit", "ingestion:write"]);
      const body = proofUploadSchema.parse(req.body);
      const buffer = Buffer.from(body.fileBase64, "base64");

      let detectedMime: string;
      try {
        detectedMime = detectFileMimeFromBytes(buffer);
      } catch (err) {
        if (err instanceof ExtractionError) {
          throw new HttpError(err.statusCode, err.code, err.message, err.details);
        }
        throw err;
      }

      if (!objectStorage.isEnabled()) {
        throw new HttpError(
          503,
          "STORAGE_UNAVAILABLE",
          "Penyimpanan objek (S3) belum dikonfigurasi untuk unggahan bukti."
        );
      }

      const wsRead = store.getWorkspace(actor.environment);
      const sha256Hash = createHash("sha256").update(buffer).digest("hex");
      let storedMeta;
      try {
        storedMeta = await objectStorage.uploadObject({
          environment: actor.environment,
          tenantId: wsRead.tenantId,
          category: "proof",
          fileName: body.fileName,
          buffer,
          contentType: detectedMime,
          sha256Hash,
        });
      } catch (err) {
        if (err instanceof StorageError) {
          throw new HttpError(err.statusCode, err.code, err.message);
        }
        throw new HttpError(
          503,
          "STORAGE_UNAVAILABLE",
          "Penyimpanan objek (S3) gagal atau timeout saat mengunggah file bukti. Silakan coba lagi."
        );
      }

      const result = await runWithMutationLock(req, reply, () => {
        const ws = store.getWorkspace(actor.environment);
        const artifact = store.recordArtifact(ws, actor, {
          documentKind: "PROOF",
          fileName: body.fileName,
          sha256Hash,
          extractorMode: "MOCK",
          extractedPayload: body.note ? { note: body.note } : {},
          evidence: [],
          promptInjectionDetected: false,
          storageBucket: storedMeta.bucket,
          storageKey: storedMeta.key,
          storageContentType: storedMeta.contentType,
          storageSizeBytes: storedMeta.sizeBytes,
        });
        return { artifact };
      });
      return reply.status(201).send(result);
    }
  );

  // 8. Proposals & Maker-Checker Decisions
  app.get("/internal/v1/proposals", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "financial:read");
    const ws = store.getWorkspace(actor.environment);
    const query = req.query as { status?: string; type?: string };

    let list = ws.proposals;
    if (query.status) {
      list = list.filter((p) => p.status === query.status);
    }
    if (query.type) {
      list = list.filter((p) => p.type === query.type);
    }
    return { proposals: list, approvals: ws.approvals };
  });

  app.post("/internal/v1/proposals", async (req, reply) => {
    const actor = resolveActor(req);
    const body = submitProposalSchema.parse(req.body);
    if (body.type === "POLICY_CHANGE") {
      requirePermission(actor, "policy:propose");
    } else {
      requirePermission(actor, "proposal:submit");
    }
    const ws = store.getWorkspace(actor.environment);
    const rationale = body.rationale ?? body.reason ?? "Submitted via workbench";
    const proposal = store.submitProposal(ws, actor, {
      type: body.type,
      targetEntityId: body.targetEntityId,
      expectedVersion: body.expectedVersion,
      payload: body.payload,
      rationale,
    });
    return reply.status(201).send({ proposal });
  });

  app.post("/internal/v1/proposals/:id/decision", async (req) => {
    const actor = resolveActor(req);
    const { id } = req.params as { id: string };
    const body = decisionProposalSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    const existing = ws.proposals.find((pr) => pr.id === id);
    const normalizedDecision: "APPROVED" | "REJECTED" =
      body.decision === "APPROVE" || body.decision === "APPROVED"
        ? "APPROVED"
        : "REJECTED";
    const expectedVersion = body.expectedVersion ?? existing?.expectedVersion ?? 1;
    const comment = body.comment ?? body.reason;
    return store.decideProposal(ws, actor, id, {
      decision: normalizedDecision,
      expectedVersion,
      comment,
    });
  });

  // 9. Exception Cases
  app.get("/internal/v1/cases", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "financial:read");
    const ws = store.getWorkspace(actor.environment);
    return { cases: ws.cases };
  });

  app.post("/internal/v1/cases/:id/events", async (req) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["proposal:submit", "proposal:approve"]);
    const { id } = req.params as { id: string };
    const body = caseEventSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    const updated = store.appendCaseEvent(ws, actor, id, body);
    return { case: updated };
  });

  // 10. Immutable Audit Log
  app.get("/internal/v1/audit", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "audit:read");
    const ws = store.getWorkspace(actor.environment);
    return { events: ws.auditEvents };
  });

  // 11. CSV Report Export (with formula injection escaping)
  app.get("/internal/v1/reports/export.csv", async (req, reply) => {
    const actor = resolveActor(req);
    requirePermission(actor, "financial:read");
    const ws = store.getWorkspace(actor.environment);
    const csv = store.exportCsvReport(ws);
    store.recordAudit(ws, actor, "REPORT_CSV_EXPORTED", "REPORT", ws.tenantId, {
      bytes: Buffer.byteLength(csv, "utf8"),
    });
    return reply
      .header("Content-Type", "text/csv; charset=utf-8")
      .header(
        "Content-Disposition",
        `attachment; filename="reconcileops-${ws.environment.toLowerCase()}.csv"`
      )
      .send(csv);
  });

  // 12. PG Settlement Routes
  app.get("/internal/v1/pg/state", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "financial:read");
    const ws = store.getWorkspace(actor.environment);
    const evaluations = store.computePgEvaluations(ws);
    const proposals = ws.proposals.filter((p) => p.type === "PG_SETTLEMENT_LINK");
    return {
      tenantId: ws.tenantId,
      environment: ws.environment,
      storeTransactions: ws.pgStoreTransactions,
      batches: ws.pgBatches,
      items: ws.pgItems,
      bankCredits: ws.pgBankCredits,
      evaluations,
      proposals,
    };
  });

  // 13. CR Contracts Routes
  app.get("/internal/v1/cr/state", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "financial:read");
    const ws = store.getWorkspace(actor.environment);
    const findings = store.computeCrFindings(ws);
    const proposals = ws.proposals.filter((p) => p.type === "CONTRACT_VERSION_APPROVAL");
    return {
      tenantId: ws.tenantId,
      environment: ws.environment,
      contracts: ws.crContracts,
      invoiceLines: ws.crInvoiceLines,
      findings,
      proposals,
    };
  });

  app.post("/internal/v1/cr/contracts", async (req, reply) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["ingestion:write", "proposal:submit"]);
    const body = createCrContractSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    const contract = store.createCrContract(ws, actor, body);
    return reply.status(201).send({ contract });
  });

  app.post("/internal/v1/cr/run-check", async (req) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["proposal:submit", "financial:read"]);
    const ws = store.getWorkspace(actor.environment);
    const findings = store.computeCrFindings(ws);
    store.recordAudit(ws, actor, "CR_RECONCILIATION_RUN", "CR_ENGINE", ws.tenantId, {
      evaluatedLines: findings.length,
      compliantCount: findings.filter((f) => f.status === "COMPLIANT").length,
      mismatchCount: findings.filter((f) => f.status === "MISMATCH").length,
      insufficientCount: findings.filter((f) => f.status === "INSUFFICIENT_EVIDENCE").length,
    });
    return {
      ranAt: new Date().toISOString(),
      findings,
    };
  });

  // 14. Developer Portal Internal Routes
  app.get("/internal/v1/developer/state", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "integration:manage");
    const ws = store.getWorkspace(actor.environment);
    return store.getDeveloperState(ws);
  });

  app.post("/internal/v1/developer/apps", async (req, reply) => {
    const actor = resolveActor(req);
    requirePermission(actor, "integration:manage");
    const body = createIntegrationAppSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    const result = store.createIntegrationApp(ws, actor, body);
    return reply.status(201).send(result);
  });

  app.post("/internal/v1/developer/apps/:id/activate", async (req) => {
    const actor = resolveActor(req);
    // Admin only; Developer gets 403
    requirePermission(actor, "workspace:manage");
    const { id } = req.params as { id: string };
    const ws = store.getWorkspace(actor.environment);
    return store.activateIntegrationApp(ws, actor, id);
  });

  app.post("/internal/v1/developer/apps/:id/rotate-key", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "integration:manage");
    const { id } = req.params as { id: string };
    const ws = store.getWorkspace(actor.environment);
    return store.rotateIntegrationAppKey(ws, actor, id);
  });

  app.post("/internal/v1/developer/apps/:id/revoke", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "integration:manage");
    const { id } = req.params as { id: string };
    const ws = store.getWorkspace(actor.environment);
    return store.revokeIntegrationApp(ws, actor, id);
  });

  app.post("/internal/v1/developer/webhooks", async (req, reply) => {
    const actor = resolveActor(req);
    requirePermission(actor, "integration:manage");
    const body = createWebhookSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    const result = store.createWebhookSubscription(ws, actor, body);
    return reply.status(201).send(result);
  });

  app.post(
    "/internal/v1/developer/webhooks/:id/test",
    { config: { manualMutationLock: true } },
    async (req, reply) => {
      const actor = resolveActor(req);
      requirePermission(actor, "integration:manage");
      const { id } = req.params as { id: string };
      const ws = store.getWorkspace(actor.environment);
      const prepared = store.prepareTestWebhook(ws, id);
      const dispatchResult = await store.dispatchPreparedWebhook(prepared);
      return runWithMutationLock(req, reply, () => {
        const currentWs = store.getWorkspace(actor.environment);
        return store.commitPreparedWebhookResult(currentWs, actor, prepared, dispatchResult);
      });
    }
  );

  app.post(
    "/internal/v1/developer/deliveries/:id/redrive",
    { config: { manualMutationLock: true } },
    async (req, reply) => {
      const actor = resolveActor(req);
      requirePermission(actor, "integration:manage");
      const { id } = req.params as { id: string };
      const ws = store.getWorkspace(actor.environment);
      const prepared = store.prepareRedriveWebhook(ws, id);
      const dispatchResult = await store.dispatchPreparedWebhook(prepared);
      return runWithMutationLock(req, reply, () => {
        const currentWs = store.getWorkspace(actor.environment);
        return store.commitPreparedWebhookResult(currentWs, actor, prepared, dispatchResult);
      });
    }
  );

  // 14a. Developer Automation Flows
  app.get("/internal/v1/developer/flows", async (req) => {
    const actor = resolveActor(req);
    // Accessible to ADMIN, DEVELOPER, ANALYST, and REVIEWER
    requireAnyPermission(actor, [
      "integration:manage",
      "workspace:manage",
      "proposal:submit",
      "proposal:approve",
    ]);
    const ws = store.getWorkspace(actor.environment);
    return store.getDeveloperFlows(ws);
  });

  app.post("/internal/v1/developer/flows", async (req, reply) => {
    const actor = resolveActor(req);
    requirePermission(actor, "integration:manage");
    const body = createDeveloperFlowSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    const result = store.createDeveloperFlow(ws, actor, body);
    return reply.status(201).send(result);
  });

  app.patch("/internal/v1/developer/flows/:id", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "integration:manage");
    const { id } = req.params as { id: string };
    const body = patchDeveloperFlowSchema.parse(req.body);
    const ws = store.getWorkspace(actor.environment);
    return store.updateDeveloperFlow(ws, actor, id, body);
  });

  app.post("/internal/v1/developer/flows/:id/test-run", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "integration:manage");
    const { id } = req.params as { id: string };
    const ws = store.getWorkspace(actor.environment);
    return store.testRunDeveloperFlow(ws, actor, id);
  });

  app.post("/internal/v1/developer/flows/:id/submit", async (req) => {
    const actor = resolveActor(req);
    requirePermission(actor, "integration:manage");
    const { id } = req.params as { id: string };
    const ws = store.getWorkspace(actor.environment);
    return store.submitDeveloperFlow(ws, actor, id);
  });

  app.post("/internal/v1/developer/flows/:id/approve", async (req) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["proposal:approve", "workspace:manage"]);
    const { id } = req.params as { id: string };
    const ws = store.getWorkspace(actor.environment);
    return store.approveDeveloperFlow(ws, actor, id);
  });

  // 14b. Background Outbox / Async Jobs Queue (Admin / Developer / Analyst)
  app.get("/internal/v1/jobs", async (req) => {
    const actor = resolveActor(req);
    requireAnyPermission(actor, ["workspace:manage", "integration:manage", "ingestion:write"]);
    return store.listJobs(actor.environment);
  });

  // 15. Public Open API v1 (Bearer service-key auth)
  function authenticateApiRequest(req: FastifyRequest, reply: FastifyReply) {
    const authHeader = String(req.headers.authorization ?? "").trim();
    if (!authHeader.toLowerCase().startsWith("bearer ")) {
      throw new HttpError(401, "UNAUTHORIZED", "Missing or invalid Authorization Bearer header");
    }
    const token = authHeader.slice(7).trim();
    const authResult = store.authenticateServiceKey(token);
    enforceApiKeyRateLimit(reply, authResult.app.id);
    return authResult;
  }

  app.post("/api/v1/ingestion/batches", async (req, reply) => {
    const { ws, app: integrationApp, actor } = authenticateApiRequest(req, reply);
    const idempotencyKey = String(req.headers["idempotency-key"] ?? "").trim();
    if (!idempotencyKey) {
      throw new HttpError(400, "MISSING_IDEMPOTENCY_KEY", "Idempotency-Key header is required");
    }
    const body = apiIngestionBatchSchema.parse(req.body);
    const { replayed, batch } = store.ingestApiBatch(
      ws,
      integrationApp,
      actor,
      idempotencyKey,
      body
    );
    return reply.status(replayed ? 200 : 202).send(batch);
  });

  app.get("/api/v1/ingestion/batches/:id", async (req, reply) => {
    const { ws, app: integrationApp } = authenticateApiRequest(req, reply);
    requireApiScope(integrationApp, ["ingestion:read", "ingest:*", "*"]);
    const { id } = req.params as { id: string };
    return store.getApiBatch(ws, id);
  });

  app.get("/api/v1/results", async (req, reply) => {
    const { ws, app: integrationApp } = authenticateApiRequest(req, reply);
    requireApiScope(integrationApp, ["reconciliation:read", "results:read", "*"]);
    return store.getPublicResults(ws);
  });

  app.get("/api/v1/invoices/:id/balance", async (req, reply) => {
    const { ws, app: integrationApp } = authenticateApiRequest(req, reply);
    requireApiScope(integrationApp, ["balance:read", "*"]);
    const { id } = req.params as { id: string };
    return store.getInvoiceBalance(ws, id);
  });

  app.get("/api/v1/cases", async (req, reply) => {
    const { ws, app: integrationApp } = authenticateApiRequest(req, reply);
    requireApiScope(integrationApp, ["cases:read", "*"]);
    return store.getPublicCases(ws);
  });

  return app;
}
