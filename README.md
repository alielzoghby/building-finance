# Building Finance

Financial management for a single residential building: residents, apartments, expenses, dues, collections, treasury and monthly closing.

- Data model: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) · User flows: [USER_FLOWS.md](USER_FLOWS.md)
- Deployment: [DEPLOY.md](DEPLOY.md). The deploy URL is configured per environment (Workers for the API, Pages for the web build); no live hostname is stored in the repo.

## Requirements

- Node.js 22+
- No Docker or local Postgres needed (tests and local API use PGlite).

## Commands (from the repo root)

```bash
npm install          # install all workspaces
npm test             # unit + integration tests
npm run typecheck    # TypeScript in all workspaces

npm run api:local    # local API on http://localhost:8787 (data in apps/api/.data)
npm run mobile:start # Expo dev server (press w for web, or scan with Expo Go)
```

### First run (local)

1. `npm run api:local`
2. Create the building and the first admin once (the app has no sign-up screen by design).

   **Windows PowerShell** (in PowerShell, `curl` is not real curl):
   ```powershell
   $body = @{
     building = @{ name = "My Building" }   # first month = current month (or add systemStartDate = "YYYY-MM-01")
     admin    = @{ fullName = "Admin"; email = "you@example.com"; password = "choose-a-password" }
   } | ConvertTo-Json -Depth 5
   Invoke-RestMethod -Method Post -Uri http://localhost:8787/setup/bootstrap `
     -Headers @{ "X-Bootstrap-Token" = "local-bootstrap-token" } `
     -ContentType "application/json; charset=utf-8" `
     -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
   ```
   Then log in with that email and password.

   **bash / Git Bash:**
   ```bash
   curl -X POST http://localhost:8787/setup/bootstrap \
     -H "Content-Type: application/json" \
     -H "X-Bootstrap-Token: local-bootstrap-token" \
     --data-binary @bootstrap.json
   ```
   `bootstrap.json` (save as UTF-8):
   ```json
   {
     "building": { "name": "اسم العمارة" },
     "admin": { "fullName": "الاسم", "email": "you@example.com", "password": "at-least-8-chars" }
   }
   ```
3. Copy `apps/mobile/.env.example` to `apps/mobile/.env.local`. On a phone, set `EXPO_PUBLIC_API_URL` to your computer's LAN IP, e.g. `http://192.168.1.10:8787`.
4. `npm run mobile:start` and log in.

## Deploying (free tier) — summary

1. Create a Neon project and copy the **direct** connection string.
2. `DATABASE_URL=<neon url> npm run api:migrate`
3. `npx wrangler hyperdrive create building-finance-db --connection-string="<neon url>"`, then put the id in `apps/api/wrangler.jsonc`.
4. `npx wrangler secret put JWT_SECRET` (random, at least 32 characters) and `npx wrangler secret put BOOTSTRAP_TOKEN`.
5. `npm run deploy -w @bfm/api`, then call `/setup/bootstrap` once.
6. Set `EXPO_PUBLIC_API_URL` to the Worker URL and build the app.

## Project status

| Phase | Status |
|---|---|
| 1. Foundation: auth, users, roles, building, persons, apartments, assignments, audit, idempotency | ✅ Implemented and tested |
| 2. Expense engine: months, recurring templates, variable expenses, 3 allocation methods, rounding, approval snapshots | ✅ Implemented and tested |
| Setup mode, bulk apartments | ✅ Implemented and tested |
| 3. Accounting & dues: adjustments, opening balances, month dues, person statement | ✅ Implemented and tested |
| 4. Payments & treasury: collections (auto/manual, receipts), treasury ledger, overdraft approval, supplier payments, reversals, re-allocation | ✅ Implemented and tested |
| 5. Monthly closing: review, explicit surplus/deficit decision, immutable snapshot, late collection after close; budgets & resident-paid expenses | ✅ Implemented and tested |
| 6. Reports (dashboard, monthly, annual, treasury, arrears, PDF export) & UI redesign (5 tabs with icons, date picker, money field, quick actions) | ✅ Implemented and tested |
| 7. Security (login lockout, password change, CORS allowlist, secure headers), backups (daily R2 + manual download, verified restore) & free release (Workers, Pages, EAS APK) | ✅ Implemented and tested — deploy steps in [DEPLOY.md](DEPLOY.md) |
