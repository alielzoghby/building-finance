-- Phase 3 — Accounting & dues
-- due_adjustments, the OPENING period, and the v_person_monthly_dues view.
-- Rules (BRD v1.1 §5, §7 Opening Period; approved 2026-11-03):
--  * Total Due = approved expense allocations + posted adjustments (signed); it can never be negative.
--  * Adjustments are never deleted. A reversal marks the row REVERSED (ADMIN, with a reason).
--  * Regular-month adjustments only while the month is OPEN or ACTIVE.
--  * OPENING adjustments (previous arrears) live only in the building's OPENING period and can be
--    posted at any time; each change is a new row (the opening balance = sum of the rows).

-- ---------------------------------------------------------------------------
-- The OPENING period may move together with the system start month (only while no regular month exists).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION accounting_months_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'accounting months cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'CLOSED' AND NEW.status <> 'CLOSED' THEN
    RAISE EXCEPTION 'a closed month cannot be reopened' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.building_id <> OLD.building_id OR NEW.period_type <> OLD.period_type THEN
    RAISE EXCEPTION 'month identity cannot change' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.year <> OLD.year OR NEW.month <> OLD.month) THEN
    IF OLD.period_type <> 'OPENING' OR EXISTS (
      SELECT 1 FROM accounting_months WHERE building_id = OLD.building_id AND period_type = 'REGULAR'
    ) THEN
      RAISE EXCEPTION 'month identity cannot change' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- due_adjustments
-- ---------------------------------------------------------------------------
CREATE TABLE due_adjustments (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id            UUID NOT NULL REFERENCES persons(id),
  accounting_month_id  UUID NOT NULL REFERENCES accounting_months(id),
  reference_month_id   UUID REFERENCES accounting_months(id),
  kind                 TEXT NOT NULL CHECK (kind IN ('OPENING', 'CORRECTION', 'OTHER')),
  amount               NUMERIC(12,2) NOT NULL CHECK (amount <> 0),
  reason               TEXT NOT NULL CHECK (length(btrim(reason)) >= 3),
  status               TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'REVERSED')),
  reversed_at          TIMESTAMPTZ,
  reversed_by          UUID REFERENCES app_users(id),
  reversal_reason      TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by           UUID REFERENCES app_users(id),
  CONSTRAINT due_adjustments_reversal_chk CHECK (
    status = 'POSTED' OR (reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND reversal_reason IS NOT NULL)
  )
);

CREATE INDEX due_adjustments_person_month_idx ON due_adjustments (person_id, accounting_month_id);
CREATE INDEX due_adjustments_month_idx ON due_adjustments (accounting_month_id);

CREATE OR REPLACE FUNCTION due_adjustments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  m RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'due adjustments cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  SELECT status, period_type, building_id INTO m FROM accounting_months WHERE id = NEW.accounting_month_id;

  -- OPENING rows live only in the OPENING period, and the OPENING period holds only OPENING rows.
  IF (NEW.kind = 'OPENING') <> (m.period_type = 'OPENING') THEN
    RAISE EXCEPTION 'OPENING adjustments belong to the opening period only' USING ERRCODE = '23514',
      CONSTRAINT = 'due_adjustments_opening_chk';
  END IF;
  IF m.period_type = 'REGULAR' AND m.status NOT IN ('OPEN', 'ACTIVE') THEN
    RAISE EXCEPTION 'month is % — adjustments cannot change', m.status USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM persons WHERE id = NEW.person_id AND building_id = m.building_id) THEN
    RAISE EXCEPTION 'person and month belong to different buildings' USING ERRCODE = 'P0001';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Only POSTED → REVERSED with its reversal fields.
    IF OLD.status <> 'POSTED' OR NEW.status <> 'REVERSED'
       OR (to_jsonb(NEW) - 'status' - 'reversed_at' - 'reversed_by' - 'reversal_reason')
          <> (to_jsonb(OLD) - 'status' - 'reversed_at' - 'reversed_by' - 'reversal_reason') THEN
      RAISE EXCEPTION 'a due adjustment can only be reversed' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER due_adjustments_guard_trg
  BEFORE INSERT OR UPDATE OR DELETE ON due_adjustments
  FOR EACH ROW EXECUTE FUNCTION due_adjustments_guard();

