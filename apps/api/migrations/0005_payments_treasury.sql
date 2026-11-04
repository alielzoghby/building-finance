-- Phase 4 — Payments & treasury
-- financial_accounts, treasury_transactions (append-only ledger), overdraft_approvals, receipt_counters,
-- payments, payment_allocations, expense_payments, v_account_balances; dues view gains paid_amount.
-- See DATABASE_SCHEMA.md v1.1 and BRD v1.1 §6–§8.

-- ---------------------------------------------------------------------------
-- financial_accounts
-- ---------------------------------------------------------------------------
CREATE TABLE financial_accounts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id   UUID NOT NULL REFERENCES buildings(id),
  account_type  TEXT NOT NULL CHECK (account_type IN ('OPERATING', 'RESERVE')),
  name          TEXT NOT NULL,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT financial_accounts_type_uq UNIQUE (building_id, account_type)
);

INSERT INTO financial_accounts (building_id, account_type, name)
SELECT id, 'OPERATING', 'الرصيد التشغيلي' FROM buildings
UNION ALL
SELECT id, 'RESERVE', 'الحصالة الاحتياطية' FROM buildings;

-- ---------------------------------------------------------------------------
-- overdraft_approvals
-- ---------------------------------------------------------------------------
CREATE TABLE overdraft_approvals (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES financial_accounts(id),
  resulting_balance  NUMERIC(12,2) NOT NULL CHECK (resulting_balance < 0),
  reason             TEXT NOT NULL CHECK (length(btrim(reason)) >= 3),
  approved_by        UUID NOT NULL REFERENCES app_users(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER overdraft_approvals_append_only
  BEFORE UPDATE OR DELETE ON overdraft_approvals
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- treasury_transactions — append-only ledger. Balance = SUM(IN) − SUM(OUT).
-- ---------------------------------------------------------------------------
CREATE TABLE treasury_transactions (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id               UUID NOT NULL REFERENCES financial_accounts(id),
  accounting_month_id      UUID REFERENCES accounting_months(id),
  due_month_id             UUID REFERENCES accounting_months(id),
  transaction_type         TEXT NOT NULL CHECK (transaction_type IN (
                             'OPENING_BALANCE', 'DUES_CURRENT', 'DUES_ADVANCE', 'DUES_ARREARS', 'EXTRA_CONTRIBUTION',
                             'EXPENSE_PAYMENT', 'MANUAL_DEPOSIT', 'MANUAL_WITHDRAWAL', 'TRANSFER', 'REALLOCATION',
                             'SURPLUS_TRANSFER', 'DEFICIT_COVERAGE', 'REVERSAL')),
  direction                TEXT NOT NULL CHECK (direction IN ('IN', 'OUT')),
  amount                   NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  source_type              TEXT NOT NULL CHECK (source_type IN
                             ('PAYMENT', 'EXPENSE_PAYMENT', 'TRANSFER', 'MANUAL', 'OPENING', 'REALLOCATION', 'CLOSURE')),
  source_id                UUID,
  transfer_group_id        UUID,
  reverses_transaction_id  UUID UNIQUE REFERENCES treasury_transactions(id),
  overdraft_approval_id    UUID REFERENCES overdraft_approvals(id),
  description              TEXT NOT NULL CHECK (length(btrim(description)) > 0),
  occurred_at              TIMESTAMPTZ NOT NULL,
  created_by               UUID REFERENCES app_users(id),
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT treasury_reversal_type_chk CHECK ((reverses_transaction_id IS NULL) = (transaction_type <> 'REVERSAL'))
);

CREATE INDEX treasury_transactions_account_idx ON treasury_transactions (account_id, occurred_at);
CREATE INDEX treasury_transactions_source_idx ON treasury_transactions (source_type, source_id);
CREATE INDEX treasury_transactions_group_idx ON treasury_transactions (transfer_group_id) WHERE transfer_group_id IS NOT NULL;

CREATE TRIGGER treasury_transactions_append_only
  BEFORE UPDATE OR DELETE ON treasury_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- A reversal compensates exactly one entry: same account, same amount, opposite direction.
CREATE OR REPLACE FUNCTION treasury_reversal_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  o RECORD;
BEGIN
  IF NEW.reverses_transaction_id IS NOT NULL THEN
    SELECT * INTO o FROM treasury_transactions WHERE id = NEW.reverses_transaction_id;
    IF o.reverses_transaction_id IS NOT NULL THEN
      RAISE EXCEPTION 'a reversal cannot be reversed' USING ERRCODE = 'P0001';
    END IF;
    IF o.account_id <> NEW.account_id OR o.amount <> NEW.amount OR o.direction = NEW.direction THEN
      RAISE EXCEPTION 'reversal must mirror the original entry' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER treasury_reversal_guard_trg
  BEFORE INSERT ON treasury_transactions
  FOR EACH ROW EXECUTE FUNCTION treasury_reversal_guard();

-- Transfers: exactly two entries per group, one OUT and one IN, same amount, two different accounts.
CREATE OR REPLACE FUNCTION treasury_transfer_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  g RECORD;
BEGIN
  IF NEW.transfer_group_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT count(*) AS n,
         count(*) FILTER (WHERE direction = 'IN') AS n_in,
         count(DISTINCT amount) AS amounts,
         count(DISTINCT account_id) AS accounts
    INTO g FROM treasury_transactions WHERE transfer_group_id = NEW.transfer_group_id;
  IF g.n <> 2 OR g.n_in <> 1 OR g.amounts <> 1 OR g.accounts <> 2 THEN
    RAISE EXCEPTION 'transfer group % must have one OUT and one IN of the same amount on two accounts', NEW.transfer_group_id
      USING ERRCODE = '23514', CONSTRAINT = 'treasury_transfer_pair_chk';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER treasury_transfer_pair
  AFTER INSERT ON treasury_transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION treasury_transfer_check();

CREATE VIEW v_account_balances AS
SELECT
  a.id AS account_id,
  a.building_id,
  a.account_type,
  a.name,
  COALESCE(SUM(CASE WHEN t.direction = 'IN' THEN t.amount ELSE -t.amount END), 0)::NUMERIC(12,2) AS balance
FROM financial_accounts a
LEFT JOIN treasury_transactions t ON t.account_id = a.id
GROUP BY a.id, a.building_id, a.account_type, a.name;

-- ---------------------------------------------------------------------------
-- receipt_counters — gapless receipt numbers per building and year
-- ---------------------------------------------------------------------------
CREATE TABLE receipt_counters (
  building_id  UUID NOT NULL REFERENCES buildings(id),
  year         INTEGER NOT NULL,
  last_number  INTEGER NOT NULL CHECK (last_number >= 0),
  PRIMARY KEY (building_id, year)
);

-- ---------------------------------------------------------------------------
-- payments (collections from residents)
-- ---------------------------------------------------------------------------
CREATE TABLE payments (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id                UUID NOT NULL REFERENCES buildings(id),
  receipt_number             TEXT NOT NULL UNIQUE,
  person_id                  UUID NOT NULL REFERENCES persons(id),
  total_amount               NUMERIC(12,2) NOT NULL CHECK (total_amount > 0),
  extra_contribution_amount  NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (extra_contribution_amount >= 0),
  allocation_mode            TEXT NOT NULL CHECK (allocation_mode IN ('AUTO', 'MANUAL')),
  payment_method             TEXT NOT NULL CHECK (payment_method IN ('CASH', 'INSTAPAY', 'BANK', 'OTHER')),
  received_at                TIMESTAMPTZ NOT NULL,
  notes                      TEXT,
  status                     TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'REVERSED')),
  reversed_at                TIMESTAMPTZ,
  reversed_by                UUID REFERENCES app_users(id),
  reversal_reason            TEXT,
  created_by                 UUID REFERENCES app_users(id),
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payments_extra_chk CHECK (extra_contribution_amount <= total_amount),
  CONSTRAINT payments_reversal_chk CHECK (
    status = 'POSTED' OR (reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND reversal_reason IS NOT NULL)
  )
);

