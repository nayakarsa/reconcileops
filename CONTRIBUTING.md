# Contributing to ReconcileOps

Thanks for helping out. Bug reports, fixes, tests, and documentation are all welcome, in English or Indonesian.

Found a security problem? Don't open an issue. Follow [SECURITY.md](SECURITY.md) instead.

## Before you start

- **Bug:** [open an issue](https://github.com/nayakarsa/reconcileops/issues) with the steps, what you expected, and what happened.
- **Small fix:** go straight to a pull request.
- **New feature or a change to matching rules:** open an issue first, so we can agree on the approach before you spend time on it.

Use made-up data in issues, tests, and screenshots. Never share real invoices, bank statements, tax numbers, or API keys.

## Set up

You need Node.js 22 or newer.

```bash
git clone https://github.com/<your-username>/reconcileops.git
cd reconcileops
npm ci
npm run build
```

Run the build once before starting the apps, because the API uses the compiled `packages/`. If you change something in `packages/`, build again.

Then follow [Local Development](README.md#local-development) in the README to set up `.env` and start the API and web app.

## Where things live

| Folder | Contents |
| --- | --- |
| `packages/domain` | Rupiah amounts, roles, and shared rules |
| `packages/reconciliation` | Matching engines and the CSV parser |
| `apps/api` | Fastify API, sign-in, storage, and the document extractor |
| `apps/web` | Next.js web app |

## Rules that must not break

1. **Money is whole rupiah in `BigInt`.** Never use floating-point numbers for ledger amounts.
2. **Nobody approves their own proposal.** The API must enforce this, not only the web app.
3. **Matching is deterministic.** AI may read documents, but it must not decide or post ledger entries.
4. **Ledgers stay separate.** Don't add AR, AP, and PG amounts into one total.
5. **The audit log is append-only.** Correct a mistake with a reversal, not by editing history.
6. **Tenants stay isolated**, and so do Sandbox and Production.

For interface changes, follow [DESIGN.md](DESIGN.md) and check both light and dark mode, plus a phone-sized screen.

## Before you open a pull request

```bash
npm run build && npm run typecheck && npm test
```

- Work on a branch, and keep each pull request to one topic.
- Add a test for every bug fix and every change to matching, permissions, or money.
- Start commit messages with a type, for example `fix(api): reject duplicate bank credits` or `docs: explain sandbox mode`.
- Explain what changed, why, and how you tested it. Add screenshots for interface changes.
- Avoid new dependencies unless they are really needed, and say why in the pull request.

Merging a pull request does not deploy anything. Maintainers deploy by hand.

## License of your contribution

By contributing, you agree that your work is licensed under the project's license, [AGPL-3.0-or-later](LICENSE). Only submit work that you wrote or have the right to share.
