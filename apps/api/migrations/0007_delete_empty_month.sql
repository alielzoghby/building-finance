-- Deleting an empty month (approved 2026-11-03)
-- The latest REGULAR month can be deleted when it holds no financial data (only DRAFT / CANCELLED
-- expenses). The service opens the exception for one month id inside its transaction with
--   SELECT set_config('app.delete_month_id', '<id>', true)
-- Anything financial that references the month (payment allocations, adjustments, ledger entries)
-- still blocks the delete through its foreign key.

CREATE OR REPLACE FUNCTION month_delete_allowed(p_month_id UUID) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT current_setting('app.delete_month_id', true) = p_month_id::text;
$$;

CREATE OR REPLACE FUNCTION accounting_months_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.period_type = 'REGULAR' AND OLD.status <> 'CLOSED' AND month_delete_allowed(OLD.id) THEN
      RETURN OLD;
    END IF;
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

CREATE OR REPLACE FUNCTION monthly_expenses_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  m_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only drafts/cancelled expenses of a month being deleted.
    IF OLD.approval_status IN ('DRAFT', 'CANCELLED') AND month_delete_allowed(OLD.accounting_month_id) THEN
      RETURN OLD;
    END IF;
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
