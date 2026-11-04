-- Phase 5 — Monthly closing (BRD v1.1 §7, §9; USER_FLOWS §9)
-- monthly_closures: one immutable snapshot per closed month, with the admin's surplus/deficit decisions.
-- monthly_closure_person_snapshots: each person's dues for the month at closing time.

CREATE TABLE monthly_closures (
  id                            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accounting_month_id           UUID NOT NULL UNIQUE REFERENCES accounting_months(id),
  operating_opening_balance     NUMERIC(12,2) NOT NULL,
  operating_closing_balance     NUMERIC(12,2) NOT NULL,
  reserve_opening_balance       NUMERIC(12,2) NOT NULL,
  reserve_closing_balance       NUMERIC(12,2) NOT NULL,
  total_expenses_approved       NUMERIC(12,2) NOT NULL,
  total_expenses_spent          NUMERIC(12,2) NOT NULL,
  budget_savings                NUMERIC(12,2) NOT NULL CHECK (budget_savings >= 0),
  over_budget                   NUMERIC(12,2) NOT NULL CHECK (over_budget >= 0),
  total_dues                    NUMERIC(12,2) NOT NULL,
  current_month_collections     NUMERIC(12,2) NOT NULL,
  arrears_collections           NUMERIC(12,2) NOT NULL,
  extra_contributions           NUMERIC(12,2) NOT NULL,
  outstanding_resident_dues     NUMERIC(12,2) NOT NULL,
  surplus_amount                NUMERIC(12,2) NOT NULL CHECK (surplus_amount >= 0),
  surplus_transferred_amount    NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (surplus_transferred_amount >= 0),
  surplus_transfer_group_id     UUID,
  deficit_amount                NUMERIC(12,2) NOT NULL CHECK (deficit_amount >= 0),
  deficit_covered_amount        NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (deficit_covered_amount >= 0),
  deficit_transfer_group_id     UUID,
  surplus_decision              TEXT NOT NULL CHECK (surplus_decision IN ('APPROVED', 'PARTIAL', 'REJECTED', 'NOT_APPLICABLE')),
  deficit_decision              TEXT NOT NULL CHECK (deficit_decision IN ('COVERED', 'PARTIAL', 'NOT_COVERED', 'NOT_APPLICABLE')),
  notes                         TEXT,
  closed_by                     UUID NOT NULL REFERENCES app_users(id),
  closed_at                     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT monthly_closures_surplus_chk CHECK (surplus_transferred_amount <= surplus_amount),
  CONSTRAINT monthly_closures_deficit_chk CHECK (deficit_covered_amount <= deficit_amount),
  CONSTRAINT monthly_closures_one_side_chk CHECK (surplus_amount = 0 OR deficit_amount = 0)
);

CREATE TRIGGER monthly_closures_append_only
  BEFORE UPDATE OR DELETE ON monthly_closures
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE monthly_closure_person_snapshots (
  closure_id        UUID NOT NULL REFERENCES monthly_closures(id),
  person_id         UUID NOT NULL REFERENCES persons(id),
  total_due         NUMERIC(12,2) NOT NULL,
  paid_amount       NUMERIC(12,2) NOT NULL,
  remaining_amount  NUMERIC(12,2) NOT NULL,
  PRIMARY KEY (closure_id, person_id)
);

CREATE TRIGGER monthly_closure_person_snapshots_append_only
  BEFORE UPDATE OR DELETE ON monthly_closure_person_snapshots
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- A month becomes CLOSED only together with its closure snapshot (checked at commit).
CREATE OR REPLACE FUNCTION closed_month_has_closure_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'CLOSED' AND NOT EXISTS (SELECT 1 FROM monthly_closures WHERE accounting_month_id = NEW.id) THEN
    RAISE EXCEPTION 'month % is CLOSED without a closure snapshot', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'closed_month_has_closure';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER accounting_months_closed_has_closure
  AFTER UPDATE ON accounting_months
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION closed_month_has_closure_trg();
