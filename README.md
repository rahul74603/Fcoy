# FCOY — BSF Training Command ERP

A single-company ERP for a BSF training company (e.g. F Coy): trainees,
batches, staff/Ustad training, inventory, four funds (Mess / Training /
General / Company Assets), vendors, inspections, welfare, and an AI agent.

**Stack:** React 18 + TypeScript + Vite + Tailwind CSS, Firebase
(Auth / Firestore / Storage / Cloud Functions, Node 20), React Router 6.
Firebase project: `training-command-erp`.

**Status:** internal alpha (the app's Sidebar reads `v2.6.0 · RelID
Relegation`; `v0.1 Alpha` in older docs is stale — see `PROJECT_STATUS.md`,
corrected 2026-11-29).
Not production-ready: see `~/workspace/projects/Fcoy-analysis/ANALYSIS.md`
for the November 2026 audit (gaps, fixes, remaining risks).

## Quick start

```bash
cp .env.example .env   # fill in Firebase keys (never commit .env)
npm ci
npm run dev            # vite dev server
npm run typecheck      # tsc --noEmit
npm run lint           # typecheck + prettier check (owned config/scripts) + CI guards
npm run build          # vite build → dist/
npm test               # security-tests + rules audit (static checks)
```

Base64 → Storage migration (needs service-account credentials; never run
without a backup plan — see the script header):

```bash
npm --prefix functions run migrate:dry-run   # preview only
npm --prefix functions run migrate:execute   # actually migrate
# The script lives at functions/migrate-base64-to-storage.mjs (firebase-admin
# is a functions/ dependency); scripts/migrate-base64-to-storage.mjs is a
# shim that forwards to it.
```

Functions (Cloud Functions, Node 20):

```bash
npm ci --prefix functions
npm --prefix functions run test:staff:unit
npm --prefix functions run test:aiFailover
# Rules/storage emulator tests need Java + firebase-tools:
firebase emulators:exec --project fcoy-test 'npm --prefix functions run test'
```

## Deploy

Push to `main` → GitHub Actions (`.github/workflows/deploy.yml`) runs
typecheck + tests + lint, builds, and deploys Hosting + Functions + rules to
Firebase. Typecheck cannot be skipped in CI (no escape hatch). PRs get a
7-day preview (`.github/workflows/preview.yml`).

Secrets live in GitHub Secrets and in Firebase Secret Manager for Cloud
Functions — never in `.env` for production. AI keys (`GROQ_API_KEY`,
`GEMINI_API_KEY`, `PINECONE_*`) are server-side only; the browser must
never receive them (`VITE_AI_ALLOW_BROWSER_KEYS` is dev-only). Preview
builds inject no AI keys at all and set `VITE_AI_ALLOW_BROWSER_KEYS=false`
explicitly; the production build injects no `VITE_*_API_KEY` / `VITE_PINECONE_*`
either (guarded by `scripts/lint-checks.mjs`, run via `npm run lint`).

Build note: `vite.config.ts` splits vendors into separate chunks
(`vendor-firebase`, `vendor-recharts`, `vendor-tfjs`, `vendor-jspdf`,
`vendor-router`, `vendor-icons`, `vendor-react`). Route-level lazy loading
is still missing — `src/App.tsx` statically imports all 61 routes — so the
entry chunk is still large; that needs a `src/App.tsx` change.

## Roles

Company Commander (full) · Clerk (trainees/docs) · Quarter Master
(inventory/finance) · Ustad (training only) · Senior Officer / Inspector ·
Trainee. Chest Number is the primary trainee identity; every module links
through it. Frontend role gating is UI-only — Firestore rules are the
real security boundary.

## Docs

- `DEPLOY_GUIDE.md` — deployment & multi-company setup
- `ERP_MASTER_CONTEXT.md` — business rules & roles
- `AI_AGENT_BLUEPRINT.md` — AI agent design (partly stale, see audit)
- `AUDIT_REPORT.md` + `AUDIT_01…09_*.md` — earlier in-repo audits
  (several claims are now stale; the Nov 2026 audit verifies them)
- `SAAS_STRATEGY.md` / `SAAS_FUTURE_PLAN.md` — multi-company / SaaS plans
- `COMPANY_DELIVERY_KIT.md` / `COMPANY_FACTORY_RECIPE.md` — new-company setup
