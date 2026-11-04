-- Phase 1 — Foundation
-- Tables: buildings, app_users, user_sessions, persons, apartments, apartment_assignments,
--         audit_logs, idempotency_keys
-- See DATABASE_SCHEMA.md v1.1.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only (% is not allowed)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'P0001';
END;
$$;

-- ---------------------------------------------------------------------------
-- buildings
-- ---------------------------------------------------------------------------

CREATE TABLE buildings (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name               TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  address            TEXT,
  floors_count       INTEGER CHECK (floors_count IS NULL OR floors_count > 0),
  currency           CHAR(3) NOT NULL DEFAULT 'EGP',
  timezone           TEXT NOT NULL DEFAULT 'Africa/Cairo',
  system_start_date  DATE NOT NULL CHECK (extract(day FROM system_start_date) = 1),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ
);

CREATE TRIGGER buildings_updated_at BEFORE UPDATE ON buildings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- app_users / user_sessions
-- ---------------------------------------------------------------------------

CREATE TABLE app_users (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id    UUID NOT NULL REFERENCES buildings(id),
  full_name      TEXT NOT NULL CHECK (length(btrim(full_name)) > 0),
  email          TEXT NOT NULL CHECK (email = lower(btrim(email)) AND position('@' IN email) > 1),
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('ADMIN', 'ACCOUNTANT', 'VIEWER')),
  is_active      BOOLEAN NOT NULL DEFAULT true,
  last_login_at  TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ,
  created_by     UUID REFERENCES app_users(id)
);

CREATE UNIQUE INDEX app_users_email_uq ON app_users (email);
CREATE INDEX app_users_building_idx ON app_users (building_id);

CREATE TRIGGER app_users_updated_at BEFORE UPDATE ON app_users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_sessions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES app_users(id),
  refresh_token_hash  TEXT NOT NULL UNIQUE,
  expires_at          TIMESTAMPTZ NOT NULL,
  revoked_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX user_sessions_user_idx ON user_sessions (user_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- persons
-- ---------------------------------------------------------------------------

CREATE TABLE persons (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id  UUID NOT NULL REFERENCES buildings(id),
  full_name    TEXT NOT NULL CHECK (length(btrim(full_name)) > 0),
  phone        TEXT,
  notes        TEXT,
  status       TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ,
  created_by   UUID REFERENCES app_users(id)
);

CREATE INDEX persons_building_idx ON persons (building_id, status);

CREATE TRIGGER persons_updated_at BEFORE UPDATE ON persons
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- apartments
-- ---------------------------------------------------------------------------

CREATE TABLE apartments (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id       UUID NOT NULL REFERENCES buildings(id),
  apartment_number  TEXT NOT NULL CHECK (length(btrim(apartment_number)) > 0),
  floor_number      INTEGER NOT NULL,
  sort_order        INTEGER NOT NULL CHECK (sort_order >= 0),
  status            TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ,
  created_by        UUID REFERENCES app_users(id),
  CONSTRAINT apartments_number_uq UNIQUE (building_id, apartment_number)
);

CREATE TRIGGER apartments_updated_at BEFORE UPDATE ON apartments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- apartment_assignments
-- valid_from / valid_to are inclusive. valid_to NULL = open-ended.
-- ---------------------------------------------------------------------------

CREATE TABLE apartment_assignments (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  apartment_id  UUID NOT NULL REFERENCES apartments(id),
  person_id     UUID NOT NULL REFERENCES persons(id),
  valid_from    DATE NOT NULL,
  valid_to      DATE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ,
  created_by    UUID REFERENCES app_users(id),
  CONSTRAINT apartment_assignments_dates_chk
    CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT apartment_assignments_no_overlap
    EXCLUDE USING gist (
      apartment_id WITH =,
      daterange(valid_from, valid_to, '[]') WITH &&
    )
);

CREATE INDEX apartment_assignments_person_idx ON apartment_assignments (person_id, valid_from);

CREATE TRIGGER apartment_assignments_updated_at BEFORE UPDATE ON apartment_assignments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Assignments are history: never deleted; only valid_to may change (closing an open assignment).
CREATE OR REPLACE FUNCTION apartment_assignments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'apartment assignments cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.apartment_id <> OLD.apartment_id
     OR NEW.person_id <> OLD.person_id
     OR NEW.valid_from <> OLD.valid_from THEN
    RAISE EXCEPTION 'only valid_to of an assignment can be changed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER apartment_assignments_guard_trg
  BEFORE UPDATE OR DELETE ON apartment_assignments
  FOR EACH ROW EXECUTE FUNCTION apartment_assignments_guard();

-- ---------------------------------------------------------------------------
-- audit_logs (append-only)
-- ---------------------------------------------------------------------------

CREATE TABLE audit_logs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id  UUID NOT NULL REFERENCES buildings(id),
  user_id      UUID REFERENCES app_users(id),
  entity_type  TEXT NOT NULL,
  entity_id    UUID NOT NULL,
  action       TEXT NOT NULL CHECK (action IN
                 ('CREATE', 'UPDATE', 'APPROVE', 'REVERSE', 'CLOSE', 'LOGIN', 'STATUS_CHANGE')),
  old_values   JSONB,
  new_values   JSONB,
  reason       TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX audit_logs_building_idx ON audit_logs (building_id, created_at DESC);

CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- idempotency_keys
-- ---------------------------------------------------------------------------

CREATE TABLE idempotency_keys (
  user_id          UUID NOT NULL REFERENCES app_users(id),
  key              TEXT NOT NULL CHECK (length(key) BETWEEN 8 AND 100),
  operation        TEXT NOT NULL,
  request_hash     TEXT NOT NULL,
  response_status  INTEGER,
  response_body    JSONB,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
