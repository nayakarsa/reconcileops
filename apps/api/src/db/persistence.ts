import type { Sql } from "postgres";
import type { Environment, Role } from "@reconcileops/domain";
import type { AuthService, AuthUserRecord } from "../security/auth.js";
import type { ReconcileOpsStore, TenantWorkspace } from "./store.js";

export interface PostgresPersistenceBridgeOptions {
  statementTimeoutMs?: number;
  persistTimeoutMs?: number;
  healthCheckTimeoutMs?: number;
  createSqlClient?: () => Sql;
}

export class PersistTimeoutError extends Error {
  readonly code = "PERSIST_TIMEOUT" as const;
  readonly timeoutMs: number;

  constructor(timeoutMs: number, message?: string) {
    super(message ?? `Database persistence timed out after ${timeoutMs}ms`);
    this.name = "PersistTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export function isPersistTimeoutError(err: unknown): err is PersistTimeoutError {
  return (
    err instanceof PersistTimeoutError ||
    (typeof err === "object" &&
      err !== null &&
      (err as { code?: unknown }).code === "PERSIST_TIMEOUT")
  );
}

function resolveStatementTimeoutMs(override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  const envVal = Number(process.env.PG_STATEMENT_TIMEOUT_MS);
  if (Number.isFinite(envVal) && envVal > 0) {
    return Math.floor(envVal);
  }
  return 10_000;
}

function resolvePersistTimeoutMs(override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  const envVal = Number(process.env.PERSIST_TIMEOUT_MS);
  if (Number.isFinite(envVal) && envVal > 0) {
    return Math.floor(envVal);
  }
  return 12_000;
}

function resolveHealthCheckTimeoutMs(override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  const envVal = Number(process.env.PG_HEALTH_CHECK_TIMEOUT_MS);
  if (Number.isFinite(envVal) && envVal > 0) {
    return Math.floor(envVal);
  }
  return 3_000;
}

async function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  createTimeoutError: () => Error
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Prevent unhandled rejection if the underlying DB promise rejects after timeout
  operation.catch(() => {});
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(createTimeoutError());
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Persists and hydrates TenantWorkspace state in PostgreSQL (`workspace_snapshots`)
 * and mirrors key relational rows (`tenant_policies`, `audit_events`, `proposals`, `approvals`)
 * so state survives API restarts and is directly inspectable via psql / pgAdmin.
 */
export class PostgresPersistenceBridge {
  private readonly statementTimeoutMs: number;
  private readonly persistTimeoutMs: number;
  private readonly healthCheckTimeoutMs: number;
  private readonly createSqlClient?: () => Sql;
  private sql: Sql;

  constructor(sql: Sql, options?: PostgresPersistenceBridgeOptions) {
    this.sql = sql;
    this.statementTimeoutMs = resolveStatementTimeoutMs(options?.statementTimeoutMs);
    this.persistTimeoutMs = resolvePersistTimeoutMs(options?.persistTimeoutMs);
    this.healthCheckTimeoutMs = resolveHealthCheckTimeoutMs(options?.healthCheckTimeoutMs);
    this.createSqlClient = options?.createSqlClient;
  }

  /**
   * Immediately closes the current (potentially stuck) SQL client and swaps to a fresh one
   * when a `createSqlClient` factory was provided.
   */
  resetConnection(): boolean {
    const oldSql = this.sql;
    if (typeof oldSql?.end === "function") {
      try {
        void Promise.resolve(oldSql.end({ timeout: 0 })).catch(() => {});
      } catch {
        // Ignore synchronous close errors on a stuck connection
      }
    }
    if (this.createSqlClient) {
      this.sql = this.createSqlClient();
      return true;
    }
    return false;
  }

  async checkHealth(timeoutMsOverride?: number): Promise<boolean> {
    const timeoutMs =
      timeoutMsOverride !== undefined &&
      Number.isFinite(timeoutMsOverride) &&
      timeoutMsOverride > 0
        ? Math.floor(timeoutMsOverride)
        : this.healthCheckTimeoutMs;

    try {
      const queryPromise = Promise.resolve(this.sql`SELECT 1 AS ok`);
      await withTimeout(
        queryPromise,
        timeoutMs,
        () => new Error(`Database health check timed out after ${timeoutMs}ms`)
      );
      return true;
    } catch {
      return false;
    }
  }

