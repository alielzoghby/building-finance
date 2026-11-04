import { router } from 'expo-router';
import { Text } from 'react-native';
import { periodLabel } from '@/features/payments/labels';
import { useArrears } from '@/features/reports/api';
import { buildHtml, exportPdf } from '@/features/reports/pdf';
import { errorMessage } from '@/lib/errors';
import { formatMoney, today } from '@/lib/format';
import { Avatar, Button, Card, EmptyState, ErrorState, ListRow, LoadingState, Screen, StatCard } from '@/ui/components';
import { colors, START } from '@/ui/theme';

export default function ArrearsReportScreen() {
  const q = useArrears();
  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const r = q.data;

  const pdf = () =>
    exportPdf(
      buildHtml('تقرير المتأخرات', `حتى ${today()}`, [
        { title: 'الإجمالي', lines: [['إجمالي المتأخرات', formatMoney(r.total)]] },
        {
          title: 'التفاصيل',
          table: {
            head: ['الاسم', 'التليفون', 'الشهور', 'المتأخر'],
            rows: r.persons.map((p) => [p.personName, p.phone ?? '—', p.months.map(periodLabel).join('، '), formatMoney(p.outstanding)]),
          },
        },
      ]),
      'تقرير المتأخرات',
    );

  return (
    <Screen>
      <StatCard label="إجمالي المتأخرات" value={formatMoney(r.total)} icon="alert-circle-outline" tone={r.persons.length ? 'danger' : 'neutral'} />
      <Button title="تصدير PDF" icon="document-text-outline" variant="secondary" onPress={() => void pdf()} />
      {r.persons.length === 0 ? <EmptyState icon="checkmark-done-outline" title="مفيش متأخرات" hint="كل السكان مسددين." /> : null}
      {r.persons.map((p) => (
        <Card key={p.personId}>
          <ListRow
            left={<Avatar name={p.personName} />}
            title={p.personName}
            subtitle={p.phone ?? undefined}
            right={<Text style={{ color: colors.danger, fontWeight: '800' }}>{formatMoney(p.outstanding)}</Text>}
            onPress={() => router.push({ pathname: '/people/statement/[id]', params: { id: p.personId } })}
          />
          <Text style={{ color: colors.textMuted, textAlign: START }}>
            {p.months.map((m) => `${periodLabel(m)}: ${formatMoney(m.remaining)}`).join(' · ')}
          </Text>
        </Card>
      ))}
    </Screen>
  );
}
