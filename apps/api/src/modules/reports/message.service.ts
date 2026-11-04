import { sql } from 'kysely';
import { Money } from '@bfm/domain';
import { DEFAULT_MESSAGE_SETTINGS, MessageSettingsSchema, type MessageSettings, type MonthlyMessageDto } from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { CurrentUser } from '../../platform/context';
import { writeAudit } from '../../platform/audit';
import { loadMonth } from '../expenses/shared';

/** "146" for whole pounds, "146.50" otherwise (English digits, approved 2026-11-04). */
export function fmt(m: Money): string {
  return m % 100 === 0 ? String(m / 100) : Money.toDecimalString(m);
}

/** 146.15 → 147.00 (whole pounds, rounded up). */
export function ceilPound(m: Money): Money {
  return (Math.ceil(m / 100) * 100) as Money;
}

export async function getMessageSettings(db: Database, buildingId: string): Promise<MessageSettings> {
  const row = await db.selectFrom('message_settings').select('config').where('building_id', '=', buildingId).executeTakeFirst();
  if (!row) return DEFAULT_MESSAGE_SETTINGS;
  const parsed = MessageSettingsSchema.safeParse(row.config);
  return parsed.success ? parsed.data : DEFAULT_MESSAGE_SETTINGS;
}

export async function saveMessageSettings(db: Database, me: CurrentUser, config: MessageSettings): Promise<void> {
  await db
    .insertInto('message_settings')
    .values({ building_id: me.buildingId, config: JSON.stringify(config), updated_by: me.id })
    .onConflict((oc) => oc.column('building_id').doUpdateSet({ config: JSON.stringify(config), updated_by: me.id, updated_at: new Date() }))
    .execute();
  await writeAudit(db, {
    buildingId: me.buildingId,
    userId: me.id,
    entityType: 'message_settings',
    entityId: me.buildingId,
    action: 'UPDATE',
    newValues: config,
  });
}

export async function listTemplates(db: Database, buildingId: string) {
  return db.selectFrom('expense_templates').select(['id', 'name']).where('building_id', '=', buildingId).orderBy('name').execute();
}

async function previousMonth(db: Database, buildingId: string, year: number, month: number) {
  return db
    .selectFrom('accounting_months')
    .select(['id', 'year', 'month'])
    .where('building_id', '=', buildingId)
    .where('period_type', '=', 'REGULAR')
    .where((eb) => eb.or([eb('year', '<', year), eb.and([eb('year', '=', year), eb('month', '<', month)])]))
    .orderBy('year', 'desc')
    .orderBy('month', 'desc')
    .executeTakeFirst();
}

/**
 * Monthly WhatsApp message (approved 2026-11-04):
 *  - spending list of `spendMonth` (actual spent; budget if nothing was spent yet), per-line display settings;
 *  - dues of `duesMonth` per apartment, grouping apartments with identical lines; a line can use a fixed
 *    per-apartment amount for the message (e.g. water 70) instead of the real dues.
 */
