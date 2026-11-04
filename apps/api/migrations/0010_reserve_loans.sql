-- Reserve loans (approved 2026-11-04, BRD §9):
-- when Operating has no money, spending can be financed by a LOAN from the Reserve to the month
-- (RESERVE OUT + OPERATING IN, type RESERVE_LOAN, due_month_id = the expense's month).
-- At closing, the loan is repaid first (RESERVE_LOAN_REPAYMENT) from the month's operating money; whatever
-- cannot be repaid is left as covered by the Reserve (no debt is carried).

ALTER TABLE treasury_transactions DROP CONSTRAINT treasury_transactions_transaction_type_check;
ALTER TABLE treasury_transactions ADD CONSTRAINT treasury_transactions_transaction_type_check CHECK (transaction_type IN (
  'OPENING_BALANCE', 'DUES_CURRENT', 'DUES_ADVANCE', 'DUES_ARREARS', 'EXTRA_CONTRIBUTION',
  'EXPENSE_PAYMENT', 'MANUAL_DEPOSIT', 'MANUAL_WITHDRAWAL', 'TRANSFER', 'REALLOCATION',
  'SURPLUS_TRANSFER', 'DEFICIT_COVERAGE', 'REVERSAL', 'CREDIT_REFUND',
  'RESERVE_LOAN', 'RESERVE_LOAN_REPAYMENT'));

ALTER TABLE treasury_transactions ADD CONSTRAINT treasury_reserve_loan_month_chk
  CHECK (transaction_type <> 'RESERVE_LOAN' OR due_month_id IS NOT NULL);

ALTER TABLE monthly_closures
  ADD COLUMN reserve_loan_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (reserve_loan_amount >= 0),
  ADD COLUMN reserve_loan_repaid NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (reserve_loan_repaid >= 0),
  ADD COLUMN loan_repayment_group_id UUID,
  ADD CONSTRAINT monthly_closures_loan_chk CHECK (reserve_loan_repaid <= reserve_loan_amount);

-- A loan-funded expense payment also has a RESERVE_LOAN OUT entry (same source); only the spending
-- entries (EXPENSE_PAYMENT) must add up to the payment amount.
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
       WHERE source_type = 'EXPENSE_PAYMENT' AND source_id = NEW.id AND direction = 'OUT'
         AND transaction_type = 'EXPENSE_PAYMENT' AND reverses_transaction_id IS NULL;
      IF ledger_out + NEW.resident_credit_amount <> NEW.amount THEN
        RAISE EXCEPTION 'expense payment %: ledger (%) + resident credit (%) <> amount (%)', NEW.id, ledger_out, NEW.resident_credit_amount, NEW.amount
          USING ERRCODE = '23514', CONSTRAINT = 'expense_payment_ledger_chk';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