-- ---------------------------------------------------------------------------
-- Dues view (paid_amount comes from payment allocations in Phase 4)
-- ---------------------------------------------------------------------------
CREATE VIEW v_person_monthly_dues AS
WITH expense_part AS (
  SELECT al.person_id, me.accounting_month_id, SUM(al.allocated_amount) AS amount
    FROM expense_allocations al
    JOIN monthly_expenses me ON me.id = al.expense_id
   WHERE me.approval_status = 'APPROVED'
   GROUP BY al.person_id, me.accounting_month_id
),
adjustment_part AS (
  SELECT person_id, accounting_month_id, SUM(amount) AS amount
    FROM due_adjustments
   WHERE status = 'POSTED'
   GROUP BY person_id, accounting_month_id
),
keys AS (
  SELECT person_id, accounting_month_id FROM expense_part
  UNION
  SELECT person_id, accounting_month_id FROM adjustment_part
)
SELECT
  k.person_id,
  k.accounting_month_id,
  COALESCE(e.amount, 0)::NUMERIC(12,2) AS expense_amount,
  COALESCE(a.amount, 0)::NUMERIC(12,2) AS adjustment_amount,
  (COALESCE(e.amount, 0) + COALESCE(a.amount, 0))::NUMERIC(12,2) AS total_due,
  0::NUMERIC(12,2) AS paid_amount,
  (COALESCE(e.amount, 0) + COALESCE(a.amount, 0))::NUMERIC(12,2) AS remaining_amount
FROM keys k
LEFT JOIN expense_part e ON e.person_id = k.person_id AND e.accounting_month_id = k.accounting_month_id
LEFT JOIN adjustment_part a ON a.person_id = k.person_id AND a.accounting_month_id = k.accounting_month_id;

-- ---------------------------------------------------------------------------
-- A person's total due for a month can never be negative (no resident credit balance).
-- Checked at commit after adjustments, expense status changes and allocation rewrites.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION check_person_month_due(p_person_id UUID, p_month_id UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  due NUMERIC(14,2);
BEGIN
  SELECT total_due INTO due FROM v_person_monthly_dues
   WHERE person_id = p_person_id AND accounting_month_id = p_month_id;
  IF due IS NOT NULL AND due < 0 THEN
    RAISE EXCEPTION 'total due for person % in month % would be negative (%)', p_person_id, p_month_id, due
      USING ERRCODE = '23514', CONSTRAINT = 'person_month_due_non_negative';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION person_month_due_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r RECORD;
BEGIN
  IF TG_TABLE_NAME = 'due_adjustments' THEN
    PERFORM check_person_month_due(NEW.person_id, NEW.accounting_month_id);
  ELSIF TG_TABLE_NAME = 'expense_allocations' THEN
    PERFORM check_person_month_due(OLD.person_id, (SELECT accounting_month_id FROM monthly_expenses WHERE id = OLD.expense_id));
  ELSE -- monthly_expenses
    FOR r IN SELECT DISTINCT person_id FROM expense_allocations WHERE expense_id = NEW.id LOOP
      PERFORM check_person_month_due(r.person_id, NEW.accounting_month_id);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER due_adjustments_non_negative
  AFTER INSERT OR UPDATE ON due_adjustments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION person_month_due_trg();

CREATE CONSTRAINT TRIGGER monthly_expenses_non_negative
  AFTER UPDATE ON monthly_expenses
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION person_month_due_trg();

CREATE CONSTRAINT TRIGGER expense_allocations_non_negative
  AFTER DELETE ON expense_allocations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION person_month_due_trg();