CREATE INDEX payments_person_idx ON payments (person_id, received_at);

CREATE TABLE payment_allocations (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id           UUID NOT NULL REFERENCES payments(id),
  accounting_month_id  UUID NOT NULL REFERENCES accounting_months(id),
  amount               NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  status               TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'VOIDED')),
  origin               TEXT NOT NULL DEFAULT 'ORIGINAL' CHECK (origin IN ('ORIGINAL', 'REALLOCATION')),
  voided_at            TIMESTAMPTZ,
  voided_reason        TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payment_allocations_void_chk CHECK (status = 'ACTIVE' OR (voided_at IS NOT NULL AND voided_reason IS NOT NULL))
);

CREATE INDEX payment_allocations_payment_idx ON payment_allocations (payment_id);
CREATE INDEX payment_allocations_month_idx ON payment_allocations (accounting_month_id) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX payment_allocations_active_uq ON payment_allocations (payment_id, accounting_month_id) WHERE status = 'ACTIVE';

-- Payments: never deleted; only the extra amount (re-allocation) and POSTED → REVERSED may change.
CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payments cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'REVERSED' THEN
    RAISE EXCEPTION 'a reversed payment cannot change' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - 'extra_contribution_amount' - 'status' - 'reversed_at' - 'reversed_by' - 'reversal_reason')
     <> (to_jsonb(OLD) - 'extra_contribution_amount' - 'status' - 'reversed_at' - 'reversed_by' - 'reversal_reason') THEN
    RAISE EXCEPTION 'payment details cannot change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payments_guard_trg BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_guard();

