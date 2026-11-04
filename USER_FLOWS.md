# Building Management App
## User Flows & Financial Workflows

**Version:** 1.1 (clarifications approved 2026-11-03 — see §15 Change Log; BRD v1.1 is authoritative where they differ)

## 1. Main Navigation

1. Dashboard
2. People & Apartments
3. Expenses
4. Collections
5. Treasury
6. Monthly Accounting
7. Reports
8. Settings

---

## 2. User Flow – Building Setup

### Add Person
1. Open People.
2. Select Add Person.
3. Enter name and phone.
4. Save.

### Add Apartment
1. Open Apartments.
2. Select Add Apartment.
3. Enter apartment number and floor.
4. Assign a responsible person.
5. Set assignment start date.
6. Save.

### Setup Mode (v1.1)
1. A new building starts in setup mode. The dashboard shows a banner.
2. Add, edit and delete persons, apartments and assignments freely. Deletes leave no trace.
3. Open More → Settings → Data setup: review the checklist (apartments without a responsible person, persons without apartments).
4. ADMIN taps "Complete setup" and confirms.
5. While no month exists, the ADMIN can reopen setup from the same card.

### Change Apartment Responsible Person
1. Open apartment details.
2. Select Change Responsible Person.
3. Close the previous assignment.
4. Create a new assignment.
5. Preserve previous financial history.

Validation:
- One active responsible person per apartment.
- No overlapping assignment periods.

---

## 3. User Flow – Recurring Expense Setup

1. Open Expenses.
2. Select Recurring Expenses.
3. Add Expense Template.
4. Enter expense name.
5. Enter default amount.
6. Select allocation method.
7. Select participating people.
8. Configure rates if applicable.
9. Save Template.

### Monthly Generation

When opening a new accounting month:

1. Retrieve active recurring templates valid for the new month.
2. Copy each template into a new monthly expense (source = the template, not the previous month).
3. Copy participants. **Recompute apartment counts** from the assignments valid on day 1 of the new month.
4. Copy allocation method and rates.
5. Calculate a preview of the allocations.
6. Save the generated expenses as **DRAFT** (they do not affect dues yet).
7. Allow manual editing for the new month, then approve (individually or "Approve all").

Important:
- Never modify previous monthly expenses when editing a template.
- Do not duplicate a generated expense.
- Each generated expense must reference its source template.

---

## 4. User Flow – Add Variable Expense

1. Open Expenses.
2. Select Add Variable Expense.
3. Select accounting month.
4. Enter expense name.
5. Select allocation method.
6. Enter the total amount (Equal method only). For the rate methods, the total is computed from the rates.
7. Select participating people.
8. Configure apartment rates if needed.
9. Review calculated shares.
10. Save as DRAFT.
11. Approve. The snapshot is saved and the expense enters resident dues.

### Allocation Logic

**Equal Per Apartment**

1. Count all participating apartments (apartments of participating persons, assigned on day 1 of the month and ACTIVE).
2. Divide the expense amount by the count, rounding down to the piastre.
3. Give the leftover piastres one by one to the apartments in apartment order.
4. Each person's share = the sum of their apartments' shares.

**Per Apartment Rate**

1. Enter one rate per apartment.
2. Multiply the rate by each person's apartment count.
3. The expense total = rate × total participating apartments (computed, not entered).

**Custom Per Apartment Rate**

1. Enter a custom rate for each participating apartment.
2. Calculate each person's total.
3. The expense total = the sum of all rates (computed). No rounding adjustment is needed.
4. Every participating apartment must have a rate before approval.
5. Save allocation snapshots on approval.

---

## 5. User Flow – Expense Payment

1. Open an expense.
2. Select Record Payment.
3. Enter the amount paid.
4. Select payment source:
   - Operating Balance.
   - Reserve Treasury.
   - Split Payment.
5. Enter the amount from each source.
6. Select payment method.
7. Enter payment date.
8. Add optional notes or receipt attachment.
9. Confirm.

System actions:
- Create Expense Payment.
- Update expense payment status.
- Create corresponding treasury OUT transactions.
- Update supplier outstanding balance.
- Write audit log.

### Payment Status
- UNPAID: No payment.
- PARTIAL: Some amount paid.
- PAID: Fully paid.

