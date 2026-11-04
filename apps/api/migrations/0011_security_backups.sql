-- Phase 7 — security & backups (approved 2026-11-04).

-- Login lockout: 5 wrong passwords in a row → locked for 15 minutes (values come from config).
-- Password change: access tokens issued before password_changed_at are rejected.
ALTER TABLE app_users
  ADD COLUMN failed_login_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  ADD COLUMN locked_until TIMESTAMPTZ,
  ADD COLUMN password_changed_at TIMESTAMPTZ;

-- Backups: the daily automatic one (Cloudflare R2) and manual downloads by an ADMIN.
CREATE TABLE backup_runs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         TEXT NOT NULL CHECK (kind IN ('AUTO', 'MANUAL')),
  storage_key  TEXT,
  size_bytes   INTEGER NOT NULL CHECK (size_bytes > 0),
  created_by   UUID REFERENCES app_users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX backup_runs_created_idx ON backup_runs (created_at DESC);