  async hydrateStore(
    store: ReconcileOpsStore,
    options?: { seedMissing?: boolean }
  ): Promise<{ hydratedEnvs: Environment[] }> {
    const seedMissing = options?.seedMissing ?? true;
    const rows = await this.sql<
      Array<{ environment: Environment; tenant_id: string; state_json: unknown }>
    >`SELECT environment, tenant_id, state_json FROM workspace_snapshots`;

    const hydratedEnvs: Environment[] = [];

    for (const row of rows) {
      if (row.state_json && typeof row.state_json === "object") {
        const parsed = row.state_json as Record<string, unknown>;
        const canonicalKeysArr = Array.isArray(parsed.canonicalKeys)
          ? (parsed.canonicalKeys as string[])
          : [];
        const idempotencyEntries = Array.isArray(parsed.idempotencyRecords)
          ? (parsed.idempotencyRecords as Array<[string, unknown]>)
          : [];
        const ws = {
          ...parsed,
          canonicalKeys: new Set<string>(canonicalKeysArr),
          idempotencyRecords: new Map(idempotencyEntries),
        } as unknown as TenantWorkspace;
        store.replaceWorkspace(row.environment, ws);
        hydratedEnvs.push(row.environment);
      }
    }

    // Seed any environment not yet persisted in PostgreSQL
    if (seedMissing) {
      for (const env of ["PRODUCTION", "SANDBOX"] as Environment[]) {
        if (!hydratedEnvs.includes(env)) {
          await this.persistWorkspace(store.getWorkspace(env));
        }
      }
    }

    return { hydratedEnvs };
  }