export async function buildMonthlyMessage(
  db: Database,
  buildingId: string,
  duesMonthId: string,
  spendMonthId?: string,
): Promise<MonthlyMessageDto> {
  const settings = await getMessageSettings(db, buildingId);
  const dues = await loadMonth(db, buildingId, duesMonthId);
  const spend = spendMonthId ? await loadMonth(db, buildingId, spendMonthId) : await previousMonth(db, buildingId, dues.year, dues.month);
  const lineOf = (templateId: string | null) => (templateId ? settings.lines[templateId] : undefined);
  const out: string[] = [];
  if (settings.greeting) out.push(settings.greeting, '');

  // ---- Spending list ----
  if (spend) {
    const expenses = await db
      .selectFrom('monthly_expenses as e')
      .select([
        'e.name',
        'e.template_id',
        'e.total_amount',
        (eb) =>
          eb
            .selectFrom('expense_payments as x')
            .select((x) => x.fn.coalesce(x.fn.sum<string>('x.amount'), sql<string>`0`).as('s'))
            .whereRef('x.expense_id', '=', 'e.id')
            .where('x.status', '=', 'POSTED')
            .as('spent'),
      ])
      .where('e.accounting_month_id', '=', spend.id)
      .where('e.approval_status', '=', 'APPROVED')
      .orderBy('e.created_at')
      .orderBy('e.name')
      .execute();
    out.push(`*مصاريف شهر ${spend.month}`);
    for (const e of expenses) {
      const s = lineOf(e.template_id);
      if (s?.spendingDisplay === 'HIDDEN') continue;
      const label = s?.label || e.name;
      const spent = Money.parse(e.spent ?? '0');
      const amount = spent > 0 ? spent : Money.parse(e.total_amount);
      const note = s?.note ? ` ${s.note}` : '';
      out.push(s?.spendingDisplay === 'NAME_ONLY' ? `- ${label}${note}` : `- ${label} ${fmt(amount)}${note}`);
    }
    out.push('');
  }

  // ---- Dues per apartment ----
  const allocations = await db
    .selectFrom('expense_allocations as al')
    .innerJoin('monthly_expenses as e', 'e.id', 'al.expense_id')
    .innerJoin('apartments as a', 'a.id', 'al.apartment_id')
    .innerJoin('persons as p', 'p.id', 'al.person_id')
    .select(['al.apartment_id', 'a.apartment_number', 'a.sort_order', 'al.person_id', 'p.full_name', 'e.id as expense_id', 'e.template_id', 'e.name', 'al.allocated_amount'])
    .where('e.accounting_month_id', '=', dues.id)
    .where('e.approval_status', '=', 'APPROVED')
    .orderBy('a.sort_order')
    .orderBy('e.created_at')
    .orderBy('e.name')
    .execute();

  interface Part { key: string; label: string; amount: Money; fixed: boolean }
  const byApartment = new Map<string, { number: string; personId: string; personName: string; parts: Part[] }>();
  for (const r of allocations) {
    const s = lineOf(r.template_id);
    const fixed = s?.perApartment === 'FIXED' && !!s.fixedAmount;
    const entry = byApartment.get(r.apartment_id) ?? { number: r.apartment_number, personId: r.person_id, personName: r.full_name, parts: [] };
    entry.parts.push({
      key: r.template_id ?? r.expense_id,
      label: s?.label || r.name,
      amount: fixed ? Money.parse(s!.fixedAmount!) : Money.parse(r.allocated_amount),
      fixed,
    });
    byApartment.set(r.apartment_id, entry);
  }

  // Group apartments that share the same lines. Rounding remainders (piastres given to the first apartments)
  // must not split a group, so amounts within 1 pound per line count as the same (approved 2026-11-04).
  // Each line shows its most common per-apartment amount; a person's group total = count × per-apartment.
  type Apt = { number: string; personId: string; personName: string; parts: Part[] };
  const composition = (a: Apt) => a.parts.map((x) => `${x.key}:${x.fixed}`).sort().join('|');
  const amountOf = (a: Apt, key: string) => a.parts.find((x) => x.key === key)!.amount;
  const clusters: { comp: string; first: Apt; apartments: Apt[] }[] = [];
  for (const a of byApartment.values()) {
    const comp = composition(a);
    const near = (c: (typeof clusters)[number]) => a.parts.every((x) => Math.abs(x.amount - amountOf(c.first, x.key)) <= 100);
    const c = clusters.find((x) => x.comp === comp && near(x));
    if (c) c.apartments.push(a);
    else clusters.push({ comp, first: a, apartments: [a] });
  }
  const mode = (values: Money[]): Money => {
    const counts = new Map<Money, number>();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    return [...counts.entries()].sort((x, y) => y[1] - x[1] || y[0] - x[0])[0]![0];
  };
  const list = clusters.map((c) => ({
    apartments: c.apartments,
    parts: c.first.parts.map((p) => ({ ...p, amount: mode(c.apartments.map((a) => amountOf(a, p.key))) })),
  }));
  const singlePerson = (g: (typeof list)[number]) => new Set(g.apartments.map((a) => a.personId)).size === 1;
  const largest = list.filter((g) => !singlePerson(g)).reduce((m, g) => Math.max(m, g.apartments.length), 0);

  out.push(`إجمالي المطلوب ${dues.month} :`);
  const ordered = [...list].sort((a, b) => Number(singlePerson(b)) - Number(singlePerson(a)) || a.apartments.length - b.apartments.length);
  let restUsed = false;
  for (const g of ordered) {
    const n = g.apartments.length;
    const dueParts = g.parts.filter((x) => !x.fixed);
    const fixedParts = g.parts.filter((x) => x.fixed);
    // Message amounts are rounded UP to whole pounds (approved 2026-11-04); the real dues are unchanged.
    const dueSum = ceilPound(Money.sum(dueParts.map((x) => x.amount)));
    const fixedAmounts = fixedParts.map((x) => ceilPound(x.amount));
    const total = Money.add(dueSum, Money.sum(fixedAmounts));
    const segments: string[] = [];
    if (dueParts.length) segments.push(`${fmt(dueSum)} (${dueParts.map((x) => x.label).join(' و')})`);
    fixedParts.forEach((f, i) => segments.push(`${fmt(fixedAmounts[i]!)} (${f.label})`));
    const breakdown = segments.length > 1 ? `${segments.join(' + ')} = ${fmt(total)} جنيها لكل شقة` : `${segments[0]} = ${fmt(total)} جنيها لكل شقة`;

    let label: string;
    let suffix = '';
    if (singlePerson(g) && list.length > 1) {
      const name = g.apartments[0]!.personName;
      label = n > 1 ? `شقق ${name} (${n})` : `شقة ${name}`;
      if (n > 1) suffix = `، بإجمالي ${fmt(Money.multiply(total, n))} جنيها للـ ${n} شقق`;
    } else if (list.length === 1) {
      label = 'كل الشقق';
    } else if (n === largest && !restUsed) {
      label = 'باقي الشقق';
      restUsed = true;
    } else {
      label = `الشقق ${g.apartments.map((a) => a.number).join('، ')}`;
    }
    out.push(`- ${label}: ${breakdown}${suffix}`);
  }
  if (list.length === 0) out.push('- لسه مفيش مصروفات معتمدة للشهر ده');
  if (settings.footer) out.push('', settings.footer);

  return {
    text: out.join('\n'),
    spendMonth: spend ? { id: spend.id, year: spend.year, month: spend.month } : null,
    duesMonth: { id: dues.id, year: dues.year, month: dues.month },
    templates: (await listTemplates(db, buildingId)).map((t) => ({ templateId: t.id, name: t.name })),
  };
}
