-- Phase 2 — Expense engine
-- Tables: accounting_months, expense_templates (+ participants, apartment rates),
--         monthly_expenses, expense_participants, expense_apartment_rates, expense_allocations
-- See DATABASE_SCHEMA.md v1.1.

-- ---------------------------------------------------------------------------
-- accounting_months
-- ---------------------------------------------------------------------------

CREATE TABLE accounting_months (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id   UUID NOT NULL REFERENCES buildings(id),
  period_type   TEXT NOT NULL DEFAULT 'REGULAR' CHECK (period_type IN ('OPENING', 'REGULAR')),
  year          INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month         INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  status        TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACTIVE', 'READY', 'CLOSED')),
  opened_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at  TIMESTAMPTZ,
  ready_at      TIMESTAMPTZ,
  closed_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by    UUID REFERENCES app_users(id),
  CONSTRAINT accounting_months_period_uq UNIQUE (building_id, year, month)
);

CREATE UNIQUE INDEX accounting_months_one_opening_uq
  ON accounting_months (building_id) WHERE period_type = 'OPENING';

-- A CLOSED month never changes status again (closing itself is Phase 5).
CREATE OR REPLACE FUNCTION accounting_months_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'accounting months cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'CLOSED' AND NEW.status <> 'CLOSED' THEN
    RAISE EXCEPTION 'a closed month cannot be reopened' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.building_id <> OLD.building_id OR NEW.year <> OLD.year OR NEW.month <> OLD.month
     OR NEW.period_type <> OLD.period_type THEN
    RAISE EXCEPTION 'month identity cannot change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounting_months_guard_trg
  BEFORE UPDATE OR DELETE ON accounting_months
  FOR EACH ROW EXECUTE FUNCTION accounting_months_guard();

-- ---------------------------------------------------------------------------
-- expense_templates
-- ---------------------------------------------------------------------------

CREATE TABLE expense_templates (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id        UUID NOT NULL REFERENCES buildings(id),
  name               TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  description        TEXT,
  supplier_name      TEXT,
  allocation_method  TEXT NOT NULL CHECK (allocation_method IN
                       ('EQUAL_PER_APARTMENT', 'PER_APARTMENT_RATE', 'CUSTOM_PER_APARTMENT')),
  default_amount     NUMERIC(12,2) CHECK (default_amount IS NULL OR default_amount > 0),
  uniform_rate       NUMERIC(12,2) CHECK (uniform_rate IS NULL OR uniform_rate > 0),
  is_active          BOOLEAN NOT NULL DEFAULT true,
  valid_from         DATE NOT NULL,
  valid_to           DATE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ,
  created_by         UUID REFERENCES app_users(id),
  CONSTRAINT expense_templates_dates_chk CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT expense_templates_method_chk CHECK (
    (allocation_method <> 'EQUAL_PER_APARTMENT' OR default_amount IS NOT NULL)
    AND (allocation_method <> 'PER_APARTMENT_RATE' OR uniform_rate IS NOT NULL)
  )
);

CREATE INDEX expense_templates_building_idx ON expense_templates (building_id, is_active);

CREATE TRIGGER expense_templates_updated_at BEFORE UPDATE ON expense_templates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE expense_template_participants (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id  UUID NOT NULL REFERENCES expense_templates(id),
  person_id    UUID NOT NULL REFERENCES persons(id),
  CONSTRAINT expense_template_participants_uq UNIQUE (template_id, person_id)
);

CREATE TABLE expense_template_apartment_rates (
  template_id   UUID NOT NULL REFERENCES expense_templates(id),
  apartment_id  UUID NOT NULL REFERENCES apartments(id),
  rate          NUMERIC(12,2) NOT NULL CHECK (rate >= 0),
  PRIMARY KEY (template_id, apartment_id)
);

-- ---------------------------------------------------------------------------
-- monthly_expenses
-- ---------------------------------------------------------------------------

