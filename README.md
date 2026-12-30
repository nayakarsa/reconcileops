# ReconcileOps

**ReconcileOps** is an AI-assisted, dual-control financial reconciliation platform built for Indonesian finance teams. It automates matching and exception handling across **Accounts Receivable (AR)**, **Accounts Payable 3-Way Match (AP)**, **Payment Gateway Settlement (PG)**, and **Contract Billing (CR)** with strict financial invariants, BigInt IDR arithmetic, and an immutable audit trail.

- **Production:** `https://reconcile.nayakarsa.my.id`
- **Architecture:** TypeScript monorepo (`packages/domain`, `packages/reconciliation`, `apps/api`, `apps/web`)
- **Stack:** Fastify 5, Next.js 16 (App Router + Tailwind CSS), PostgreSQL 16 (Drizzle ORM + atomic persistence), S3-compatible object storage (RustFS / MinIO / S3), Gemini structured document extraction.

---

## Key Capabilities

| Module | Description |
| --- | --- |
| **AR Workbench** | Matches incoming bank transfers against open sales invoices (single, multi-invoice split, subset sum) with atomic PPh 23 (2%) and Bank Fee deduction handling + full compensating reversals. |
| **AP 3-Way Match** | Validates Purchase Orders, Approved Goods Receipts (`GROSS`/`NET`), and Vendor Invoices; automatically holds over-billed/short-shipped items until a revised invoice supersedes the held line. |
| **PG Settlement** | Reconciles Payment Gateway batches (store transactions, MDR/fees, payouts) against bank credits with exclusivity guards so a bank credit cannot be double-allocated. |
| **Contract Reconciliation (CR)** | Checks billed invoice lines against approved contract versions, service date windows, and rate cards. |
| **Ingestion & AI Extractor** | Bulk CSV/XLSX import (with formula-cell quarantine) across 9 canonical datasets, plus PDF/image document extraction via Gemini (`responseSchema` + Zod validation, per-page scan detection, prompt-injection sanitization, and math cross-check). |
| **Dual-Control Maker-Checker** | Proposals submitted by `ANALYST` require independent `REVIEWER` approval (`Separation of Duties`), optimistic concurrency (`expectedVersion`), and immutable audit logging. |
| **Sandbox vs Production** | Isolated `SANDBOX` environment for testing/training with sample data and webhook dry runs without touching `PRODUCTION` financial ledgers. |
| **Developer Portal & Public API** | Scoped API keys (`rk_live_*` / `rk_test_*`), source namespace isolation, HMAC-signed outbound webhooks with SSRF protection, and OpenAPI spec at `/openapi/v1`. |

---

## Repository Structure

```text
reconcileops/
├── packages/
│   ├── domain/             # BigInt IDR money, RBAC, financial invariants, shared types
│   └── reconciliation/     # Deterministic AR, AP, PG, CR engines & CSV parser
├── apps/
│   ├── api/                # Fastify API, auth, Postgres atomic persistence, S3, AI extractor, webhooks
│   └── web/                # Next.js App Router frontend
├── deploy/                 # Example Caddyfile, systemd units, Postgres Docker Compose
├── docs/                   # 01-BRD.md, 02-PRD.md, 03-SRS.md
└── .env.example            # Environment variable reference
```

---

## Local Development

### Prerequisites
- Node.js 22+
- PostgreSQL 16+ (or `docker compose up -d` for local Postgres)
- Optional: S3-compatible bucket (e.g., RustFS / MinIO) and `GEMINI_API_KEY` for AI PDF/image extraction

### 1. Install & Configure
```bash
npm ci
cp .env.example .env
# Edit .env with your DATABASE_URL, SESSION_SECRET, WEBHOOK_ENCRYPTION_KEY, etc.
```

### 2. Run Locally
```bash
# Terminal 1 — API (port 4000)
npm --workspace @reconcileops/api run dev

# Terminal 2 — Web (port 3000)
npm --workspace @reconcileops/web run dev
```

In development (`NODE_ENV !== "production"`), demo accounts (`analyst@reconcileops.id`, `reviewer@reconcileops.id`, `admin@reconcileops.id`, `dev@reconcileops.id`) are seeded automatically. In production (`NODE_ENV=production`), demo accounts and demo API keys are disabled and rejected; create the first Admin using `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD`.

---

## Build, Typecheck & Test

```bash
npm run build && npm run typecheck && npm test
```

Runs full TypeScript compilation, Next.js production build, strict typechecking across all 4 workspaces, and automated unit + integration + security regression tests.

---

## Production Deployment

There is no automatic deployment: pushing to this repository never deploys anything. Example files for self-hosting live in `deploy/`:
- `deploy/docker-compose.db.yml` — Isolated PostgreSQL 16 container
- `deploy/reconcileops-api.service` & `deploy/reconcileops-web.service` — `systemd` units
- `deploy/Caddyfile.reconcileops` — Example HTTPS reverse proxy routes

The `systemd` units expect the code in `/opt/reconcileops`, with a `.env` file next to it. On the server, run:

```bash
npm ci --include=dev
set -a; source .env; set +a
npm run build
sudo cp deploy/*.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now reconcileops-api reconcileops-web
```

The web unit binds to `172.18.0.1` (a Docker bridge address). Change it if your reverse proxy runs elsewhere.

Health check endpoints:
- `GET /health` — liveness check
- `GET /health/ready` — verifies PostgreSQL and S3 storage readiness

---

## Security Highlights
- Password hashing with `scrypt`, session revocation via `tokenVersion` on password change/reset, `HttpOnly` + `SameSite=Lax` + `Secure` (production) cookies.
- Serialized write mutex + single atomic PostgreSQL transaction across workspaces and users; webhook jobs enqueue only after commit.
- Strict per-type Zod proposal schemas, anti-SSRF IP blocklist (`net.BlockList` + pinned IP resolution), strict production CSP, and Helmet headers.

---

## Contributing & Security Reports

See [CONTRIBUTING.md](CONTRIBUTING.md) to get started. Report security problems privately, as described in [SECURITY.md](SECURITY.md).

---

## License

Copyright (C) 2026 Nayakarsa

ReconcileOps is free software: you can redistribute it and/or modify it under the terms of the [GNU Affero General Public License](LICENSE), version 3 or (at your option) any later version. It comes with no warranty. If you run a modified version as a network service, you must offer its users the corresponding source code.

The Nayakarsa name and logo (`apps/web/public/images/nayakarsa-logo.webp`) are not covered by this license. Replace them if you distribute your own version.
