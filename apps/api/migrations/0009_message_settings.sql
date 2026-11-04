-- WhatsApp monthly message settings (approved 2026-11-04).
-- One JSON document per building: greeting and per-recurring-expense display options.
-- These settings only affect the generated message text, never the accounting.

CREATE TABLE message_settings (
  building_id  UUID PRIMARY KEY REFERENCES buildings(id),
  config       JSONB NOT NULL,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by   UUID REFERENCES app_users(id)
);