CREATE TABLE monthly_expenses (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_month_id  UUID NOT NULL REFERENCES accounting_months(id),
  template_id          UUID REFERENCES expense_templates(id),
  name                 TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  description          TEXT,
  supplier_name        TEXT,
  expense_type         TEXT NOT NULL CHECK (expense_type IN ('RECURRING', 'VARIABLE')),
  allocation_method    TEXT NOT NULL CHECK (allocation_method IN
                         ('EQUAL_PER_APARTMENT', 'PER_APARTMENT_RATE', 'CUSTOM_PER_APARTMENT')),
  total_amount         NUMERIC(12,2) NOT NULL CHECK (total_amount >= 0),
  uniform_rate         NUMERIC(12,2) CHECK (uniform_rate IS NULL OR uniform_rate > 0),
  expense_date         DATE NOT NULL,
  approval_status      TEXT NOT NULL DEFAULT 'DRAFT'
                         CHECK (approval_status IN ('DRAFT', 'APPROVED', 'CANCELLED', 'REVERSED')),
  payment_status       TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID', 'PARTIAL', 'PAID')),
  approved_at          TIMESTAMPTZ,
  approved_by          UUID REFERENCES app_users(id),
  reversed_at          TIMESTAMPTZ,
  reversed_by          UUID REFERENCES app_users(id),
  reversal_reason      TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ,
  created_by           UUID REFERENCES app_users(id),
  CONSTRAINT monthly_expenses_type_chk CHECK ((expense_type = 'RECURRING') = (template_id IS NOT NULL)),
  CONSTRAINT monthly_expenses_approved_total_chk CHECK (approval_status IN ('DRAFT', 'CANCELLED') OR total_amount > 0),
  CONSTRAINT monthly_expenses_approved_fields_chk CHECK (
    approval_status IN ('DRAFT', 'CANCELLED') OR (approved_at IS NOT NULL AND approved_by IS NOT NULL)
  ),
  CONSTRAINT monthly_expenses_rate_chk CHECK (allocation_method <> 'PER_APARTMENT_RATE' OR uniform_rate IS NOT NULL),
  CONSTRAINT monthly_expenses_reversal_chk CHECK (
    approval_status NOT IN ('CANCELLED', 'REVERSED')
    OR (reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND reversal_reason IS NOT NULL)
  )
);

-- A recurring template is generated at most once per month (BRD §4.1 rule 6).
CREATE UNIQUE INDEX monthly_expenses_template_month_uq
  ON monthly_expenses (accounting_month_id, template_id) WHERE template_id IS NOT NULL;
CREATE INDEX monthly_expenses_month_idx ON monthly_expenses (accounting_month_id, approval_status);

CREATE TRIGGER monthly_expenses_updated_at BEFORE UPDATE ON monthly_expenses
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE expense_participants (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id         UUID NOT NULL REFERENCES monthly_expenses(id),
  person_id          UUID NOT NULL REFERENCES persons(id),
  apartment_count    INTEGER CHECK (apartment_count IS NULL OR apartment_count >= 0),
  allocation_amount  NUMERIC(12,2) CHECK (allocation_amount IS NULL OR allocation_amount >= 0),
  CONSTRAINT expense_participants_uq UNIQUE (expense_id, person_id)
);

CREATE TABLE expense_apartment_rates (
  expense_id    UUID NOT NULL REFERENCES monthly_expenses(id),
  apartment_id  UUID NOT NULL REFERENCES apartments(id),
  rate          NUMERIC(12,2) NOT NULL CHECK (rate >= 0),
  PRIMARY KEY (expense_id, apartment_id)
);

CREATE TABLE expense_allocations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id        UUID NOT NULL REFERENCES monthly_expenses(id),
  person_id         UUID NOT NULL REFERENCES persons(id),
  apartment_id      UUID NOT NULL REFERENCES apartments(id),
  unit_rate         NUMERIC(12,2) CHECK (unit_rate IS NULL OR unit_rate >= 0),
  allocated_amount  NUMERIC(12,2) NOT NULL CHECK (allocated_amount >= 0),
  CONSTRAINT expense_allocations_uq UNIQUE (expense_id, apartment_id)
);

