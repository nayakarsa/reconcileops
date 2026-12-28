import type { Sql } from "postgres";

/**
 * Ensures core ReconcileOps v0.4 tables exist in the connected PostgreSQL database.
 * Idempotent (CREATE TABLE IF NOT EXISTS).
 */
export async function ensurePostgresSchema(sql: Sql): Promise<void> {
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      parent_org_id TEXT NOT NULL,
      name TEXT NOT NULL,
      environment TEXT NOT NULL CHECK (environment IN ('SANDBOX', 'PRODUCTION')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS tenant_policies (
      tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
      enabled_domains JSONB NOT NULL,
      amount_tolerance_idr BIGINT NOT NULL DEFAULT 0,
      rounding_policy TEXT NOT NULL DEFAULT 'QUARANTINE_FRACTIONAL',
      api_batch_mode TEXT NOT NULL DEFAULT 'QUARANTINE_INVALID',
      pph23_suggestion_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      bank_fee_min_idr BIGINT NOT NULL DEFAULT 2500,
      bank_fee_max_idr BIGINT NOT NULL DEFAULT 35000,
      updated_by TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      source_namespace TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('SALES', 'PURCHASE')),
      counterparty_key TEXT NOT NULL,
      external_id TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      issue_date DATE NOT NULL,
      due_date DATE NOT NULL,
      currency TEXT NOT NULL DEFAULT 'IDR',
      face_value BIGINT NOT NULL,
      applied_cash BIGINT NOT NULL DEFAULT 0,
      applied_non_cash BIGINT NOT NULL DEFAULT 0,
      outstanding BIGINT NOT NULL,
      tax_basis TEXT NOT NULL DEFAULT 'EXCLUSIVE',
      status TEXT NOT NULL DEFAULT 'OPEN',
      version INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS proposals (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      proposer_id TEXT NOT NULL,
      proposer_name TEXT NOT NULL,
      payload_json JSONB NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      proposal_id TEXT NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
      proposer_id TEXT NOT NULL,
      reviewer_id TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('APPROVE', 'REJECT')),
      reason TEXT NOT NULL,
      decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT approvals_reviewer_neq_proposer CHECK (reviewer_id <> proposer_id)
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      environment TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS workspace_snapshots (
      environment TEXT PRIMARY KEY CHECK (environment IN ('SANDBOX', 'PRODUCTION')),
      tenant_id TEXT NOT NULL,
      state_json JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS auth_users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      roles JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ACTIVE';
    ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;

    INSERT INTO tenants (id, parent_org_id, name, environment)
    VALUES
      ('tenant-prod-01', 'org-reconcileops', 'ReconcileOps Production Workspace', 'PRODUCTION'),
      ('tenant-sandbox-01', 'org-reconcileops', 'ReconcileOps Sandbox Workspace', 'SANDBOX')
    ON CONFLICT (id) DO NOTHING;
  `);
}
