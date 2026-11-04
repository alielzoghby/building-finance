import { Money } from '@bfm/domain';
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { useMonthExpenses, useMonths } from '@/features/expenses/api';
import { SupplierPayments } from '@/features/payments/SupplierPayments';
import { errorMessage } from '@/lib/errors';
import { formatMoney, monthLabel } from '@/lib/format';
import { Badge, Body, Button, Choices, EmptyState, ErrorState, IconCircle, ListRow, LoadingState, Screen, SectionTitle } from '@/ui/components';
import { colors } from '@/ui/theme';

/** Record spending on any approved expense of an open month, straight from the dashboard. */
export default function SpendScreen() {
  const months = useMonths();
  const open = (months.data ?? []).filter((m) => m.periodType === 'REGULAR' && m.status !== 'CLOSED');
  const [monthId, setMonthId] = useState<string | undefined>();
  const [expenseId, setExpenseId] = useState<string | null>(null);

  useEffect(() => {
    if (!monthId && open.length) setMonthId(newest(open).id);
  }, [monthId, open]);

  const expenses = useMonthExpenses(monthId ?? '');

  if (months.isLoading) return <LoadingState />;
  if (months.isError) return <ErrorState message={errorMessage(months.error)} onRetry={() => void months.refetch()} />;
  if (!open.length) return <EmptyState title="مفيش شهر مفتوح" hint="افتح الشهر من تاب الشهور الأول." icon="calendar-outline" />;

  if (expenseId) {
    const e = expenses.data?.find((x) => x.id === expenseId);
    return (
      <Screen>
        <Button title="رجوع لقائمة البنود" icon="arrow-forward-outline" variant="ghost" onPress={() => setExpenseId(null)} />
        {e ? <SectionTitle>{e.name}</SectionTitle> : null}
        <SupplierPayments expenseId={expenseId} />
      </Screen>
    );
  }

  const approved = (expenses.data ?? []).filter((e) => e.approvalStatus === 'APPROVED');
  return (
    <Screen>
      {open.length > 1 ? (
        <Choices
          value={monthId ?? ''}
          options={open.map((m) => ({ value: m.id, label: monthLabel(m.year, m.month) }))}
          onChange={(v) => setMonthId(v)}
        />
      ) : (
        <SectionTitle>{monthLabel(open[0]!.year, open[0]!.month)}</SectionTitle>
      )}
      <Body muted>اختار البند اللي اتصرف عليه، وسجّل المبلغ اللي اتدفع فعلاً.</Body>
      {expenses.isLoading ? <LoadingState /> : null}
      {!expenses.isLoading && !approved.length ? <EmptyState title="مفيش بنود معتمدة في الشهر ده" hint="اعتمد المصروفات الأول من صفحة الشهر." /> : null}
      {approved.map((e) => {
        const budget = Money.parse(e.totalAmount);
        const spent = Money.parse(e.spentAmount);
        const over = spent > budget;
        return (
          <ListRow
            key={e.id}
            left={<IconCircle icon={e.expenseType === 'RECURRING' ? 'repeat-outline' : 'receipt-outline'} />}
            title={e.name}
            subtitle={`المحدد ${formatMoney(e.totalAmount)} · المصروف ${formatMoney(e.spentAmount)}`}
            right={
              over ? (
                <Badge label={`تجاوز ${formatMoney(Money.toDecimalString(Money.subtract(spent, budget)))}`} tone="danger" />
              ) : spent === budget ? (
                <Badge label="اتصرف" tone="success" />
              ) : (
                <Text style={{ color: colors.primary, fontWeight: '700' }}>{formatMoney(Money.toDecimalString(Money.subtract(budget, spent)))}</Text>
              )
            }
            onPress={() => setExpenseId(e.id)}
          />
        );
      })}
    </Screen>
  );
}

function newest<T extends { year: number; month: number }>(list: T[]): T {
  return list.reduce((a, b) => (b.year * 12 + b.month > a.year * 12 + a.month ? b : a));
}
