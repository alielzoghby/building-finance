import { sql } from 'kysely';
import { Money } from '@bfm/domain';
import type { AnnualReportDto, ArrearsReportDto, DashboardDto, TreasuryReportDto } from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { AccountType } from '../../db/types';
import { loadLedger, type LedgerRow } from '../closing/service';
import { isOverdue, lastBackupAt } from '../backup/service';
import { monthEnd } from '../expenses/shared';
import { today } from '../treasury/ledger';

const str = (m: Money) => Money.toDecimalString(m);
const p = (s: string | null | undefined) => Money.parse(s ?? '0');
const sum = (xs: Money[]) => Money.sum(xs);
const signed = (r: LedgerRow) => (r.direction === 'IN' ? r.amount : Money.subtract(Money.zero, r.amount));
const balanceUpTo = (rows: LedgerRow[], account: AccountType, date: string) =>
  sum(rows.filter((r) => r.account === account && r.date <= date).map(signed));

/** Dues per person per month for the whole building (view, filtered by building). */
function buildingDues(db: Database, buildingId: string) {
  return db
    .selectFrom('v_person_monthly_dues as v')
    .innerJoin('accounting_months as m', 'm.id', 'v.accounting_month_id')
    .innerJoin('persons as pr', 'pr.id', 'v.person_id')
    .select([
      'v.person_id',
      'pr.full_name',
      'pr.phone',
      'v.accounting_month_id',
      'm.year',
      'm.month',
      'm.period_type',
      'v.total_due',
      'v.paid_amount',
      'v.remaining_amount',
    ])
    .where('m.building_id', '=', buildingId);
}

export async function getArrears(db: Database, buildingId: string): Promise<ArrearsReportDto> {
  const rows = await buildingDues(db, buildingId)
    .where('v.remaining_amount', '>', '0')
    .orderBy('m.period_type')
    .orderBy('m.year')
    .orderBy('m.month')
    .execute();
  const byPerson = new Map<string, ArrearsReportDto['persons'][number] & { _total: Money }>();
  for (const r of rows) {
    const e = byPerson.get(r.person_id) ?? { personId: r.person_id, personName: r.full_name, phone: r.phone, outstanding: '', months: [], _total: Money.zero };
    e.months.push({ monthId: r.accounting_month_id, year: r.year, month: r.month, isOpening: r.period_type === 'OPENING', remaining: r.remaining_amount });
    e._total = Money.add(e._total, p(r.remaining_amount));
    byPerson.set(r.person_id, e);
  }
  const persons = [...byPerson.values()]
    .sort((a, b) => b._total - a._total)
    .map(({ _total, ...rest }) => ({ ...rest, outstanding: str(_total) }));
  return { total: str(sum(persons.map((x) => p(x.outstanding)))), persons };
}