  async hydrateAuthUsers(
    authService: AuthService,
    options?: { seedMissing?: boolean }
  ): Promise<{ hydratedUsers: number }> {
    const seedMissing = options?.seedMissing ?? true;
    const rows = await this.sql<
      Array<{
        id: string;
        email: string;
        name: string;
        roles: Role[] | string;
        status?: "ACTIVE" | "PENDING" | "DISABLED" | null;
        password_hash: string;
        token_version?: number | null;
        created_at: Date | string;
      }>
    >`SELECT id, email, name, roles, status, password_hash, token_version, created_at FROM auth_users`;

    const records: AuthUserRecord[] = rows.map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      roles: (typeof row.roles === "string" ? JSON.parse(row.roles) : row.roles) as Role[],
      status:
        row.status === "PENDING" || row.status === "DISABLED" ? row.status : "ACTIVE",
      passwordHash: row.password_hash,
      tokenVersion:
        typeof row.token_version === "number" && row.token_version >= 1
          ? row.token_version
          : 1,
      createdAt:
        row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    }));

    if (records.length > 0) {
      authService.hydrateUsers(records);
    }

    // Persist any seeded or newly hydrated users back so table is always up to date
    if (seedMissing) {
      await this.persistAuthUsers(authService);
    }
    return { hydratedUsers: records.length };
  }

  /**
   * Rehydrates authoritative store workspaces and auth users from PostgreSQL
   * without writing back in-memory state (used for in-doubt commit recovery).
   */
  async rehydrateAll(
    store: ReconcileOpsStore,
    authService: AuthService,
    timeoutMsOverride?: number
  ): Promise<void> {
    const timeoutMs =
      timeoutMsOverride !== undefined &&
      Number.isFinite(timeoutMsOverride) &&
      timeoutMsOverride > 0
        ? Math.floor(timeoutMsOverride)
        : this.persistTimeoutMs;

    const op = (async () => {
      await this.hydrateStore(store, { seedMissing: false });
      await this.hydrateAuthUsers(authService, { seedMissing: false });
    })();

    await withTimeout(
      op,
      timeoutMs,
      () => new Error(`Database rehydration timed out after ${timeoutMs}ms`)
    );
  }

  async persistAuthUsers(authService: AuthService): Promise<void> {
    await this.persistAuthUsersWith(this.sql, authService);
  }

  async persistWorkspace(ws: TenantWorkspace): Promise<void> {
    await this.persistWorkspaceWith(this.sql, ws);
  }

  async persistAllAtomically(
    prodWs: TenantWorkspace,
    sandboxWs: TenantWorkspace,
    authService: AuthService,
    timeoutMsOverride?: number
  ): Promise<void> {
    const timeoutMs =
      timeoutMsOverride !== undefined &&
      Number.isFinite(timeoutMsOverride) &&
      timeoutMsOverride > 0
        ? Math.floor(timeoutMsOverride)
        : this.persistTimeoutMs;

    const activeSql = this.sql;
    const txPromise = activeSql.begin(async (tx) => {
      const txSql = tx as unknown as Sql;
      await txSql`SELECT set_config('statement_timeout', ${String(this.statementTimeoutMs)}, true)`;
      await this.persistWorkspaceWith(txSql, prodWs);
      await this.persistWorkspaceWith(txSql, sandboxWs);
      await this.persistAuthUsersWith(txSql, authService);
    });

    try {
      await withTimeout(txPromise, timeoutMs, () => new PersistTimeoutError(timeoutMs));
    } catch (err) {
      if (isPersistTimeoutError(err)) {
        this.resetConnection();
      }
      throw err;
    }
  }

  private async persistAuthUsersWith(sql: Sql, authService: AuthService): Promise<void> {
    const users = authService.exportUsers();
    for (const user of users) {
      const rolesJson = JSON.stringify(user.roles);
      const tokenVersion = user.tokenVersion ?? 1;
      await sql`
        INSERT INTO auth_users (id, email, name, roles, status, password_hash, token_version, created_at)
        VALUES (
          ${user.id},
          ${user.email},
          ${user.name},
          ${rolesJson}::jsonb,
          ${user.status},
          ${user.passwordHash},
          ${tokenVersion},
          ${user.createdAt}
        )
        ON CONFLICT (id)
        DO UPDATE SET
          email = EXCLUDED.email,
          name = EXCLUDED.name,
          roles = EXCLUDED.roles,
          status = EXCLUDED.status,
          password_hash = EXCLUDED.password_hash,
          token_version = EXCLUDED.token_version
      `;
    }
  }

  private async persistWorkspaceWith(sql: Sql, ws: TenantWorkspace): Promise<void> {
    const serializable = {
      ...ws,
      canonicalKeys: Array.from(ws.canonicalKeys),
      idempotencyRecords: Array.from(ws.idempotencyRecords.entries()),
    };
    const stateJson = JSON.stringify(serializable);
    const enabledDomainsJson = JSON.stringify(ws.policy.enabledDomains);

    await sql`
      INSERT INTO workspace_snapshots (environment, tenant_id, state_json, updated_at)
      VALUES (${ws.environment}, ${ws.tenantId}, ${stateJson}::jsonb, NOW())
      ON CONFLICT (environment)
      DO UPDATE SET
        tenant_id = EXCLUDED.tenant_id,
        state_json = EXCLUDED.state_json,
        updated_at = NOW()
    `;

    // Mirror active tenant_policies row
    await sql`
      INSERT INTO tenant_policies (
        tenant_id, enabled_domains, amount_tolerance_idr, rounding_policy,
        api_batch_mode, pph23_suggestion_enabled, bank_fee_min_idr, bank_fee_max_idr,
        updated_by, updated_at
      )
      VALUES (
        ${ws.tenantId},
        ${enabledDomainsJson}::jsonb,
        ${ws.policy.amountToleranceIdr},
        ${ws.policy.roundingPolicy},
        ${ws.policy.apiBatchMode},
        ${ws.policy.pph23SuggestionEnabled},
        ${ws.policy.bankFeeMinIdr},
        ${ws.policy.bankFeeMaxIdr},
        'system',
        NOW()
      )
      ON CONFLICT (tenant_id)
      DO UPDATE SET
        enabled_domains = EXCLUDED.enabled_domains,
        amount_tolerance_idr = EXCLUDED.amount_tolerance_idr,
        rounding_policy = EXCLUDED.rounding_policy,
        api_batch_mode = EXCLUDED.api_batch_mode,
        pph23_suggestion_enabled = EXCLUDED.pph23_suggestion_enabled,
        bank_fee_min_idr = EXCLUDED.bank_fee_min_idr,
        bank_fee_max_idr = EXCLUDED.bank_fee_max_idr,
        updated_at = NOW()
    `;

    // Mirror latest audit event (append-only)
    const latestAudit = ws.auditEvents[0];
    if (latestAudit) {
      const detailsJson = JSON.stringify(latestAudit.details ?? {});
      await sql`
        INSERT INTO audit_events (
          id, tenant_id, environment, actor_id, actor_name,
          action, entity_type, entity_id, details, created_at
        )
        VALUES (
          ${latestAudit.id},
          ${latestAudit.tenantId},
          ${latestAudit.environment},
          ${latestAudit.actorId},
          ${latestAudit.actorName},
          ${latestAudit.action},
          ${latestAudit.entityType},
          ${latestAudit.entityId},
          ${detailsJson}::jsonb,
          ${latestAudit.createdAt}
        )
        ON CONFLICT (id) DO NOTHING
      `;
    }
  }
}
