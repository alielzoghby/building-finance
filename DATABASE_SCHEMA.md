# Building Management App
## Database Schema & Data Model

**Version:** 1.1  
**Database:** PostgreSQL 16+ (Production: Neon, accessed from Cloudflare Workers via Hyperdrive)  
**Architecture:** Relational Database

> v1.1 (2026-11-03): applies the business clarifications approved in BRD v1.1 §13, adds the missing tables, columns, constraints and indexes, and replaces cached balances with derived views. See §8 Change Log.

## 1. Database Design Principles

1. جميع المبالغ المالية تخزن باستخدام `NUMERIC(12,2)` وليس FLOAT. في كود التطبيق تمثل المبالغ كـ integer بالقرش.
2. كل شهر له سجل مستقل.
3. كل مصروف متكرر ينتج عنه سجل فعلي مستقل لكل شهر.
4. كل توزيع مصروف يتم حفظه وقت الاعتماد.
5. كل تحصيل له Payment مستقل وتوزيعات مستقلة.
6. كل حركة مالية لها Treasury Transaction.
7. لا يتم حذف الحركات المالية المعتمدة. الـ ledger (`treasury_transactions`) **append-only**، ومحمي بـ triggers ضد UPDATE وDELETE.
8. يتم استخدام Database Transactions للعمليات المالية المركبة.
9. الحسابات التاريخية تعتمد على Snapshots وليس البيانات الحالية فقط.
10. جميع التوقيتات `TIMESTAMPTZ`. أي حساب للشهر من تاريخ (مثل `received_at`) يتم بتوقيت العمارة (`buildings.timezone`).
11. **(v1.1)** الأرصدة والمستحقات لا تخزن كقيم قابلة للتعديل. تحسب من مصادرها عبر Views.
12. **(v1.1)** الحالات (statuses) تخزن كـ `TEXT` مع `CHECK` constraint.
13. **(v1.1)** كل عملية مالية من العميل تحمل `idempotency_key` لمنع التسجيل المزدوج.

## 2. Entity Groups

### Building, Users & People
- buildings
- app_users
- user_sessions
- persons
- apartments
- apartment_assignments

### Expenses
- expense_templates
- expense_template_participants
- expense_template_apartment_rates
- monthly_expenses
- expense_participants
- expense_apartment_rates
- expense_allocations
- expense_payments

### Accounting
- accounting_months
- due_adjustments
- v_person_monthly_dues (VIEW)

### Payments
- payments
- payment_allocations
- receipt_counters

### Treasury
- financial_accounts
- treasury_transactions
- overdraft_approvals
- monthly_closures
- monthly_closure_person_snapshots
- v_account_balances (VIEW)

### Platform
- audit_logs
- idempotency_keys
- attachments

## 3. Table Definitions

Common columns used below: `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ`, and `created_by UUID FK → app_users`.

### buildings
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Building ID |
| name | TEXT NOT NULL | Building name |
| address | TEXT | Address |
| floors_count | INTEGER NULL CHECK (> 0) | **(v1.1)** Number of floors |
| currency | CHAR(3) NOT NULL DEFAULT 'EGP' | Currency |
| timezone | TEXT NOT NULL DEFAULT 'Africa/Cairo' | Timezone |
| system_start_date | DATE NOT NULL | **(v1.1)** First day of the first regular month |
| setup_status | TEXT NOT NULL DEFAULT 'IN_SETUP' | **(v1.1)** IN_SETUP / COMPLETED (BRD §3.4) |
| setup_completed_at / setup_completed_by | NULL | **(v1.1)** Set when the ADMIN completes setup |

Setup mode (migration `0003`), enforced by triggers through the `building_in_setup()` function:
- `persons` and `apartments` can be deleted only while IN_SETUP. Foreign keys still block deleting anything used by monthly expenses.
- `apartment_assignments` can be fully updated or deleted only while IN_SETUP. Afterwards only `valid_to` may change.
- `audit_logs` rows of `person`, `apartment` and `apartment_assignment` can be deleted only while IN_SETUP (delete without trace). Otherwise audit_logs stays append-only.
- Setup can be reopened only while the building has no `accounting_months`.
| created_at / updated_at | TIMESTAMPTZ | |

