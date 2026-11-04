import { router } from 'expo-router';
import { useMonths } from '@/features/expenses/api';
import { monthStatusLabels } from '@/features/expenses/labels';
import { monthLabel } from '@/lib/format';
import { Badge, Body, IconCircle, ListRow, Screen, SectionTitle } from '@/ui/components';

export default function ReportsScreen() {
  const months = useMonths();
  const year = new Date().getFullYear();
  return (
    <Screen>
      <ListRow left={<IconCircle icon="alert-circle-outline" />} title="المتأخرات" subtitle="مين عليه فلوس ومن أنهي شهور" onPress={() => router.push('/reports/arrears')} />
      <ListRow left={<IconCircle icon="stats-chart-outline" />} title="التقرير السنوي" subtitle="كل شهور السنة وتطور الحصالة" onPress={() => router.push({ pathname: '/reports/annual', params: { year: String(year) } })} />
      <ListRow left={<IconCircle icon="swap-vertical-outline" />} title="تقرير الخزينة" subtitle="الداخل والخارج من كل حساب خلال فترة" onPress={() => router.push('/reports/treasury')} />

      <SectionTitle>التقرير الشهري</SectionTitle>
      {months.data?.length === 0 ? <Body muted>مفيش شهور لسه.</Body> : null}
      {months.data?.map((m) => (
        <ListRow
          key={m.id}
          left={<IconCircle icon="calendar-outline" />}
          title={monthLabel(m.year, m.month)}
          right={<Badge label={monthStatusLabels[m.status].label} tone={m.status === 'CLOSED' ? 'neutral' : 'info'} />}
          onPress={() => router.push({ pathname: '/reports/monthly/[id]', params: { id: m.id } })}
        />
      ))}
    </Screen>
  );
}