Validation:
- Total payments must not exceed the expense amount.
- Split amounts must equal the payment amount.
- The selected account must have sufficient available funds. **(v1.1)** Otherwise an ADMIN must explicitly approve the negative balance with a reason (an overdraft approval record). An Accountant cannot proceed.

---

## 6. User Flow – Calculate Monthly Dues

(v1.1) Dues are derived on read from the source records (`v_person_monthly_dues` view). Nothing is cached, so they are always current after:
- A monthly expense is approved.
- An expense amount is changed.
- Expense participants are changed.
- An allocation method is changed.
- An expense is reversed.
- A payment allocation is posted or reversed.

Process:

1. Retrieve all approved expense allocations for the person and month.
2. Retrieve approved due adjustments.
3. Calculate total monthly dues.
4. Retrieve valid payment allocations.
5. Calculate remaining balance.
6. Update the person's monthly statement.

Formula:

Total Due = Expense Allocations + Due Adjustments

Remaining = Total Due - Valid Payment Allocations

(A positive adjustment increases the due; a negative one decreases it.)

Historical month calculations are preserved after closure in the closure person snapshots.

**(v1.1) Overpayment after an expense edit or reversal:** if a month's paid amount becomes greater than its total due, the excess is re-allocated automatically to the person's oldest outstanding months. Any remainder becomes an Extra Contribution (Reserve). A review screen is shown before confirming.

---

## 7. User Flow – Record Payment From a Person

### Step 1: Select Person
1. Open Collections.
2. Search for a person.
3. Display their apartment numbers.
4. Display total outstanding balance.
5. Display monthly dues.

### Step 2: Enter Payment
1. Enter the amount received.
2. Select payment date.
3. Select payment method.
4. Enter optional notes.

### Step 3: Allocate Payment

**Automatic Allocation**
- Sort unpaid dues by oldest accounting month.
- Allocate the payment to the oldest outstanding month first.
- Continue until the payment is exhausted.
- Classify any remaining amount as Extra Contribution.

**Manual Allocation**
- Display all months with outstanding dues.
- Enter the amount assigned to each month.
- Prevent allocation above the remaining due for each month.
- Calculate any unallocated amount as Extra Contribution.
- **(v1.1)** If the person still has outstanding dues and an amount is left unallocated, show a warning and require explicit confirmation.
- **(v1.1)** Months that have not been created cannot receive allocations.

### Step 4: Financial Classification

"Current month" = the calendar month of the payment's received date (Africa/Cairo).

For every allocation:
- Current month dues: Operating Balance (`DUES_CURRENT`).
- Previous month dues: Reserve Treasury (`DUES_ARREARS`).
- Extra Contribution: Reserve Treasury (`EXTRA_CONTRIBUTION`).

If a single payment covers multiple months, split its cash-in ledger entries according to these classifications.

### Step 5: Confirmation

Display:
- Total received.
- Amount allocated to each month.
- Extra contribution.
- Payment method.
- Total amount entering each financial account.

### Step 6: Save

Execute one database transaction:
1. Create Payment.
2. Create Payment Allocations.
3. Create Treasury Transactions.
4. Update monthly due balances.
5. Create Audit Log.
6. Generate receipt.

The sum of all cash-in entries must equal the payment amount.

---

## 8. User Flow – Treasury Operations

### Manual Deposit
1. Open Treasury.
2. Select Deposit.
3. Select destination account.
4. Enter amount.
5. Enter description.
6. Confirm.
7. Create Treasury IN transaction.

(v1.1) Manual treasury operations are ADMIN only.

### Manual Withdrawal
1. Open Treasury.
2. Select Withdrawal.
3. Select the source account (default: Reserve).
4. Enter amount.
4. Enter reason.
5. Confirm.
6. Create Treasury OUT transaction.

### Internal Transfer
1. Select Transfer.
2. Choose source account.
3. Choose destination account.
4. Enter amount.
5. Add description.
6. Confirm.

System:
- Create OUT transaction on source account.
- Create IN transaction on destination account.
- Link both using transfer_group_id.

No transfer should be counted as new revenue or expense.

---

## 9. User Flow – Monthly Closing

### Pre-Closing Review

Display:
- Total expense obligations.
- Total expenses paid.
- Unpaid supplier obligations.
- Total current month collections.
- Previous month collections.
- Outstanding resident dues.
- Operating account balance.
- Reserve balance.

### Calculate Financial Position