### app_users (v1.1 — defined)
| Column | Type | Description |
|---|---|---|
| id | UUID PK | User ID |
| building_id | UUID FK NOT NULL | Building |
| full_name | TEXT NOT NULL | Name |
| email | TEXT NOT NULL | Login (unique on `lower(email)`) |
| password_hash | TEXT NOT NULL | PBKDF2-SHA256 hash (format `pbkdf2$<iter>$<salt>$<hash>`) |
| role | TEXT NOT NULL | ADMIN / ACCOUNTANT / VIEWER |
| is_active | BOOLEAN NOT NULL DEFAULT true | Disabled users cannot log in |
| last_login_at | TIMESTAMPTZ NULL | |
| created_at / updated_at / created_by | | `created_by` NULL for the bootstrap admin |

### user_sessions (v1.1)
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Session ID |
| user_id | UUID FK NOT NULL | User |
| refresh_token_hash | TEXT UNIQUE NOT NULL | SHA-256 of the refresh token (raw token never stored) |
| expires_at | TIMESTAMPTZ NOT NULL | |
| revoked_at | TIMESTAMPTZ NULL | Logout / rotation |
| created_at | TIMESTAMPTZ | |

### persons
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Person ID |
| building_id | UUID FK NOT NULL | Building |
| full_name | TEXT NOT NULL | Name |
| phone | TEXT NULL | Phone |
| notes | TEXT NULL | Notes |
| status | TEXT NOT NULL DEFAULT 'ACTIVE' | ACTIVE / INACTIVE |
| created_at / updated_at / created_by | | |

Rule: a person cannot be set INACTIVE while they hold an open-ended (current or future) apartment assignment.

### apartments
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Apartment ID |
| building_id | UUID FK NOT NULL | Building |
| apartment_number | TEXT NOT NULL | Apartment number |
| sort_order | INTEGER NOT NULL | **(v1.1)** Ordering used by the rounding rule (defaults from the numeric part of the apartment number) |
| floor_number | INTEGER NOT NULL | Floor |
| status | TEXT NOT NULL DEFAULT 'ACTIVE' | ACTIVE / INACTIVE |
| created_at / updated_at / created_by | | |

Unique: `(building_id, apartment_number)`.

### apartment_assignments
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Assignment ID |
| apartment_id | UUID FK NOT NULL | Apartment |
| person_id | UUID FK NOT NULL | Responsible person |
| valid_from | DATE NOT NULL | Start date (inclusive) |
| valid_to | DATE NULL | End date (inclusive). NULL = open-ended |
| created_at / updated_at / created_by | | |

Constraints:
- `CHECK (valid_to IS NULL OR valid_to >= valid_from)`.
- `EXCLUDE USING gist (apartment_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&)` (requires the `btree_gist` extension). An apartment cannot have overlapping assignments.
- Historical assignments are never deleted.
- **(v1.1)** The responsible person of an apartment for month M is the assignment covering the date `M-01`.
- Approved expense snapshots are not affected by later assignment changes.

### accounting_months
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Month ID |
| building_id | UUID FK NOT NULL | Building |
| period_type | TEXT NOT NULL DEFAULT 'REGULAR' | **(v1.1)** OPENING / REGULAR |
| year | INTEGER NOT NULL | Year |
| month | INTEGER NOT NULL CHECK (1–12) | Month |
| status | TEXT NOT NULL | OPEN / ACTIVE / READY / CLOSED |
| opened_at / activated_at / ready_at / closed_at | TIMESTAMPTZ NULL | Lifecycle timestamps |
| created_at / created_by | | |

Unique: `(building_id, year, month)`. Partial unique: one `OPENING` period per building, which is the month before `system_start_date`.

REGULAR months are created strictly in sequence (no gaps), starting at `system_start_date`. Allowed transitions: OPEN→ACTIVE, ACTIVE→READY, READY→ACTIVE. CLOSED is final (enforced by trigger). Months are never deleted.

### expense_templates
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Template ID |
| building_id | UUID FK NOT NULL | Building |
| name | TEXT NOT NULL | Expense name |
| description | TEXT NULL | |
| supplier_name | TEXT NULL | **(v1.1)** Optional supplier |
| allocation_method | TEXT NOT NULL | EQUAL_PER_APARTMENT / PER_APARTMENT_RATE / CUSTOM_PER_APARTMENT |
| default_amount | NUMERIC(12,2) NULL | **(v1.1)** Required when EQUAL_PER_APARTMENT |
| uniform_rate | NUMERIC(12,2) NULL | **(v1.1)** Required when PER_APARTMENT_RATE |
| is_active | BOOLEAN NOT NULL DEFAULT true | |
| valid_from | DATE NOT NULL | Start |
| valid_to | DATE NULL | End |
| created_at / updated_at / created_by | | |

