import type { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely';
import type { ActiveStatus, Role } from '@bfm/contracts';

/** TIMESTAMPTZ: read as Date, written as Date or ISO string. Defaults are generated. */
type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
/** DATE columns are configured to be returned as "YYYY-MM-DD" strings (see db/client.ts). */
type CalendarDate = string;
type Json = ColumnType<unknown, string | null, string | null>;

export interface BuildingsTable {
  id: Generated<string>;
  name: string;
  address: string | null;
  floors_count: number | null;
  currency: Generated<string>;
  timezone: Generated<string>;
  system_start_date: CalendarDate;
  setup_status: ColumnType<'IN_SETUP' | 'COMPLETED', 'IN_SETUP' | 'COMPLETED' | undefined, 'IN_SETUP' | 'COMPLETED'>;
  setup_completed_at: NullableTimestamp;
  setup_completed_by: string | null;
  late_join_cutoff_day: Generated<number>;
  created_at: Generated<Date>;
  updated_at: NullableTimestamp;
}

export interface AppUsersTable {
  id: Generated<string>;
  building_id: string;
  full_name: string;
  email: string;
  password_hash: string;
  role: Role;
  is_active: Generated<boolean>;
  last_login_at: NullableTimestamp;
  failed_login_count: Generated<number>;
  locked_until: NullableTimestamp;
  password_changed_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: NullableTimestamp;
  created_by: string | null;
}

export interface UserSessionsTable {
  id: Generated<string>;
  user_id: string;
  refresh_token_hash: string;
  expires_at: Timestamp;
  revoked_at: NullableTimestamp;
  created_at: Generated<Date>;
}

export interface PersonsTable {
  id: Generated<string>;
  building_id: string;
  full_name: string;
  phone: string | null;
  notes: string | null;
  status: ColumnType<ActiveStatus, ActiveStatus | undefined, ActiveStatus>;
  created_at: Generated<Date>;
  updated_at: NullableTimestamp;
  created_by: string | null;
}

export interface ApartmentsTable {
  id: Generated<string>;
  building_id: string;
  apartment_number: string;
  floor_number: number;
  sort_order: number;
  status: ColumnType<ActiveStatus, ActiveStatus | undefined, ActiveStatus>;
  created_at: Generated<Date>;
  updated_at: NullableTimestamp;
  created_by: string | null;
}

export interface ApartmentAssignmentsTable {
  id: Generated<string>;
  apartment_id: string;
  person_id: string;
  valid_from: CalendarDate;
  valid_to: CalendarDate | null;
  created_at: Generated<Date>;
  updated_at: NullableTimestamp;
  created_by: string | null;
}

export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'APPROVE'
  | 'REVERSE'
  | 'CLOSE'
  | 'LOGIN'
  | 'STATUS_CHANGE';

export interface AuditLogsTable {
  id: Generated<string>;
  building_id: string;
  user_id: string | null;
  entity_type: string;
  entity_id: string;
  action: AuditAction;
  old_values: Json;
  new_values: Json;
  reason: string | null;
  created_at: Generated<Date>;
}

export interface IdempotencyKeysTable {
  user_id: string;
  key: string;
  operation: string;
  request_hash: string;
  response_status: number | null;
  response_body: Json;
  created_at: Generated<Date>;
}

/** NUMERIC(12,2): returned as a decimal string; always convert with Money.parse. Write with Money.toDecimalString. */
type Numeric = string;

export type MonthStatusValue = 'OPEN' | 'ACTIVE' | 'READY' | 'CLOSED';
export type AllocationMethodValue = 'EQUAL_PER_APARTMENT' | 'PER_APARTMENT_RATE' | 'CUSTOM_PER_APARTMENT';
export type ApprovalStatusValue = 'DRAFT' | 'APPROVED' | 'CANCELLED' | 'REVERSED';

export interface AccountingMonthsTable {
  id: Generated<string>;
  building_id: string;
  period_type: ColumnType<'OPENING' | 'REGULAR', 'OPENING' | 'REGULAR' | undefined, never>;
  year: number;
  month: number;
  status: ColumnType<MonthStatusValue, MonthStatusValue | undefined, MonthStatusValue>;
  opened_at: Generated<Date>;
  activated_at: NullableTimestamp;
  ready_at: NullableTimestamp;
  closed_at: NullableTimestamp;
  created_at: Generated<Date>;
  created_by: string | null;
}

export interface ExpenseTemplatesTable {
  id: Generated<string>;
  building_id: string;
  name: string;
  description: string | null;
  supplier_name: string | null;
  allocation_method: AllocationMethodValue;
  default_amount: Numeric | null;
  uniform_rate: Numeric | null;
  is_active: Generated<boolean>;
  valid_from: CalendarDate;
  valid_to: CalendarDate | null;
  created_at: Generated<Date>;
  updated_at: NullableTimestamp;
  created_by: string | null;
}

export interface ExpenseTemplateParticipantsTable {
  id: Generated<string>;
  template_id: string;
  person_id: string;
}

export interface ExpenseTemplateApartmentRatesTable {
  template_id: string;
  apartment_id: string;
  rate: Numeric;
}

export interface MonthlyExpensesTable {
  id: Generated<string>;
  accounting_month_id: string;
  template_id: string | null;
  name: string;
  description: string | null;
  supplier_name: string | null;
  expense_type: 'RECURRING' | 'VARIABLE';
  allocation_method: AllocationMethodValue;
  total_amount: Numeric;
  uniform_rate: Numeric | null;
  expense_date: CalendarDate;
  approval_status: ColumnType<ApprovalStatusValue, ApprovalStatusValue | undefined, ApprovalStatusValue>;
  payment_status: ColumnType<'UNPAID' | 'PARTIAL' | 'PAID', 'UNPAID' | 'PARTIAL' | 'PAID' | undefined, 'UNPAID' | 'PARTIAL' | 'PAID'>;
  approved_at: NullableTimestamp;
  approved_by: string | null;
  reversed_at: NullableTimestamp;
  reversed_by: string | null;
  reversal_reason: string | null;
  created_at: Generated<Date>;
  updated_at: NullableTimestamp;
  created_by: string | null;
}

export interface ExpenseParticipantsTable {
  id: Generated<string>;
  expense_id: string;
  person_id: string;
  apartment_count: number | null;
  allocation_amount: Numeric | null;
}

export interface ExpenseApartmentRatesTable {
  expense_id: string;
  apartment_id: string;
  rate: Numeric;
}

export interface ExpenseAllocationsTable {
  id: Generated<string>;
  expense_id: string;
  person_id: string;
  apartment_id: string;
  unit_rate: Numeric | null;
  allocated_amount: Numeric;
}

export interface DueAdjustmentsTable {
  id: Generated<string>;
  person_id: string;
  accounting_month_id: string;
  reference_month_id: string | null;
  kind: 'OPENING' | 'CORRECTION' | 'OTHER';
  amount: Numeric;
  reason: string;
  status: ColumnType<'POSTED' | 'REVERSED', 'POSTED' | 'REVERSED' | undefined, 'POSTED' | 'REVERSED'>;
  reversed_at: NullableTimestamp;
  reversed_by: string | null;
  reversal_reason: string | null;
  created_at: Generated<Date>;
  created_by: string | null;
}

/** View: dues per person per month (derived, read-only). */
export interface PersonMonthlyDuesView {
  person_id: string;
  accounting_month_id: string;
  expense_amount: Numeric;
  adjustment_amount: Numeric;
  total_due: Numeric;
  paid_amount: Numeric;
  remaining_amount: Numeric;
}

export type AccountType = 'OPERATING' | 'RESERVE';
export type PaymentMethodValue = 'CASH' | 'INSTAPAY' | 'BANK' | 'OTHER';
type PostedReversed = ColumnType<'POSTED' | 'REVERSED', 'POSTED' | 'REVERSED' | undefined, 'POSTED' | 'REVERSED'>;

export interface FinancialAccountsTable {
  id: Generated<string>;
  building_id: string;
  account_type: AccountType;
  name: string;
  is_active: Generated<boolean>;
}

export interface OverdraftApprovalsTable {
  id: Generated<string>;
  account_id: string;
  resulting_balance: Numeric;
  reason: string;
  approved_by: string;
  created_at: Generated<Date>;
}

export interface TreasuryTransactionsTable {
  id: Generated<string>;
  account_id: string;
  accounting_month_id: string | null;
  due_month_id: string | null;
  transaction_type: string;
  direction: 'IN' | 'OUT';
  amount: Numeric;
  source_type: 'PAYMENT' | 'EXPENSE_PAYMENT' | 'TRANSFER' | 'MANUAL' | 'OPENING' | 'REALLOCATION' | 'CLOSURE' | 'CREDIT_REFUND';
  source_id: string | null;
  transfer_group_id: string | null;
  reverses_transaction_id: string | null;
  overdraft_approval_id: string | null;
  description: string;
  occurred_at: Timestamp;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface AccountBalancesView {
  account_id: string;
  building_id: string;
  account_type: AccountType;
  name: string;
  balance: Numeric;
}

export interface ReceiptCountersTable {
  building_id: string;
  year: number;
  last_number: number;
}

export interface PaymentsTable {
  id: Generated<string>;
  building_id: string;
  receipt_number: string;
  person_id: string;
  total_amount: Numeric;
  extra_contribution_amount: ColumnType<Numeric, Numeric | undefined, Numeric>;
  allocation_mode: 'AUTO' | 'MANUAL';
  payment_method: PaymentMethodValue;
  received_at: Timestamp;
  notes: string | null;
  status: PostedReversed;
  reversed_at: NullableTimestamp;
  reversed_by: string | null;
  reversal_reason: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  kind: ColumnType<PaymentKind, PaymentKind | undefined, never>;
  credit_amount: ColumnType<Numeric, Numeric | undefined, Numeric>;
}

export type PaymentKind = 'COLLECTION' | 'ON_BEHALF' | 'CREDIT_APPLICATION';

export interface ResidentCreditEntriesTable {
  id: Generated<string>;
  building_id: string;
  person_id: string;
  direction: 'IN' | 'OUT';
  kind: 'ON_BEHALF_EXCESS' | 'REALLOCATION' | 'REFUND' | 'APPLIED_TO_DUES' | 'REVERSAL';
  amount: Numeric;
  source_id: string | null;
  description: string;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface ResidentCreditBalancesView {
  building_id: string;
  person_id: string;
  balance: Numeric;
}

export interface PaymentAllocationsTable {
  id: Generated<string>;
  payment_id: string;
  accounting_month_id: string;
  amount: Numeric;
  status: ColumnType<'ACTIVE' | 'VOIDED', 'ACTIVE' | 'VOIDED' | undefined, 'ACTIVE' | 'VOIDED'>;
  origin: ColumnType<'ORIGINAL' | 'REALLOCATION', 'ORIGINAL' | 'REALLOCATION' | undefined, never>;
  voided_at: NullableTimestamp;
  voided_reason: string | null;
  created_at: Generated<Date>;
}

export interface ExpensePaymentsTable {
  id: Generated<string>;
  expense_id: string;
  amount: Numeric;
  paid_at: Timestamp;
  payment_method: PaymentMethodValue;
  notes: string | null;
  status: PostedReversed;
  reversed_at: NullableTimestamp;
  reversed_by: string | null;
  reversal_reason: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  funding: ColumnType<'TREASURY' | 'RESIDENT', 'TREASURY' | 'RESIDENT' | undefined, never>;
  paid_by_person_id: ColumnType<string | null, string | null | undefined, never>;
  resident_payment_id: ColumnType<string | null, string | null | undefined, never>;
  resident_credit_amount: ColumnType<Numeric, Numeric | undefined, never>;
}

export interface MonthlyClosuresTable {
  id: Generated<string>;
  accounting_month_id: string;
  operating_opening_balance: Numeric;
  operating_closing_balance: Numeric;
  reserve_opening_balance: Numeric;
  reserve_closing_balance: Numeric;
  total_expenses_approved: Numeric;
  total_expenses_spent: Numeric;
  budget_savings: Numeric;
  over_budget: Numeric;
  total_dues: Numeric;
  current_month_collections: Numeric;
  arrears_collections: Numeric;
  extra_contributions: Numeric;
  outstanding_resident_dues: Numeric;
  surplus_amount: Numeric;
  surplus_transferred_amount: Numeric;
  surplus_transfer_group_id: string | null;
  deficit_amount: Numeric;
  deficit_covered_amount: Numeric;
  deficit_transfer_group_id: string | null;
  reserve_loan_amount: ColumnType<string, string | undefined, never>;
  reserve_loan_repaid: ColumnType<string, string | undefined, never>;
  loan_repayment_group_id: string | null;
  surplus_decision: 'APPROVED' | 'PARTIAL' | 'REJECTED' | 'NOT_APPLICABLE';
  deficit_decision: 'COVERED' | 'PARTIAL' | 'NOT_COVERED' | 'NOT_APPLICABLE';
  notes: string | null;
  closed_by: string;
  closed_at: Generated<Date>;
}

export interface MonthlyClosurePersonSnapshotsTable {
  closure_id: string;
  person_id: string;
  total_due: Numeric;
  paid_amount: Numeric;
  remaining_amount: Numeric;
}

export type MonthRow = Selectable<AccountingMonthsTable>;
export type ExpenseRow = Selectable<MonthlyExpensesTable>;
export type TemplateRow = Selectable<ExpenseTemplatesTable>;

export interface BackupRunsTable {
  id: Generated<string>;
  kind: 'AUTO' | 'MANUAL';
  storage_key: string | null;
  size_bytes: number;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface MessageSettingsTable {
  building_id: string;
  config: ColumnType<unknown, string, string>;
  updated_at: Generated<Date>;
  updated_by: string | null;
}

export interface DB {
  message_settings: MessageSettingsTable;
  backup_runs: BackupRunsTable;
  monthly_closures: MonthlyClosuresTable;
  monthly_closure_person_snapshots: MonthlyClosurePersonSnapshotsTable;
  financial_accounts: FinancialAccountsTable;
  overdraft_approvals: OverdraftApprovalsTable;
  treasury_transactions: TreasuryTransactionsTable;
  v_account_balances: AccountBalancesView;
  receipt_counters: ReceiptCountersTable;
  payments: PaymentsTable;
  payment_allocations: PaymentAllocationsTable;
  expense_payments: ExpensePaymentsTable;
  resident_credit_entries: ResidentCreditEntriesTable;
  v_resident_credit_balances: ResidentCreditBalancesView;
  due_adjustments: DueAdjustmentsTable;
  v_person_monthly_dues: PersonMonthlyDuesView;
  accounting_months: AccountingMonthsTable;
  expense_templates: ExpenseTemplatesTable;
  expense_template_participants: ExpenseTemplateParticipantsTable;
  expense_template_apartment_rates: ExpenseTemplateApartmentRatesTable;
  monthly_expenses: MonthlyExpensesTable;
  expense_participants: ExpenseParticipantsTable;
  expense_apartment_rates: ExpenseApartmentRatesTable;
  expense_allocations: ExpenseAllocationsTable;
  buildings: BuildingsTable;
  app_users: AppUsersTable;
  user_sessions: UserSessionsTable;
  persons: PersonsTable;
  apartments: ApartmentsTable;
  apartment_assignments: ApartmentAssignmentsTable;
  audit_logs: AuditLogsTable;
  idempotency_keys: IdempotencyKeysTable;
}

export type AppUserRow = Selectable<AppUsersTable>;
export type PersonRow = Selectable<PersonsTable>;
export type ApartmentRow = Selectable<ApartmentsTable>;
export type AssignmentRow = Selectable<ApartmentAssignmentsTable>;
export type BuildingRow = Selectable<BuildingsTable>;
export type NewAuditLog = Insertable<AuditLogsTable>;
export type PersonUpdate = Updateable<PersonsTable>;