export async function getDashboard(db: Database, buildingId: string): Promise<DashboardDto> {
  const balances = await db.selectFrom('v_account_balances').select(['account_type', 'balance']).where('building_id', '=', buildingId).execute();
  const bal = (t: AccountType) => balances.find((b) => b.account_type === t)?.balance ?? '0.00';

  const t = today();
  const months = await db
    .selectFrom('accounting_months')
    .selectAll()
    .where('building_id', '=', buildingId)
    .where('period_type', '=', 'REGULAR')
    .orderBy('year', 'desc')
    .orderBy('month', 'desc')
    .execute();
  const current =
    months.find((m) => m.year === Number(t.slice(0, 4)) && m.month === Number(t.slice(5, 7))) ?? months.find((m) => m.status !== 'CLOSED') ?? null;

  let currentMonth: DashboardDto['currentMonth'] = null;
  if (current) {
    const dues = await db.selectFrom('v_person_monthly_dues').selectAll().where('accounting_month_id', '=', current.id).execute();
    const exp = await db
      .selectFrom('monthly_expenses as e')
      .select([
        'e.approval_status',
        'e.total_amount',
        (eb) =>
          eb
            .selectFrom('expense_payments as x')
            .select((x) => x.fn.coalesce(x.fn.sum<string>('x.amount'), sql<string>`0`).as('s'))
            .whereRef('x.expense_id', '=', 'e.id')
            .where('x.status', '=', 'POSTED')
            .as('spent'),
      ])
      .where('e.accounting_month_id', '=', current.id)
      .execute();
    const approved = exp.filter((e) => e.approval_status === 'APPROVED');
    currentMonth = {
      monthId: current.id,
      year: current.year,
      month: current.month,
      status: current.status,
      totalDue: str(sum(dues.map((d) => p(d.total_due)))),
      collected: str(sum(dues.map((d) => p(d.paid_amount)))),
      remaining: str(sum(dues.map((d) => p(d.remaining_amount)))),
      budget: str(sum(approved.map((e) => p(e.total_amount)))),
      spent: str(sum(approved.map((e) => p(e.spent)))),
      drafts: exp.filter((e) => e.approval_status === 'DRAFT').length,
    };
  }

  const arrears = await getArrears(db, buildingId);
  const credits = await db.selectFrom('v_resident_credit_balances').select('balance').where('building_id', '=', buildingId).execute();
  const recent = await db
    .selectFrom('payments as pay')
    .innerJoin('persons as pr', 'pr.id', 'pay.person_id')
    .select(['pay.id', 'pay.receipt_number', 'pr.full_name', 'pay.total_amount', 'pay.received_at', 'pay.kind', 'pay.status'])
    .where('pay.building_id', '=', buildingId)
    .orderBy('pay.created_at', 'desc')
    .limit(5)
    .execute();
  const last = await db
    .selectFrom('monthly_closures as c')
    .innerJoin('accounting_months as m', 'm.id', 'c.accounting_month_id')
    .select(['m.id', 'm.year', 'm.month', 'c.surplus_amount', 'c.surplus_transferred_amount', 'c.deficit_amount', 'c.deficit_covered_amount'])
    .where('m.building_id', '=', buildingId)
    .orderBy('m.year', 'desc')
    .orderBy('m.month', 'desc')
    .executeTakeFirst();
  const people = await db
    .selectFrom('persons as pr')
    .leftJoin('apartment_assignments as aa', (j) =>
      j
        .onRef('aa.person_id', '=', 'pr.id')
        .on('aa.valid_from', '<=', t)
        .on((eb) => eb.or([eb('aa.valid_to', 'is', null), eb('aa.valid_to', '>=', t)])),
    )
    .leftJoin('apartments as ap', 'ap.id', 'aa.apartment_id')
    .select(['pr.id', 'pr.full_name', 'ap.apartment_number', 'ap.sort_order'])
    .where('pr.building_id', '=', buildingId)
    .where('pr.status', '=', 'ACTIVE')
    .orderBy('ap.sort_order')
    .execute();
  const owed = new Map(arrears.persons.map((x) => [x.personId, x.outstanding]));
  type ResidentRow = DashboardDto['residents'][number] & { order: number };
  const residentMap = new Map<string, ResidentRow>();
  for (const r of people) {
    const e: ResidentRow = residentMap.get(r.id) ?? {
      personId: r.id,
      personName: r.full_name,
      apartments: [],
      outstanding: owed.get(r.id) ?? '0.00',
      order: r.sort_order ?? Number.MAX_SAFE_INTEGER,
    };
    if (r.apartment_number) e.apartments.push(r.apartment_number);
    residentMap.set(r.id, e);
  }
  for (const x of arrears.persons) {
    if (!residentMap.has(x.personId))
      residentMap.set(x.personId, { personId: x.personId, personName: x.personName, apartments: [], outstanding: x.outstanding, order: Number.MAX_SAFE_INTEGER });
  }
  const residents = [...residentMap.values()]
    .filter((r) => r.apartments.length > 0 || p(r.outstanding) !== 0)
    .sort((a, b) => a.order - b.order || a.personName.localeCompare(b.personName, 'ar'))
    .map(({ order: _o, ...r }) => r);

  const drafts = await db
    .selectFrom('monthly_expenses as e')
    .innerJoin('accounting_months as m', 'm.id', 'e.accounting_month_id')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('m.building_id', '=', buildingId)
    .where('e.approval_status', '=', 'DRAFT')
    .executeTakeFirstOrThrow();

  return {
    balances: { operating: bal('OPERATING'), reserve: bal('RESERVE') },
    currentMonth,
    totalOutstanding: arrears.total,
    topDebtors: arrears.persons.slice(0, 5).map((x) => ({ personId: x.personId, personName: x.personName, outstanding: x.outstanding, months: x.months.length })),
    residents,
    residentCreditsTotal: str(sum(credits.map((c) => p(c.balance)))),
    recentPayments: recent.map((r) => ({
      id: r.id,
      receiptNumber: r.receipt_number,
      personName: r.full_name,
      amount: r.total_amount,
      receivedAt: r.received_at.toISOString(),
      kind: r.kind,
      status: r.status,
    })),
    lastClosure: last
      ? {
          monthId: last.id,
          year: last.year,
          month: last.month,
          surplus: last.surplus_amount,
          transferred: last.surplus_transferred_amount,
          deficit: last.deficit_amount,
          covered: last.deficit_covered_amount,
        }
      : null,
    alerts: {
      drafts: Number(drafts.n),
      negativeAccounts: balances.filter((b) => p(b.balance) < 0).map((b) => b.account_type),
      monthsReady: months.filter((m) => m.status === 'READY').length,
      backupOverdue: isOverdue(await lastBackupAt(db)),
    },
  };
}

