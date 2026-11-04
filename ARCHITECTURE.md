# Architecture & Hosting

**Status:** approved 2026-11-03. Business rules live in [BRD.md](BRD.md) v1.1, [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) v1.1 and [USER_FLOWS.md](USER_FLOWS.md) v1.1.

## Stack

| Layer | Choice | Notes |
|---|---|---|
| Mobile | Expo SDK 58 (React Native 0.88) + Expo Router + TypeScript | Arabic RTL forced (`expo-localization` → `forcesRTL`). The same code builds for Android, iOS and web. |
| Server state | TanStack Query | Mutations invalidate the affected queries. |
| API | Hono on Cloudflare Workers | `apps/api/src/worker.ts` |
| Database | PostgreSQL on Neon, through Cloudflare Hyperdrive | Kysely query builder + node-postgres |
| Validation | Zod schemas in `packages/contracts` | Shared by the API and the mobile app. |
| Domain logic | `packages/domain` | Pure TypeScript with no I/O: money, dates, and later the allocation, dues and closing engines. |
| Tests | Vitest + PGlite (real Postgres in WASM) | No Docker needed. |

## Repository layout

```
apps/
  api/            Hono API (Cloudflare Worker)
    migrations/   Plain SQL, applied in order, never edited after release
    scripts/      migrate.ts (Neon), local-server.ts (PGlite, no cloud needed)
    src/
      app.ts      App factory (routes, error handling)
      worker.ts   Cloudflare entry (Hyperdrive DB per request)
      db/         Kysely types, pg client, PGlite dialect, migration runner
      platform/   auth (JWT + RBAC), audit, idempotency, errors, validation, tx
      modules/    auth, users, building, people (persons, apartments, assignments),
                  expenses (months, templates, monthly expenses)
    test/         Integration tests against PGlite
  mobile/         Expo app
    src/app/      Routes (Expo Router)
    src/features/ Data hooks + feature components
    src/lib/      API client, auth, errors (Arabic messages), formatting
    src/ui/       Theme + shared components (loading / empty / error states)
packages/
  domain/         Money (integer piastres), dates, allocation engine (+ unit & property tests)
  contracts/      Zod request schemas, DTO types, error codes
```

## Key engineering rules

- **Money:** integer piastres in code (`Money` in `packages/domain`), `NUMERIC(12,2)` in the database. Floats are never used.
- **Transactions:** every multi-record change runs in one DB transaction (`inTransaction`) and writes its audit row in the same transaction.
- **Idempotency:** create and financial endpoints accept an `Idempotency-Key` header (required for financial operations from Phase 4). A repeated request returns the stored response.
- **Append-only:** `audit_logs` cannot be updated or deleted (DB trigger). Assignments cannot be deleted, and only `valid_to` can change. The ledger (Phase 4) follows the same rule.
- **Integrity in the DB, not only the app:** unique, CHECK and EXCLUDE constraints back every rule that can be expressed in SQL.
- **Authorization:** roles are checked on the server for every request. The user is reloaded on every request, so deactivation and role changes apply immediately. The mobile app only hides buttons.
- **Dates:** `DATE` columns are returned as `YYYY-MM-DD` strings. "Today" and month boundaries use the building timezone (Africa/Cairo).

## Authentication

- Passwords are hashed with PBKDF2-SHA256, 100,000 iterations (the maximum Cloudflare Workers allows) and a random salt.
- The access token is a JWT (HS256) valid for 15 minutes and is kept in memory only on the device.
- The refresh token is random, valid for 30 days, and stored only as a SHA-256 hash on the server. On the device it is kept in SecureStore (localStorage on web). It is rotated on every use. Replaying a used token revokes all of the user's sessions.
- First setup: `POST /setup/bootstrap` with the `X-Bootstrap-Token` header creates the building and the first ADMIN. It works once only; delete the secret afterwards and the route answers 404.
- Login lockout (approved 2026-11-04): 5 wrong passwords in a row lock the account for 15 minutes (`LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCK_MINUTES`), answered with `ACCOUNT_LOCKED` (429). An ADMIN password reset unlocks it. Unknown emails get the same answer as wrong passwords.
- Password change (`POST /auth/change-password`) needs the current password, revokes every session, and rejects access tokens issued before it (`password_changed_at`); this device gets fresh tokens.
- HTTP: CORS only for `ALLOWED_ORIGINS` (the Pages site; the native app sends no Origin), `hono/secure-headers`, 256 KB body limit.

