# Security policy

ReconcileOps handles financial data, so we take security reports seriously.

## Supported versions

Only the latest commit on `main` receives security fixes. There are no maintained release branches yet.

## Report a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately through GitHub: [Report a vulnerability](https://github.com/nayakarsa/reconcileops/security/advisories/new).

Include as much of this as you can:

- What an attacker could do, and which role or access they need
- The affected endpoint, file, or page, and the commit you tested
- Steps or a small script that reproduces it
- Any relevant settings, such as `NODE_ENV` or `TRUST_PROXY`

Use made-up data. Never include real invoices, bank statements, passwords, or API keys.

This is a small project, so we can't promise a fixed response time. We will reply in the advisory, work on a fix with you there, and credit you when it is published unless you prefer otherwise.

## Testing rules

- Test on your own local copy. Do not test against `reconcile.nayakarsa.my.id` or any other instance you don't own.
- Do not access, change, or delete other people's data.
- Do not run denial-of-service tests, spam, or social engineering.

## What we most want to hear about

- Signing in as someone else, or bypassing roles
- Approving your own proposal, or any other way around the Analyst and Reviewer split
- Reading or changing data across tenants, or between Sandbox and Production
- Wrong ledger amounts, double allocation, or changes missing from the audit log
- Server-side request forgery through webhooks
- Malicious CSV, XLSX, PDF, or image files, including prompt injection in the document extractor
- Leaked secrets, API keys, or stored documents

## Usually not a vulnerability

- Demo accounts and sample data in development mode. They are disabled when `NODE_ENV=production`.
- The placeholder passwords in `.env.example` and `docker-compose.yml`. They are for local use only.
- Scanner output without a working example
- Problems in a dependency that ReconcileOps doesn't expose. Report those to the dependency.

## If you host it yourself

- Set `NODE_ENV=production` and keep `ALLOW_DEMO_AUTH=false`.
- Generate your own long, random `SESSION_SECRET` and `WEBHOOK_ENCRYPTION_KEY`.
- Serve everything over HTTPS, and set `TRUST_PROXY` to match your reverse proxy.
- Keep PostgreSQL and object storage off the public internet.
- Never commit `.env`.