Operating Available Cash =
Operating Opening Balance
+ Current Month Collections
- Operating Expenses Paid
- Other Operating Cash Outflows

Reserve Balance =
Reserve Opening Balance
+ Previous Month Collections
+ Extra Contributions
+ Manual Deposits
+ Approved Surplus Transfers In
- Reserve Expenses Paid
- Reserve Withdrawals
- Approved Transfers Out

### Surplus Decision

If operating funds are available:

1. Calculate operating cash balance (from the ledger, including the opening balance).
2. Deduct all unpaid operating obligations (approved expenses not fully paid, for this month and any earlier months).
3. Display the amount eligible for transfer:
   `Transferable Surplus = max(0, Operating Balance − Unpaid Operating Obligations)`.
4. Request administrator approval. The administrator may transfer the full amount or any part of it.
5. If approved, create an internal transfer to Reserve (`SURPLUS_TRANSFER`).
6. If rejected, retain the amount in Operating Balance.

### Deficit Decision

If operating funds are insufficient:

1. Display the deficit: `Deficit = max(0, Unpaid Operating Obligations − Operating Balance)`.
2. Show available Reserve Balance.
3. Request administrator decision.
4. If approved, fund the operating account or pay the expense directly from Reserve.
5. If rejected, keep the unfunded amount visible.
6. Do not create a duplicate resident due automatically.

### Final Closing

1. Validate all financial transactions.
2. Validate payment allocations.
3. Validate expense allocations.
4. Validate treasury balances.
5. Review unpaid expenses.
6. Review outstanding resident dues.
7. Record surplus or deficit decision.
8. Save closing snapshot.
9. Change month status to CLOSED.

---

## 10. User Flow – Person Financial Statement

1. Open People.
2. Select a person.
3. Open Financial Statement.

Display:

### Summary
- Total dues.
- Total payments.
- Outstanding balance.
- Extra contributions.

### Monthly Details
- Monthly expense allocations.
- Adjustments.
- Payments received.
- Remaining balance.

### Payment History
- Receipt number.
- Payment date.
- Total amount.
- Payment method.
- Month-by-month allocation.
- Extra contribution.

### Actions
- Record Payment.
- View Receipt.
- Export PDF.
- View Historical Statement.

---

## 11. User Flow – Reverse a Financial Transaction

For an incorrectly recorded payment or expense:

1. Open the original transaction.
2. Select Reverse.
3. Enter reversal reason.
4. Review the reversal impact.
5. Confirm.

System:
- Mark the original record as reversed.
- Create compensating treasury transactions.
- Reverse linked payment allocations or expense payments.
- Recalculate affected open monthly balances.
- Preserve closed-month history through a controlled adjustment. **(v1.1) There is no reopening.** Corrections affecting a closed month are posted to the current open month with a reference to the original month.
- (v1.1) Reversals are ADMIN only.
- Record audit history.

Never delete posted financial records.

---

## 12. Main Status Definitions

### Accounting Month
- OPEN: Created but not ready for operations.
- ACTIVE: Transactions can be recorded.
- READY: Prepared for closing review.
- CLOSED: Financial snapshot finalized.

(v1.1) Allowed in READY: collections and supplier payments. Blocked in READY: creating, editing or approving expenses.

### Expense (v1.1 — two independent dimensions)
- Approval status: DRAFT / APPROVED / CANCELLED (dropped draft, kept in history) / REVERSED (approved, then reversed by ADMIN)
- Payment status (to supplier): UNPAID / PARTIAL / PAID

### Payment
- POSTED
- REVERSED

(v1.1) A draft exists only on the device confirmation screen. It is not stored.

### Treasury Transaction
(v1.1) There is no status. The ledger is append-only. A reversal is a new compensating entry linked by `reverses_transaction_id`.

---

## 13. Important Business Scenarios

### Scenario A – Person Pays Several Months
Ahmed owes:
- January: 300.
- February: 400.
- March: 350.

He pays 500.

Automatic allocation:
- January: 300.
- February: 200.
- March: 0.

The collection is classified by the original due months. The amount for prior months enters Reserve Treasury.

### Scenario B – Extra Contribution
Ahmed owes 500 and pays 700.

- 500 settles his dues.
- 200 becomes Extra Contribution.
- 200 enters Reserve Treasury.
- No resident credit balance is created.