## Backups (approved 2026-11-04)

- Format: one JSON file with every table (foreign-key order computed from the catalog), the migration list and a summary (row counts + account balances). Rows are serialised by Postgres (`json_agg`), so a backup costs almost no Worker CPU. Login sessions are never included.
- Daily: Cron Trigger at 01:00 UTC writes `backups/YYYY-MM-DD.json` to the R2 bucket `building-finance-backups` and deletes files older than 30 days. Manual: ADMIN downloads from the app (More → النسخ الاحتياطي), or `npm run db:backup`. Every backup is logged in `backup_runs`; the dashboard warns ADMINs after 7 days without one.
- Restore (`npm run db:restore -- --file x.json`): only into an EMPTY database. It applies the backup's migrations, loads everything in one transaction with user triggers disabled (FKs and CHECKs still apply; nullable FKs in a cycle are filled in a second pass), re-enables the triggers, verifies row counts and balances (rolls back on any mismatch), then applies newer migrations.

## Hosting — free tier plan

| Component | Service | Free tier (verify limits when setting up) | Notes |
|---|---|---|---|
| API | Cloudflare Workers (Free) | 100,000 requests/day, 10 ms CPU per request | Enough for one building. ⚠️ A login does a PBKDF2 hash, which may exceed the 10 ms CPU limit. Measure after the first deploy; if needed, lower `PBKDF2_ITERATIONS`. |
| DB connection | Cloudflare Hyperdrive | Included in the Workers plan | Connection pooling to Neon. |
| Database | Neon (Free) | ~0.5 GB storage, compute sleeps when idle | Thousands of times the data one building needs. The first request after idle takes ~0.5–1 s. |
| Attachments (Phase 2+) | Cloudflare R2 | 10 GB | |
| Backups | Workers Cron Trigger → Cloudflare R2 + manual download | Cron triggers and 10 GB R2 included | Neon's free plan keeps only a short restore window, so our own backup is required. R2 needs a card on file to enable, even on the free tier. |
| Web version | Cloudflare Pages | Free | `expo export --platform web` |
| Android build | EAS Build free tier, or a local build | Limited free cloud builds per month | |

### What is *not* free (store accounts)

| Channel | Cost | Free alternative |
|---|---|---|
| Google Play | $25, paid once | Share the **APK** directly (WhatsApp / download link). Users must allow "install unknown apps". |
| Apple App Store / installing on iPhones | $99 per year (Apple Developer Program) | No free way to install a native app on iPhones permanently. **Free option: the web version** on Cloudflare Pages. iPhone users open it in Safari and choose "Add to Home Screen". |

**Recommendation:** start with the Android APK + the web version (both free). Decide on store accounts later.

## Reports & PDF

- API `/reports/*` (dashboard, arrears, annual, treasury) is read-only and computed from the same sources as everything else (ledger, dues view, closures). A test checks that the treasury report's closing balance equals the live balance.
- The monthly report reuses the closing preview (live) or the closure snapshot (closed months).
- PDF: `expo-print` builds an Arabic RTL A4 document from HTML on the device and `expo-sharing` opens the share sheet (WhatsApp, email…). On web it opens the browser print dialog ("Save as PDF"). Free, no server work.

## UI building blocks (`apps/mobile/src/ui`)

- `components.tsx`: Screen, Card, Button (with icon), Field, `MoneyField` (accepts Arabic-Indic digits), StatCard, ProgressBar, Avatar, Segmented, Choices, KeyValue, ListRow, and the empty / error / loading states.
- `DateField.tsx`: the native date picker on devices and `<input type="date">` on web, both reading and writing `YYYY-MM-DD`.
- Navigation: 5 tabs (Home, Collections, Months, Residents, More) with Ionicons.

## Local development

See [README.md](README.md).
