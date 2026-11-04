-- Expense lines as budgets + expenses paid by a resident (approved 2026-11-03)
--  * An expense's total is what residents owe (the budget). Actual spending is recorded in pieces;
--    spending above the budget is allowed (over-budget, paid by the building, residents' dues unchanged).
--  * A resident can pay an expense out of pocket ("on behalf"): the amount settles their oldest dues
--    (with a receipt); any excess becomes a RESIDENT CREDIT (money the building owes them), which is later
--    refunded in cash or applied to their dues. No cash passes through the treasury for the on-behalf part.

-- ---------------------------------------------------------------------------
-- Supplier spending may exceed the budget; a reversed expense still cannot keep payments.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION check_expense_paid(p_expense_id UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  e RECORD;
  paid NUMERIC(14,2);
BEGIN
  SELECT approval_status INTO e FROM monthly_expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT COALESCE(SUM(amount), 0) INTO paid FROM expense_payments WHERE expense_id = p_expense_id AND status = 'POSTED';
  IF e.approval_status <> 'APPROVED' AND paid > 0 THEN
    RAISE EXCEPTION 'expense % has supplier payments and must stay approved', p_expense_id
      USING ERRCODE = '23514', CONSTRAINT = 'expense_has_payments';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- expense_payments: who funded it
-- ---------------------------------------------------------------------------
ALTER TABLE expense_payments
  ADD COLUMN funding TEXT NOT NULL DEFAULT 'TREASURY' CHECK (funding IN ('TREASURY', 'RESIDENT')),
  ADD COLUMN paid_by_person_id UUID REFERENCES persons(id),
  ADD COLUMN resident_payment_id UUID REFERENCES payments(id),
  ADD COLUMN resident_credit_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (resident_credit_amount >= 0),
  ADD CONSTRAINT expense_payments_funding_chk CHECK (
    (funding = 'TREASURY' AND paid_by_person_id IS NULL AND resident_payment_id IS NULL AND resident_credit_amount = 0)
    OR (funding = 'RESIDENT' AND paid_by_person_id IS NOT NULL AND resident_credit_amount <= amount)
  );

-- Ledger OUT entries + the part funded by resident credit = amount.
CREATE OR REPLACE FUNCTION expense_paid_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  ledger_out NUMERIC(14,2);
BEGIN
  IF TG_TABLE_NAME = 'monthly_expenses' THEN
    PERFORM check_expense_paid(NEW.id);
  ELSE
    PERFORM check_expense_paid(NEW.expense_id);
    IF TG_OP = 'INSERT' THEN
      SELECT COALESCE(SUM(amount), 0) INTO ledger_out FROM treasury_transactions
       WHERE source_type = 'EXPENSE_PAYMENT' AND source_id = NEW.id AND direction = 'OUT' AND reverses_transaction_id IS NULL;
      IF ledger_out + NEW.resident_credit_amount <> NEW.amount THEN
        RAISE EXCEPTION 'expense payment %: ledger (%) + resident credit (%) <> amount (%)', NEW.id, ledger_out, NEW.resident_credit_amount, NEW.amount
          USING ERRCODE = '23514', CONSTRAINT = 'expense_payment_ledger_chk';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

-- ---------------------------------------------------------------------------
-- payments: kind and credit part
--   COLLECTION          money received in the treasury (ledger IN = total)
--   ON_BEHALF           resident paid an expense; allocated part has IN entries mirrored by the expense
--                       payment's OUT entries; the excess becomes resident credit (no ledger)
--   CREDIT_APPLICATION  resident credit used to pay dues (no ledger)
-- ---------------------------------------------------------------------------
ALTER TABLE payments
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'COLLECTION' CHECK (kind IN ('COLLECTION', 'ON_BEHALF', 'CREDIT_APPLICATION')),
  ADD COLUMN credit_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  ADD CONSTRAINT payments_kind_chk CHECK (
    (kind = 'COLLECTION' AND credit_amount = 0)
    OR (kind <> 'COLLECTION' AND extra_contribution_amount = 0)
  );

-- payments_guard: credit_amount may change through re-allocation, like the extra amount.
CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payments cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'REVERSED' THEN
    RAISE EXCEPTION 'a reversed payment cannot change' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - 'extra_contribution_amount' - 'credit_amount' - 'status' - 'reversed_at' - 'reversed_by' - 'reversal_reason')
     <> (to_jsonb(OLD) - 'extra_contribution_amount' - 'credit_amount' - 'status' - 'reversed_at' - 'reversed_by' - 'reversal_reason') THEN
    RAISE EXCEPTION 'payment details cannot change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION check_payment_balance(p_payment_id UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  p RECORD;
  alloc NUMERIC(14,2);
  ledger_in NUMERIC(14,2);
  expected_ledger NUMERIC(14,2);
BEGIN
  SELECT * INTO p FROM payments WHERE id = p_payment_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT COALESCE(SUM(amount), 0) INTO alloc FROM payment_allocations WHERE payment_id = p_payment_id AND status = 'ACTIVE';
  SELECT COALESCE(SUM(amount), 0) INTO ledger_in FROM treasury_transactions
   WHERE source_type = 'PAYMENT' AND source_id = p_payment_id AND direction = 'IN' AND reverses_transaction_id IS NULL;
  IF p.status = 'POSTED' AND alloc + p.extra_contribution_amount + p.credit_amount <> p.total_amount THEN
    RAISE EXCEPTION 'payment %: allocations (%) + extra (%) + credit (%) <> total (%)',
      p.id, alloc, p.extra_contribution_amount, p.credit_amount, p.total_amount
      USING ERRCODE = '23514', CONSTRAINT = 'payment_balance_chk';
  END IF;
  IF p.status = 'REVERSED' AND alloc <> 0 THEN
    RAISE EXCEPTION 'reversed payment % still has active allocations', p.id
      USING ERRCODE = '23514', CONSTRAINT = 'payment_balance_chk';
  END IF;
  -- Ledger IN entries are written once, at creation, and never change afterwards.
  expected_ledger := CASE p.kind WHEN 'COLLECTION' THEN p.total_amount ELSE NULL END;
  IF expected_ledger IS NOT NULL AND ledger_in <> expected_ledger THEN
    RAISE EXCEPTION 'payment %: ledger entries (%) <> total (%)', p.id, ledger_in, p.total_amount
      USING ERRCODE = '23514', CONSTRAINT = 'payment_ledger_chk';
  END IF;
  IF p.kind = 'CREDIT_APPLICATION' AND ledger_in <> 0 THEN
    RAISE EXCEPTION 'credit application % must not touch the treasury', p.id
      USING ERRCODE = '23514', CONSTRAINT = 'payment_ledger_chk';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Resident credit: money the building owes a resident (only from on-behalf excess).
-- Balance per person = SUM(IN) − SUM(OUT) ≥ 0. Append-only.
-- ---------------------------------------------------------------------------
CREATE TABLE resident_credit_entries (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id  UUID NOT NULL REFERENCES buildings(id),
  person_id    UUID NOT NULL REFERENCES persons(id),
  direction    TEXT NOT NULL CHECK (direction IN ('IN', 'OUT')),
  kind         TEXT NOT NULL CHECK (kind IN ('ON_BEHALF_EXCESS', 'REALLOCATION', 'REFUND', 'APPLIED_TO_DUES', 'REVERSAL')),
  amount       NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  source_id    UUID,
  description  TEXT NOT NULL,
  created_by   UUID REFERENCES app_users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX resident_credit_entries_person_idx ON resident_credit_entries (person_id, created_at);

CREATE TRIGGER resident_credit_entries_append_only
  BEFORE UPDATE OR DELETE ON resident_credit_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE VIEW v_resident_credit_balances AS
SELECT building_id, person_id,
       SUM(CASE WHEN direction = 'IN' THEN amount ELSE -amount END)::NUMERIC(12,2) AS balance
  FROM resident_credit_entries
 GROUP BY building_id, person_id;

CREATE OR REPLACE FUNCTION resident_credit_non_negative_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bal NUMERIC(14,2);
BEGIN
  SELECT balance INTO bal FROM v_resident_credit_balances WHERE person_id = NEW.person_id;
  IF bal < 0 THEN
    RAISE EXCEPTION 'resident credit of person % would be negative (%)', NEW.person_id, bal
      USING ERRCODE = '23514', CONSTRAINT = 'resident_credit_non_negative';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER resident_credit_non_negative AFTER INSERT ON resident_credit_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION resident_credit_non_negative_trg();

ALTER TABLE treasury_transactions DROP CONSTRAINT treasury_transactions_transaction_type_check;
ALTER TABLE treasury_transactions ADD CONSTRAINT treasury_transactions_transaction_type_check CHECK (transaction_type IN (
  'OPENING_BALANCE', 'DUES_CURRENT', 'DUES_ADVANCE', 'DUES_ARREARS', 'EXTRA_CONTRIBUTION',
  'EXPENSE_PAYMENT', 'MANUAL_DEPOSIT', 'MANUAL_WITHDRAWAL', 'TRANSFER', 'REALLOCATION',
  'SURPLUS_TRANSFER', 'DEFICIT_COVERAGE', 'REVERSAL', 'CREDIT_REFUND'));

ALTER TABLE treasury_transactions DROP CONSTRAINT treasury_transactions_source_type_check;
ALTER TABLE treasury_transactions ADD CONSTRAINT treasury_transactions_source_type_check CHECK (source_type IN
  ('PAYMENT', 'EXPENSE_PAYMENT', 'TRANSFER', 'MANUAL', 'OPENING', 'REALLOCATION', 'CLOSURE', 'CREDIT_REFUND'));