CREATE INDEX expense_allocations_person_idx ON expense_allocations (person_id, expense_id);

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- Monthly expenses are never deleted. In READY or CLOSED months their definition is frozen;
-- only payment_status may still change (supplier payments, Phase 4).
CREATE OR REPLACE FUNCTION monthly_expenses_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  m_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'monthly expenses cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  SELECT status INTO m_status FROM accounting_months
   WHERE id = CASE WHEN TG_OP = 'INSERT' THEN NEW.accounting_month_id ELSE OLD.accounting_month_id END;
  IF m_status IN ('READY', 'CLOSED') THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'month is % — expenses cannot be added', m_status USING ERRCODE = 'P0001';
    END IF;
    IF (to_jsonb(NEW) - 'payment_status' - 'updated_at') <> (to_jsonb(OLD) - 'payment_status' - 'updated_at') THEN
      RAISE EXCEPTION 'month is % — expense cannot be changed', m_status USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.accounting_month_id <> OLD.accounting_month_id THEN
    RAISE EXCEPTION 'expense month cannot change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER monthly_expenses_guard_trg
  BEFORE INSERT OR UPDATE OR DELETE ON monthly_expenses
  FOR EACH ROW EXECUTE FUNCTION monthly_expenses_guard();

-- Snapshot/input rows of an expense can change only while its month is OPEN or ACTIVE.
CREATE OR REPLACE FUNCTION expense_children_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  m_status TEXT;
  e_id UUID;
BEGIN
  e_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.expense_id ELSE NEW.expense_id END;
  SELECT am.status INTO m_status
    FROM monthly_expenses me JOIN accounting_months am ON am.id = me.accounting_month_id
   WHERE me.id = e_id;
  IF m_status IN ('READY', 'CLOSED') THEN
    RAISE EXCEPTION 'month is % — % cannot be changed', m_status, TG_TABLE_NAME USING ERRCODE = 'P0001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER expense_participants_guard_trg
  BEFORE INSERT OR UPDATE OR DELETE ON expense_participants
  FOR EACH ROW EXECUTE FUNCTION expense_children_guard();
CREATE TRIGGER expense_apartment_rates_guard_trg
  BEFORE INSERT OR UPDATE OR DELETE ON expense_apartment_rates
  FOR EACH ROW EXECUTE FUNCTION expense_children_guard();
CREATE TRIGGER expense_allocations_guard_trg
  BEFORE INSERT OR UPDATE OR DELETE ON expense_allocations
  FOR EACH ROW EXECUTE FUNCTION expense_children_guard();

-- At commit time: an APPROVED or REVERSED expense has allocations that sum exactly to its total,
-- and a DRAFT or CANCELLED expense has none (DATABASE_SCHEMA §5 rule 2).
CREATE OR REPLACE FUNCTION check_expense_allocation_total(p_expense_id UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  e RECORD;
  alloc_sum NUMERIC(14,2);
  alloc_count INTEGER;
BEGIN
  SELECT approval_status, total_amount INTO e FROM monthly_expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT COALESCE(SUM(allocated_amount), 0), COUNT(*) INTO alloc_sum, alloc_count
    FROM expense_allocations WHERE expense_id = p_expense_id;
  IF e.approval_status IN ('APPROVED', 'REVERSED') THEN
    IF alloc_count = 0 OR alloc_sum <> e.total_amount THEN
      RAISE EXCEPTION 'expense % allocations (%) do not equal its total (%)', p_expense_id, alloc_sum, e.total_amount
        USING ERRCODE = '23514', CONSTRAINT = 'expense_allocations_sum_chk';
    END IF;
  ELSIF alloc_count > 0 THEN
    RAISE EXCEPTION 'expense % is % and must not have allocations', p_expense_id, e.approval_status
      USING ERRCODE = '23514', CONSTRAINT = 'expense_allocations_sum_chk';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION expense_allocation_sum_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'monthly_expenses' THEN
    PERFORM check_expense_allocation_total(NEW.id);
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM check_expense_allocation_total(OLD.expense_id);
  ELSE
    PERFORM check_expense_allocation_total(NEW.expense_id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER monthly_expenses_alloc_sum
  AFTER INSERT OR UPDATE ON monthly_expenses
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION expense_allocation_sum_trg();

CREATE CONSTRAINT TRIGGER expense_allocations_alloc_sum
  AFTER INSERT OR UPDATE OR DELETE ON expense_allocations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION expense_allocation_sum_trg();