### expense_template_participants
| Column | Type | Description |
|---|---|---|
| id | UUID PK | ID |
| template_id | UUID FK NOT NULL | Expense template |
| person_id | UUID FK NOT NULL | Participant |

Unique: `(template_id, person_id)`.

### expense_template_apartment_rates (v1.1)
Per-apartment rates for CUSTOM_PER_APARTMENT templates.
| Column | Type | Description |
|---|---|---|
| template_id | UUID FK | Template |
| apartment_id | UUID FK | Apartment |
| rate | NUMERIC(12,2) NOT NULL CHECK (>= 0) | Rate |

PK: `(template_id, apartment_id)`. If a participant gains an apartment without a rate, the generated monthly expense stays DRAFT until the rate is filled.

### monthly_expenses
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Expense ID |
| accounting_month_id | UUID FK NOT NULL | Month |
| template_id | UUID FK NULL | Source template |
| name | TEXT NOT NULL | Expense name |
| description | TEXT NULL | |
| supplier_name | TEXT NULL | |
| expense_type | TEXT NOT NULL | RECURRING / VARIABLE |
| allocation_method | TEXT NOT NULL | Same values as the template |
| total_amount | NUMERIC(12,2) NOT NULL CHECK (> 0) | For PER_APARTMENT_RATE and CUSTOM_PER_APARTMENT this is computed as the sum of the rates |
| uniform_rate | NUMERIC(12,2) NULL | PER_APARTMENT_RATE |
| expense_date | DATE NOT NULL | **(v1.1)** Registration / invoice date |
| approval_status | TEXT NOT NULL DEFAULT 'DRAFT' | **(v1.1)** DRAFT / APPROVED / CANCELLED (a draft that was dropped) / REVERSED (an approved expense that was reversed) |
| payment_status | TEXT NOT NULL DEFAULT 'UNPAID' | UNPAID / PARTIAL / PAID (derived from expense payments, kept in sync in the same transaction) |
| approved_at / approved_by | NULL | |
| reversed_at / reversed_by / reversal_reason | NULL | |
| created_at / updated_at / created_by | | |

Unique (partial): `(accounting_month_id, template_id) WHERE template_id IS NOT NULL`. This prevents generating the same recurring expense twice in a month.

Only `APPROVED` expenses count in resident dues. The monthly record is independent from its recurring template.

Implemented guards (migration `0002`):
- `CHECK ((expense_type = 'RECURRING') = (template_id IS NOT NULL))`.
- `total_amount > 0` once APPROVED or REVERSED. A DRAFT stores a provisional total.
- Rows are never deleted. In READY and CLOSED months only `payment_status` may change (trigger).
- A deferred constraint trigger checks at commit that APPROVED and REVERSED expenses have allocations summing exactly to `total_amount`, and that DRAFT and CANCELLED expenses have none.
- `expense_participants`, `expense_apartment_rates` and `expense_allocations` can change only while the month is OPEN or ACTIVE.

### expense_participants
Person-level snapshot written at approval.
| Column | Type | Description |
|---|---|---|
| id | UUID PK | ID |
| expense_id | UUID FK NOT NULL | Expense |
| person_id | UUID FK NOT NULL | Participant |
| apartment_count | INTEGER NULL | Participating apartments (filled at approval) |
| allocation_amount | NUMERIC(12,2) NULL | Final person amount (filled at approval) |

Unique: `(expense_id, person_id)`. In DRAFT only the person list is stored.

### expense_apartment_rates (v1.1)
Input rates for CUSTOM_PER_APARTMENT expenses (editable while DRAFT).
| Column | Type | Description |
|---|---|---|
| expense_id | UUID FK | Expense |
| apartment_id | UUID FK | Apartment |
| rate | NUMERIC(12,2) NOT NULL CHECK (>= 0) | Rate |

PK: `(expense_id, apartment_id)`.

### expense_allocations
Apartment-level snapshot written at approval (one row per participating apartment).
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Allocation ID |
| expense_id | UUID FK NOT NULL | Expense |
| person_id | UUID FK NOT NULL | Responsible person at the snapshot |
| apartment_id | UUID FK NOT NULL | Apartment |
| unit_rate | NUMERIC(12,2) NULL | Rate (methods 2 and 3) |
| allocated_amount | NUMERIC(12,2) NOT NULL CHECK (>= 0) | Allocated amount |

Unique: `(expense_id, apartment_id)`.

