import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import * as schema from "./schema.js";

export interface DrizzleClientHandle {
  db: PostgresJsDatabase<typeof schema>;
  sql: Sql;
}

export function resolvePgStatementTimeoutMs(): number {
  const raw = Number(process.env.PG_STATEMENT_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 10_000;
}

/**
 * Optional Drizzle PostgreSQL client factory.
 * Returns null when DATABASE_URL is not configured so the API runs zero-config
 * against the seeded in-memory store.
 */
export function createDbClient(
  databaseUrl: string | undefined = process.env.DATABASE_URL
): DrizzleClientHandle | null {
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    return null;
  }

  const statementTimeoutMs = resolvePgStatementTimeoutMs();
  const sql = postgres(databaseUrl, {
    max: 10,
    idle_timeout: 20,
    connection: {
      statement_timeout: statementTimeoutMs,
    },
    onnotice: () => {},
  });
  const db = drizzle(sql, { schema });
  return { db, sql };
}