-- Allocations: never deleted; only ACTIVE → VOIDED.
CREATE OR REPLACE FUNCTION payment_allocations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment allocations cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM payments p JOIN accounting_months m ON m.building_id = p.building_id
       WHERE p.id = NEW.payment_id AND m.id = NEW.accounting_month_id
    ) THEN
      RAISE EXCEPTION 'payment and month belong to different buildings' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'ACTIVE' OR NEW.status <> 'VOIDED'
     OR (to_jsonb(NEW) - 'status' - 'voided_at' - 'voided_reason') <> (to_jsonb(OLD) - 'status' - 'voided_at' - 'voided_reason') THEN
    RAISE EXCEPTION 'a payment allocation can only be voided' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_allocations_guard_trg BEFORE INSERT OR UPDATE OR DELETE ON payment_allocations
  FOR EACH ROW EXECUTE FUNCTION payment_allocations_guard();

-- At commit: POSTED → active allocations + extra = total, and the dues ledger entries sum to the total;
--            REVERSED → no active allocations.
CREATE OR REPLACE FUNCTION check_payment_balance(p_payment_id UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  p RECORD;
  alloc NUMERIC(14,2);
  ledger_in NUMERIC(14,2);
BEGIN
  SELECT * INTO p FROM payments WHERE id = p_payment_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT COALESCE(SUM(amount), 0) INTO alloc FROM payment_allocations WHERE payment_id = p_payment_id AND status = 'ACTIVE';
  SELECT COALESCE(SUM(amount), 0) INTO ledger_in FROM treasury_transactions
   WHERE source_type = 'PAYMENT' AND source_id = p_payment_id AND direction = 'IN' AND reverses_transaction_id IS NULL;
  IF p.status = 'POSTED' AND alloc + p.extra_contribution_amount <> p.total_amount THEN
    RAISE EXCEPTION 'payment %: allocations (%) + extra (%) <> total (%)', p.id, alloc, p.extra_contribution_amount, p.total_amount
      USING ERRCODE = '23514', CONSTRAINT = 'payment_balance_chk';
  END IF;
  IF p.status = 'REVERSED' AND alloc <> 0 THEN
    RAISE EXCEPTION 'reversed payment % still has active allocations', p.id
      USING ERRCODE = '23514', CONSTRAINT = 'payment_balance_chk';
  END IF;
  IF ledger_in <> p.total_amount THEN
    RAISE EXCEPTION 'payment %: ledger entries (%) <> total (%)', p.id, ledger_in, p.total_amount
      USING ERRCODE = '23514', CONSTRAINT = 'payment_ledger_chk';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION payment_balance_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Separate branches: NEW has different columns per table.
  IF TG_TABLE_NAME = 'payments' THEN
    PERFORM check_payment_balance(NEW.id);
  ELSE
    PERFORM check_payment_balance(NEW.payment_id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payments_balance AFTER INSERT OR UPDATE ON payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_balance_trg();
CREATE CONSTRAINT TRIGGER payment_allocations_balance AFTER INSERT OR UPDATE ON payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_balance_trg();

-- ---------------------------------------------------------------------------
-- expense_payments (to suppliers). The split per account is the set of OUT ledger entries.
-- ---------------------------------------------------------------------------
CREATE TABLE expense_payments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id       UUID NOT NULL REFERENCES monthly_expenses(id),
  amount           NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  paid_at          TIMESTAMPTZ NOT NULL,
  payment_method   TEXT NOT NULL CHECK (payment_method IN ('CASH', 'INSTAPAY', 'BANK', 'OTHER')),
  notes            TEXT,
  status           TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'REVERSED')),
  reversed_at      TIMESTAMPTZ,
  reversed_by      UUID REFERENCES app_users(id),
  reversal_reason  TEXT,
  created_by       UUID REFERENCES app_users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT expense_payments_reversal_chk CHECK (
    status = 'POSTED' OR (reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND reversal_reason IS NOT NULL)
  )
);