### Scenario C – Expense Paid Partially
Elevator maintenance costs 1,000.

- 600 paid from Operating Balance.
- 400 remains unpaid.

The expense liability remains 1,000, with a supplier outstanding balance of 400.

### Scenario D – Expense Shared by Different Apartment Counts
Expense = 1,200.

Participating people:
- Ahmed: 2 apartments.
- Mohamed: 1 apartment.
- Mahmoud: 3 apartments.

Equal distribution:
- Total apartments = 6.
- Share per apartment = 200.
- Ahmed = 400.
- Mohamed = 200.
- Mahmoud = 600.

### Scenario E – Reserve Covers an Operating Deficit
- Operating available cash: 1,000.
- Operating payment required: 1,500.
- Reserve balance: 3,000.

The administrator approves using 500 from Reserve.

After the transfer:
- Operating cash = 0 after the payment.
- Reserve = 2,500.

### Scenario F – Recurring Expense Changes
January cleaning expense = 500.
February cleaning expense = 500.

The administrator changes the February expense to 600.

January remains 500. February becomes 600.

### Scenario G – Late Collection
A resident pays 400 in March for an unpaid January obligation.

- January due is reduced by 400.
- Reserve receives 400.
- March current operating collections are not increased by this late payment.
- January collection history remains identifiable.

---

## 14. Core Workflow Acceptance Tests

1. Creating a month generates recurring expenses exactly once.
2. Editing a recurring template does not alter historical monthly expenses.
3. A person with three participating apartments pays three apartment shares.
4. An excluded person has no allocation for that expense.
5. A single payment can settle multiple months.
6. Payment allocations never exceed monthly outstanding dues.
7. Extra payment is classified as building contribution.
8. Previous-month collections are classified into Reserve.
9. Current-month collections are classified into Operating.
10. Expense payment can use Operating, Reserve or both.
11. Transfers do not count as income or expense.
12. Unpaid expenses remain supplier obligations.
13. Monthly dues update automatically in open months.
14. Closing locks the historical snapshot.
15. Reversals preserve the complete audit trail.

### Scenario H – Rounding (v1.1)
Expense = 1,000, equal method, 3 participating apartments (1, 2, 3).
- Apartment 1 = 333.34, apartment 2 = 333.33, apartment 3 = 333.33. Total = 1,000.00.

### Scenario I – Late Payment Before Closing (v1.1)
February is not closed yet. On March 3 a resident pays 300 for February.
- The allocation goes to February's dues.
- 300 enters Reserve as `DUES_ARREARS`, because the received month (March) is after the due month.

### Scenario J – Overpayment After Expense Edit (v1.1)
Ahmed paid 400 for March (current month, Operating). The March expense is then reduced, so his March due becomes 300. He owes 200 for January.
- 100 excess is re-allocated to January (arrears, Reserve). A ledger transfer of 100 is made from Operating to Reserve.
- Nothing is left, so no Extra Contribution.

### Scenario K – A Resident Pays an Expense Out of Pocket (v1.1)
A resident owes 400. A 200 repair is shared by 10 apartments (20 each), so they owe 420. They pay the 200 repair themselves.
- A receipt is issued in their name for 200. It settles their oldest dues, so they now owe 220.
- The repair is recorded as spent (200) and paid by the resident.
- The treasury balances do not change.
- If they had paid more than they owed, the excess would be recorded as money owed **to them**. It can later be applied to their dues or refunded in cash (ADMIN).

### Scenario L – Budget vs Actual Spending (v1.1)
Electricity budget is 1,500. Charges are 400, then 200: spent 600, remaining 900.
- Charging another 1,000 needs confirmation. It is then recorded as 100 over budget, and residents' dues are unchanged.
- Whatever is left unspent at closing is a saving and joins the month's surplus.

---

## 15. Change Log

### v1.1 — 2026-11-03
- Recurring generation from the Template, with apartment counts recomputed and DRAFT output.
- Method 2/3 totals are computed. Rounding rule. Expense approval flow.
- Current-month classification by received date.
- Manual allocation warning; no allocation to months that do not exist yet.
- Surplus and deficit formulas; partial surplus transfer.
- Overdraft requires ADMIN approval.
- No month reopening. READY rules. Statuses reconciled with the schema.
- Overpayment re-allocation rule. Scenarios H–J.

---

**End of User Flows – Version 1.1**