export async function getAnnual(db: Database, buildingId: string, year: number): Promise<AnnualReportDto> {
  const months = await db
    .selectFrom('accounting_months as m')
    .leftJoin('monthly_closures as c', 'c.accounting_month_id', 'm.id')
    .select(['m.id', 'm.year', 'm.month', 'm.status', 'c.surplus_transferred_amount', 'c.deficit_covered_amount'])
    .where('m.building_id', '=', buildingId)
    .where('m.period_type', '=', 'REGULAR')
    .where('m.year', '=', year)
    .orderBy('m.month')
    .execute();
  const ledger = await loadLedger(db, buildingId);
  const dues = await buildingDues(db, buildingId).where('m.year', '=', year).where('m.period_type', '=', 'REGULAR').execute();
  const expenses = await db
    .selectFrom('monthly_expenses as e')
    .innerJoin('accounting_months as m', 'm.id', 'e.accounting_month_id')
    .select([
      'e.accounting_month_id',
      'e.total_amount',
      (eb) =>
        eb
          .selectFrom('expense_payments as x')
          .select((x) => x.fn.coalesce(x.fn.sum<string>('x.amount'), sql<string>`0`).as('s'))
          .whereRef('x.expense_id', '=', 'e.id')
          .where('x.status', '=', 'POSTED')
          .as('spent'),
    ])
    .where('m.building_id', '=', buildingId)
    .where('m.year', '=', year)
    .where('e.approval_status', '=', 'APPROVED')
    .execute();

  const rows = months.map((m) => {
    const d = dues.filter((x) => x.accounting_month_id === m.id);
    const e = expenses.filter((x) => x.accounting_month_id === m.id);
    const end = monthEnd(m);
    return {
      monthId: m.id,
      month: m.month,
      status: m.status,
      totalDues: str(sum(d.map((x) => p(x.total_due)))),
      collected: str(sum(d.map((x) => p(x.paid_amount)))),
      outstanding: str(sum(d.map((x) => p(x.remaining_amount)))),
      expensesApproved: str(sum(e.map((x) => p(x.total_amount)))),
      spent: str(sum(e.map((x) => p(x.spent)))),
      operatingAtMonthEnd: str(balanceUpTo(ledger, 'OPERATING', end)),
      reserveAtMonthEnd: str(balanceUpTo(ledger, 'RESERVE', end)),
      surplusTransferred: m.surplus_transferred_amount,
      deficitCovered: m.deficit_covered_amount,
    };
  });
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const extra = sum(
    ledger.filter((r) => r.type === 'EXTRA_CONTRIBUTION' && r.direction === 'IN' && r.date >= yearStart && r.date <= yearEnd).map((r) => r.amount),
  );
  const tot = (k: 'totalDues' | 'collected' | 'outstanding' | 'expensesApproved' | 'spent') => str(sum(rows.map((r) => p(r[k]))));
  return {
    year,
    months: rows,
    totals: {
      totalDues: tot('totalDues'),
      collected: tot('collected'),
      outstanding: tot('outstanding'),
      expensesApproved: tot('expensesApproved'),
      spent: tot('spent'),
      extraContributions: str(extra),
    },
  };
}

/** Movements of both accounts over a period, grouped by type (reversals are shown as their own type). */
export async function getTreasuryReport(db: Database, buildingId: string, from: string, to: string): Promise<TreasuryReportDto> {
  const ledger = await loadLedger(db, buildingId);
  const accounts: AccountType[] = ['OPERATING', 'RESERVE'];
  return {
    from,
    to,
    accounts: accounts.map((account) => {
      const rows = ledger.filter((r) => r.account === account);
      const opening = sum(rows.filter((r) => r.date < from).map(signed));
      const period = rows.filter((r) => r.date >= from && r.date <= to);
      const group = (dir: 'IN' | 'OUT') => {
        const m = new Map<string, Money>();
        for (const r of period.filter((x) => x.direction === dir)) m.set(r.type, Money.add(m.get(r.type) ?? Money.zero, r.amount));
        return [...m].map(([type, amount]) => ({ type, amount: str(amount) }));
      };
      const totalIn = sum(period.filter((r) => r.direction === 'IN').map((r) => r.amount));
      const totalOut = sum(period.filter((r) => r.direction === 'OUT').map((r) => r.amount));
      return {
        account,
        opening: str(opening),
        inflows: group('IN'),
        outflows: group('OUT'),
        totalIn: str(totalIn),
        totalOut: str(totalOut),
        closing: str(Money.subtract(Money.add(opening, totalIn), totalOut)),
      };
    }),
  };
}