CREATE INDEX expense_payments_expense_idx ON expense_payments (expense_id);

CREATE OR REPLACE FUNCTION expense_payments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'expense payments cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM monthly_expenses WHERE id = NEW.expense_id AND approval_status = 'APPROVED') THEN
      RAISE EXCEPTION 'only approved expenses can be paid' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'POSTED' OR NEW.status <> 'REVERSED'
     OR (to_jsonb(NEW) - 'status' - 'reversed_at' - 'reversed_by' - 'reversal_reason')
        <> (to_jsonb(OLD) - 'status' - 'reversed_at' - 'reversed_by' - 'reversal_reason') THEN
    RAISE EXCEPTION 'an expense payment can only be reversed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER expense_payments_guard_trg BEFORE INSERT OR UPDATE OR DELETE ON expense_payments
  FOR EACH ROW EXECUTE FUNCTION expense_payments_guard();

-- At commit: posted supplier payments never exceed the expense total; a reversed expense has none;
-- each supplier payment's OUT ledger entries sum to its amount.
CREATE OR REPLACE FUNCTION check_expense_paid(p_expense_id UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  e RECORD;
  paid NUMERIC(14,2);
BEGIN
  SELECT approval_status, total_amount INTO e FROM monthly_expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT COALESCE(SUM(amount), 0) INTO paid FROM expense_payments WHERE expense_id = p_expense_id AND status = 'POSTED';
  IF paid > e.total_amount THEN
    RAISE EXCEPTION 'expense %: paid (%) is more than its total (%)', p_expense_id, paid, e.total_amount
      USING ERRCODE = '23514', CONSTRAINT = 'expense_paid_within_total';
  END IF;
  IF e.approval_status <> 'APPROVED' AND paid > 0 THEN
    RAISE EXCEPTION 'expense % has supplier payments and must stay approved', p_expense_id
      USING ERRCODE = '23514', CONSTRAINT = 'expense_has_payments';
  END IF;
END;
$$;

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
      IF ledger_out <> NEW.amount THEN
        RAISE EXCEPTION 'expense payment %: ledger entries (%) <> amount (%)', NEW.id, ledger_out, NEW.amount
          USING ERRCODE = '23514', CONSTRAINT = 'expense_payment_ledger_chk';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER expense_payments_paid AFTER INSERT OR UPDATE ON expense_payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION expense_paid_trg();
CREATE CONSTRAINT TRIGGER monthly_expenses_paid AFTER UPDATE ON monthly_expenses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION expense_paid_trg();

-- ---------------------------------------------------------------------------
-- Dues view: paid_amount from ACTIVE allocations of POSTED payments.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_person_monthly_dues AS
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
paid_part AS (
  SELECT p.person_id, pa.accounting_month_id, SUM(pa.amount) AS amount
    FROM payment_allocations pa
    JOIN payments p ON p.id = pa.payment_id
   WHERE pa.status = 'ACTIVE' AND p.status = 'POSTED'
   GROUP BY p.person_id, pa.accounting_month_id
),
keys AS (
  SELECT person_id, accounting_month_id FROM expense_part
  UNION
  SELECT person_id, accounting_month_id FROM adjustment_part
  UNION
  SELECT person_id, accounting_month_id FROM paid_part
)
SELECT
  k.person_id,
  k.accounting_month_id,
  COALESCE(e.amount, 0)::NUMERIC(12,2) AS expense_amount,
  COALESCE(a.amount, 0)::NUMERIC(12,2) AS adjustment_amount,
  (COALESCE(e.amount, 0) + COALESCE(a.amount, 0))::NUMERIC(12,2) AS total_due,
  COALESCE(pd.amount, 0)::NUMERIC(12,2) AS paid_amount,
  (COALESCE(e.amount, 0) + COALESCE(a.amount, 0) - COALESCE(pd.amount, 0))::NUMERIC(12,2) AS remaining_amount
FROM keys k
LEFT JOIN expense_part e ON e.person_id = k.person_id AND e.accounting_month_id = k.accounting_month_id
LEFT JOIN adjustment_part a ON a.person_id = k.person_id AND a.accounting_month_id = k.accounting_month_id
LEFT JOIN paid_part pd ON pd.person_id = k.person_id AND pd.accounting_month_id = k.accounting_month_id;

-- The due can never be negative AND the paid amount can never exceed the due.
CREATE OR REPLACE FUNCTION check_person_month_due(p_person_id UUID, p_month_id UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  d RECORD;
BEGIN
  SELECT total_due, paid_amount INTO d FROM v_person_monthly_dues
   WHERE person_id = p_person_id AND accounting_month_id = p_month_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF d.total_due < 0 THEN
    RAISE EXCEPTION 'total due for person % in month % would be negative (%)', p_person_id, p_month_id, d.total_due
      USING ERRCODE = '23514', CONSTRAINT = 'person_month_due_non_negative';
  END IF;
  IF d.paid_amount > d.total_due THEN
    RAISE EXCEPTION 'paid (%) is more than the due (%) for person % in month %', d.paid_amount, d.total_due, p_person_id, p_month_id
      USING ERRCODE = '23514', CONSTRAINT = 'person_month_paid_within_due';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION payment_allocation_due_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM check_person_month_due((SELECT person_id FROM payments WHERE id = NEW.payment_id), NEW.accounting_month_id);
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payment_allocations_within_due AFTER INSERT ON payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_allocation_due_trg();

-- Note: the existing triggers from 0004 (due_adjustments, monthly_expenses, expense_allocations) call
-- check_person_month_due, so they now also enforce paid ≤ due. Any change that lowers a due below
-- the paid amount must re-allocate the excess in the same transaction (BRD v1.1 §5).