Rules:
- EQUAL_PER_APARTMENT: floor(total ÷ count) per apartment to the piastre. Leftover piastres are given one by one in `apartments.sort_order` order.
- PER_APARTMENT_RATE: every apartment = `uniform_rate`. Total = rate × count.
- CUSTOM_PER_APARTMENT: every apartment has its own rate. Total = sum of the rates.
- `SUM(allocated_amount) = total_amount` exactly. This is enforced by the service and verified by a deferred constraint trigger.
- No partial apartment participation for a person in one expense.
- When an APPROVED expense in a non-closed month is edited, the allocations are rebuilt in one transaction. The old values are kept in `audit_logs.old_values`.

### expense_payments
Payments to suppliers.
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Payment ID |
| expense_id | UUID FK NOT NULL | Expense |
| amount | NUMERIC(12,2) NOT NULL CHECK (> 0) | Amount paid |
| paid_at | TIMESTAMPTZ NOT NULL | Payment date |
| payment_method | TEXT NOT NULL | CASH / INSTAPAY / BANK / OTHER |
| notes | TEXT NULL | |
| status | TEXT NOT NULL DEFAULT 'POSTED' | **(v1.1)** POSTED / REVERSED |
| reversed_at / reversed_by / reversal_reason | NULL | |
| idempotency_key | TEXT NOT NULL | |
| created_at / created_by | | |

The split between accounts is the set of `treasury_transactions` with `source_type = 'EXPENSE_PAYMENT'` and `source_id = expense_payments.id` (one OUT entry per account). The ledger entries must sum to `amount`. Sum of POSTED payments must be ≤ the expense `total_amount`.

### due_adjustments
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Adjustment ID |
| person_id | UUID FK NOT NULL | Person |
| accounting_month_id | UUID FK NOT NULL | Month the adjustment belongs to (affects this month's dues) |
| reference_month_id | UUID FK NULL | **(v1.1)** The original (closed) month being corrected, if any |
| kind | TEXT NOT NULL | **(v1.1)** OPENING / CORRECTION / OTHER |
| amount | NUMERIC(12,2) NOT NULL CHECK (<> 0) | Positive increases the due, negative decreases it |
| reason | TEXT NOT NULL | Reason |
| status | TEXT NOT NULL DEFAULT 'POSTED' | **(v1.1)** POSTED / REVERSED |
| reversed_at / reversed_by / reversal_reason | NULL | Set when reversed (ADMIN) |
| created_at / created_by | | |

Implemented rules (migration `0004`):
- Rows are never deleted. The only allowed update is POSTED → REVERSED with the reversal fields.
- Regular-month adjustments only while the month is OPEN or ACTIVE. Corrections for a closed month are posted to the current open month with `reference_month_id` set.
- `kind = 'OPENING'` rows live only in the building's OPENING period (and that period holds only them). A person's opening balance is the sum of their OPENING rows. Changing it posts the difference as a new row. A reason is required once setup is COMPLETED.
- **A person's total due for a month can never be negative** (no resident credit balance). This is checked at commit by deferred constraint triggers after adjustments, expense status changes and allocation rewrites.

### v_person_monthly_dues (v1.1 — VIEW, replaces the `person_monthly_dues` cache table)
Per `(person_id, accounting_month_id)`:
- `expense_amount` = SUM of `expense_allocations.allocated_amount` for APPROVED expenses.
- `adjustment_amount` = SUM of POSTED `due_adjustments.amount`.
- `total_due` = expense_amount + adjustment_amount.
- `paid_amount` = SUM of ACTIVE `payment_allocations.amount` of POSTED payments.
- `remaining_amount` = total_due − paid_amount.

### payments
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Payment ID |
| receipt_number | TEXT UNIQUE NOT NULL | Format `RCP-YYYY-NNNNNN`, gapless per building per year |
| person_id | UUID FK NOT NULL | Person |
| total_amount | NUMERIC(12,2) NOT NULL CHECK (> 0) | Received amount |
| extra_contribution_amount | NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (>= 0) | **(v1.1)** Unallocated part → Reserve |
| allocation_mode | TEXT NOT NULL | **(v1.1)** AUTO / MANUAL |
| payment_method | TEXT NOT NULL | CASH / INSTAPAY / BANK / OTHER |
| received_at | TIMESTAMPTZ NOT NULL | Received date. Its calendar month (building TZ) defines the "current month" |
| notes | TEXT NULL | |
| status | TEXT NOT NULL DEFAULT 'POSTED' | POSTED / REVERSED |
| reversed_at / reversed_by / reversal_reason | NULL | |
| idempotency_key | TEXT NOT NULL | |
| created_by / created_at | | |

Invariant: SUM(ACTIVE allocations) + extra_contribution_amount = total_amount.

### payment_allocations
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Allocation ID |
| payment_id | UUID FK NOT NULL | Payment |
| accounting_month_id | UUID FK NOT NULL | Month being paid (due month) |
| amount | NUMERIC(12,2) NOT NULL CHECK (> 0) | Allocated amount |
| status | TEXT NOT NULL DEFAULT 'ACTIVE' | **(v1.1)** ACTIVE / VOIDED |
| origin | TEXT NOT NULL DEFAULT 'ORIGINAL' | **(v1.1)** ORIGINAL / REALLOCATION (overpayment re-allocation after an expense edit) |
| voided_at / voided_reason | NULL | |
| created_at | | |

The person is taken from `payments.person_id` (the redundant column from v1.0 is removed). An allocation can never exceed the month's remaining due at posting time (checked under a row lock on the person).

### receipt_counters (v1.1)
| Column | Type | Description |
|---|---|---|
| building_id | UUID FK | |
| year | INTEGER | |
| last_number | INTEGER NOT NULL | Incremented with `UPDATE … RETURNING` inside the payment transaction |

PK: `(building_id, year)`.

### financial_accounts
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Account ID |
| building_id | UUID FK NOT NULL | Building |
| account_type | TEXT NOT NULL | OPERATING / RESERVE |
| name | TEXT NOT NULL | Account name |
| is_active | BOOLEAN NOT NULL DEFAULT true | |

Unique: `(building_id, account_type)`. There is no balance column (see `v_account_balances`).

### treasury_transactions (append-only ledger)
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Transaction ID |
| account_id | UUID FK NOT NULL | Account |
| accounting_month_id | UUID FK NULL | **(v1.1)** Month in which the cash movement happened (by `occurred_at`, building TZ) |
| due_month_id | UUID FK NULL | **(v1.1)** For dues collections: the month the money was owed for |
| transaction_type | TEXT NOT NULL | See the list below |
| direction | TEXT NOT NULL | IN / OUT |
| amount | NUMERIC(12,2) NOT NULL CHECK (> 0) | Positive amount |
| source_type | TEXT NOT NULL | PAYMENT / EXPENSE_PAYMENT / TRANSFER / MANUAL / OPENING / CLOSURE |
| source_id | UUID NULL | Source record |
| transfer_group_id | UUID NULL | Links the OUT and IN entries of a transfer |
| reverses_transaction_id | UUID FK NULL UNIQUE | **(v1.1)** The entry this one compensates |
| overdraft_approval_id | UUID FK NULL | **(v1.1)** Set when this OUT made the balance negative |
| description | TEXT NOT NULL | Description / reason |
| occurred_at | TIMESTAMPTZ NOT NULL | Date |
| created_by / created_at | | |

`transaction_type` values (v1.1): `OPENING_BALANCE`, `DUES_CURRENT` (→ OPERATING), `DUES_ARREARS` (→ RESERVE), `EXTRA_CONTRIBUTION` (→ RESERVE), `EXPENSE_PAYMENT`, `MANUAL_DEPOSIT`, `MANUAL_WITHDRAWAL`, `TRANSFER`, `SURPLUS_TRANSFER`, `DEFICIT_COVERAGE`, `REVERSAL`.

There is no status column. A reversal is a new entry in the opposite direction with `reverses_transaction_id` set. The original entry is never modified.

A customer payment creates one IN entry per classification (up to three: DUES_CURRENT, DUES_ARREARS, EXTRA_CONTRIBUTION), all with `source_id = payments.id`. Their sum equals `payments.total_amount`.

### overdraft_approvals (v1.1)
| Column | Type | Description |
|---|---|---|
| id | UUID PK | |
| account_id | UUID FK NOT NULL | Account going negative |
| resulting_balance | NUMERIC(12,2) NOT NULL | Balance after the operation (negative) |
| reason | TEXT NOT NULL | |
| approved_by | UUID FK NOT NULL | Must be an ADMIN |
| created_at | | |

### v_account_balances (v1.1 — VIEW)
`balance = SUM(IN) − SUM(OUT)` per account. The opening balance is an `OPENING_BALANCE` entry, not a column.

### monthly_closures
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Closure ID |
| accounting_month_id | UUID FK UNIQUE NOT NULL | Month (closed once) |
| operating_opening_balance / operating_closing_balance | NUMERIC(12,2) | |
| reserve_opening_balance / reserve_closing_balance | NUMERIC(12,2) | |
| total_expenses_approved | NUMERIC(12,2) | **(v1.1)** |
| total_expenses_paid | NUMERIC(12,2) | **(v1.1)** |
| unpaid_operating_obligations | NUMERIC(12,2) | **(v1.1)** All months, at closing time |
| current_month_collections | NUMERIC(12,2) | **(v1.1)** |
| arrears_collections | NUMERIC(12,2) | **(v1.1)** |
| extra_contributions | NUMERIC(12,2) | **(v1.1)** |
| outstanding_resident_dues | NUMERIC(12,2) | **(v1.1)** For this month at closing time |
| surplus_amount | NUMERIC(12,2) | Eligible surplus |
| surplus_transferred_amount | NUMERIC(12,2) | **(v1.1)** ≤ surplus_amount |
| surplus_transfer_group_id | UUID NULL | **(v1.1)** |
| deficit_amount | NUMERIC(12,2) | |
| deficit_covered_amount | NUMERIC(12,2) | **(v1.1)** |
| deficit_transfer_group_id | UUID NULL | **(v1.1)** |
| surplus_decision | TEXT | APPROVED / PARTIAL / REJECTED / NOT_APPLICABLE |
| deficit_decision | TEXT | COVERED / PARTIAL / NOT_COVERED / NOT_APPLICABLE |
| closed_by | UUID FK | Must be an ADMIN |
| closed_at | TIMESTAMPTZ | |

### monthly_closure_person_snapshots (v1.1)
| Column | Type | Description |
|---|---|---|
| closure_id | UUID FK | |
| person_id | UUID FK | |
| total_due / paid_amount / remaining_amount | NUMERIC(12,2) | Values at closing time |

PK: `(closure_id, person_id)`. Later collections change `v_person_monthly_dues`, never this snapshot.

### audit_logs
| Column | Type | Description |
|---|---|---|
| id | UUID PK | Log ID |
| building_id | UUID FK NOT NULL | **(v1.1)** |
| user_id | UUID FK NULL | User (NULL for system jobs) |
| entity_type | TEXT NOT NULL | Entity |
| entity_id | UUID NOT NULL | Entity ID |
| action | TEXT NOT NULL | CREATE / UPDATE / APPROVE / REVERSE / CLOSE / LOGIN / STATUS_CHANGE |
| old_values | JSONB NULL | Previous data |
| new_values | JSONB NULL | New data |
| reason | TEXT NULL | Reason |
| created_at | TIMESTAMPTZ | Date |

Append-only (UPDATE and DELETE are blocked by a trigger). Written in the same transaction as the change.

### idempotency_keys (v1.1)
| Column | Type | Description |
|---|---|---|
| user_id | UUID FK | |
| key | TEXT | Client-generated (UUID) per confirmation screen |
| operation | TEXT NOT NULL | e.g. `payments.create` |
| request_hash | TEXT NOT NULL | SHA-256 of the request body. The same key with a different body is rejected |
| response_status | INTEGER NULL | |
| response_body | JSONB NULL | Replayed for duplicate submissions |
| created_at | TIMESTAMPTZ | |

PK: `(user_id, key)`.

### attachments (v1.1)
| Column | Type | Description |
|---|---|---|
| id | UUID PK | |
| building_id | UUID FK | |
| entity_type | TEXT NOT NULL | MONTHLY_EXPENSE / EXPENSE_PAYMENT |
| entity_id | UUID NOT NULL | |
| storage_key | TEXT NOT NULL | Object key in Cloudflare R2 |
| file_name / mime_type | TEXT | |
| size_bytes | INTEGER CHECK (> 0) | |
| uploaded_by / created_at | | |

## 4. Key Relationships

- Building 1:N Persons, Apartments, App Users, Financial Accounts, Accounting Months
- Person 1:N Apartment Assignments; Apartment 1:N Apartment Assignments
- Accounting Month 1:N Monthly Expenses
- Expense Template 1:N Monthly Expenses (nullable)
- Monthly Expense 1:N Expense Participants, Expense Allocations, Expense Payments, Expense Apartment Rates
- Person 1:N Payments; Payment 1:N Payment Allocations
- Person 1:N Due Adjustments
- Financial Account 1:N Treasury Transactions
- Accounting Month 1:1 Monthly Closure; Monthly Closure 1:N Person Snapshots

## 5. Financial Constraints

1. All monetary amounts must be ≥ 0, except `due_adjustments.amount` (signed, non-zero) and the reporting values in `overdraft_approvals.resulting_balance`.
2. Expense allocations must sum exactly to the approved expense total.
3. Payment allocations + extra contribution = payment total.
4. Extra contribution = payment total − allocated dues. It is never a resident credit balance.
5. A treasury transfer has exactly two entries with the same `transfer_group_id`: OUT from one account and IN to the other, for the same amount.
6. A payment creates one receipt and one IN ledger entry **per classification** (DUES_CURRENT / DUES_ARREARS / EXTRA_CONTRIBUTION). Their sum equals the payment total. *(v1.1 — replaces "one cash-in transaction")*
7. A reversal creates compensating ledger entries. Originals are never modified or deleted.
8. A month cannot be closed twice (`UNIQUE(accounting_month_id)` on `monthly_closures`).
9. Source records of a CLOSED month cannot be edited. A READY month blocks expense create/edit/approve.
10. Financial operations are atomic and idempotent.
11. **(v1.1)** An OUT entry that makes an account balance negative requires an `overdraft_approvals` record by an ADMIN.

## 6. Critical Implementation Notes

### Balance Calculation
Account balance = SUM(IN) − SUM(OUT) of all ledger entries. The opening balance is an `OPENING_BALANCE` entry.

### Person Outstanding (v1.1 — sign corrected)
Total Due = Approved allocations + Posted adjustments (signed)  
Outstanding = Total Due − Active payment allocations

### Current-Month Classification (v1.1)
A payment allocation whose due month equals the calendar month of `payments.received_at` (building TZ) → `DUES_CURRENT` on OPERATING. An earlier due month → `DUES_ARREARS` on RESERVE. Allocation to a month that does not exist yet is not allowed.

### Extra Contribution
Extra contribution is not a person credit balance. It belongs to the building reserve.

### Historical Snapshots
Save apartment counts, participant lists, allocation rates and amounts when approving the monthly expense. Save per-person dues in `monthly_closure_person_snapshots` when closing.

### Concurrency
- Recording a payment: `SELECT … FROM persons WHERE id = $1 FOR UPDATE` before reading the remaining dues.
- Any OUT ledger entry: `SELECT … FROM financial_accounts WHERE id = $1 FOR UPDATE` before checking the balance.
- Expense approval and edits: lock the `monthly_expenses` row.
- Month status changes and closing: lock the `accounting_months` row.
- Duplicate submissions are handled by `idempotency_keys`.

### Important Implementation Decision
The two logical accounts represent funding classifications. If the building uses one physical cash box, the application must still maintain separate accounting balances and linked transfers, without treating the same physical money as two separate cash holdings.

## 7. Implementation Phasing of Tables

| Phase | Tables |
|---|---|
| 1 — Foundation | buildings, app_users, user_sessions, persons, apartments, apartment_assignments, audit_logs, idempotency_keys |
| 2 — Expense Engine | accounting_months, expense_templates (+ participants, rates), monthly_expenses (+ participants, rates, allocations), attachments |
| 3 — Dues | due_adjustments, v_person_monthly_dues |
| 4 — Payments & Treasury | financial_accounts, treasury_transactions, overdraft_approvals, v_account_balances, payments, payment_allocations, receipt_counters, expense_payments |
| 5 — Closing | monthly_closures, monthly_closure_person_snapshots |

## 8. Change Log

### v1.1 — 2026-11-03
- Defined `app_users`. Added `user_sessions`, `idempotency_keys`, `attachments`, `receipt_counters`, `overdraft_approvals`, `monthly_closure_person_snapshots`, `expense_template_apartment_rates` and `expense_apartment_rates`.
- Replaced the `person_monthly_dues` cache table with the `v_person_monthly_dues` view. Added `v_account_balances`.
- `monthly_expenses`: separate `approval_status`, plus `expense_date`, supplier and reversal fields.
- `expense_templates`: `default_amount`, `uniform_rate`, supplier.
- `expense_allocations`: always per apartment, with unique `(expense_id, apartment_id)`.
- `payments`: `extra_contribution_amount`, `allocation_mode`, `idempotency_key`, reversal fields.
- `payment_allocations`: removed the redundant `person_id`, added `status` and `origin`.
- `treasury_transactions`: append-only, a defined `transaction_type` list, `reverses_transaction_id`, `due_month_id`, `overdraft_approval_id`, and no status column.
- `due_adjustments`: sign convention fixed, plus `kind`, `reference_month_id` and reversal fields.
- `monthly_closures`: totals snapshot, partial-transfer amounts, and transfer links.
- `buildings`: `floors_count`, `system_start_date`. `accounting_months`: `period_type` (OPENING).
- Added unique, EXCLUDE and CHECK constraints and the locking strategy.
- `monthly_expenses.approval_status` gains `CANCELLED` (dropped drafts). Sequential month creation (2026-11-03, Phase 2).
- `buildings.setup_status` and the setup-mode triggers (2026-11-03).
- Phase 3: `due_adjustments` (reversal fields instead of `reverses_adjustment_id`), the OPENING period, the `v_person_monthly_dues` view (`paid_amount` = 0 until Phase 4), and the non-negative due rule.
- Phase 4 (migration `0005`):
  - `financial_accounts` are created with the building.
  - `treasury_transactions` is append-only (trigger). New types `DUES_ADVANCE` (prepayment → OPERATING) and `REALLOCATION`, and source types `OPENING` and `REALLOCATION`. A reversal must mirror its original entry. Transfer groups must be one OUT plus one IN of the same amount on two accounts (deferred check).
  - `payments`: idempotency is handled by `idempotency_keys` instead of a column, and `building_id` was added. Only `extra_contribution_amount` (re-allocation) and the reversal fields may change. At commit: active allocations + extra = total, and the payment's IN entries = total.
  - `payment_allocations`: only ACTIVE → VOIDED. One ACTIVE row per (payment, month).
  - `expense_payments`: the split per account is the set of OUT ledger entries, which must sum to the amount. Posted payments ≤ the expense total. An expense with posted payments cannot leave APPROVED.
  - `v_person_monthly_dues.paid_amount` now comes from allocations. A person-month's **paid amount can never exceed its due** (re-allocation runs first, in the same transaction).
  - `receipt_counters`: gapless `RCP-YYYY-NNNNNN` numbers.
- Budgets & resident credit (migration `0006`, BRD §8):
  - Supplier spending may exceed the expense total (over-budget, confirmed in the API).
  - `expense_payments` gains `funding` (TREASURY / RESIDENT), `paid_by_person_id`, `resident_payment_id` and `resident_credit_amount`. Ledger OUT + resident credit = amount.
  - `payments` gains `kind` (COLLECTION / ON_BEHALF / CREDIT_APPLICATION) and `credit_amount`. Active allocations + extra + credit = total. Only COLLECTION payments must have ledger IN = total. CREDIT_APPLICATION payments never touch the ledger.
  - New append-only `resident_credit_entries` and the `v_resident_credit_balances` view. A resident's balance is never negative (deferred check).
  - New ledger type and source `CREDIT_REFUND`.
- Migration `0008` (Phase 5):
  - `monthly_closures` is append-only. `unpaid_operating_obligations` is replaced by `budget_savings` and `over_budget`, and it gains `total_expenses_spent`, `total_dues`, `notes`, and the PARTIAL decision values. Surplus and deficit cannot both be > 0.
  - `monthly_closure_person_snapshots` is append-only.
  - A month can become CLOSED only together with its closure row (deferred check).
  - Closing transfers (`SURPLUS_TRANSFER`, `DEFICIT_COVERAGE`, source `CLOSURE`) are dated on the closed month's last day. Treasury opening balances are dated the day before the system start.
- Migration `0007`: the latest REGULAR month can be deleted only inside a transaction that sets `app.delete_month_id` to that month (the service does it after checking that the month holds no financial data). Only its DRAFT and CANCELLED expenses can be deleted with it. Months cannot be created before their first day (API rule).
- Migration `0009`: `message_settings` (building_id PK, `config` JSONB validated by `MessageSettingsSchema`, updated_at/by). Text formatting only — it never changes amounts in the ledger or dues.
- Migration `0010`: transaction types `RESERVE_LOAN` (pair RESERVE OUT / OPERATING IN, source = the expense payment, `due_month_id` = the borrowing month — required) and `RESERVE_LOAN_REPAYMENT` (closing, dated on the month end). `monthly_closures` gains `reserve_loan_amount`, `reserve_loan_repaid` (≤ amount), `loan_repayment_group_id`. The expense-payment ledger check now sums only `EXPENSE_PAYMENT` entries.

- Migration `0011`: `app_users.failed_login_count`, `locked_until`, `password_changed_at`; table `backup_runs` (kind AUTO/MANUAL, storage_key, size_bytes, created_by, created_at).

- Migration `0012`: `buildings.late_join_cutoff_day` (1–28, default 5). Month responsibility = the day-1 assignment, or — for an apartment vacant on day 1 — its first assignment starting on or before the cutoff day (`monthAssignments`).

---

**End of Database Schema – Version 1.1**
