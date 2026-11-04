import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { monthStatusLabels } from '@/features/expenses/labels';
import { useAnnual } from '@/features/reports/api';
import { buildHtml, exportPdf } from '@/features/reports/pdf';
import { errorMessage } from '@/lib/errors';
import { formatMoney, monthLabel } from '@/lib/format';
import { Badge, Button, Card, EmptyState, ErrorState, Ionicons, KeyValue, LoadingState, Screen, SectionTitle } from '@/ui/components';
import { colors, font, START } from '@/ui/theme';

export default function AnnualReportScreen() {
  const params = useLocalSearchParams<{ year?: string }>();
  const [year, setYear] = useState(Number(params.year) || new Date().getFullYear());
  const q = useAnnual(year);

  const header = (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 24 }}>
      <Pressable onPress={() => setYear(year - 1)} hitSlop={12}>
        <Ionicons name="chevron-forward" size={24} color={colors.primary} />
      </Pressable>
      <Text style={{ fontSize: font.xl, fontWeight: '800', color: colors.text }}>{year}</Text>
      <Pressable onPress={() => setYear(year + 1)} hitSlop={12}>
        <Ionicons name="chevron-back" size={24} color={colors.primary} />
      </Pressable>
    </View>
  );

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const r = q.data;

  const pdf = () =>
    exportPdf(
      buildHtml(`التقرير السنوي ${r.year}`, 'حسابات العمارة', [
        {
          title: 'الإجماليات',
          lines: [
            ['إجمالي المستحق', formatMoney(r.totals.totalDues)],
            ['المحصّل', formatMoney(r.totals.collected)],
            ['المتأخر', formatMoney(r.totals.outstanding)],
            ['المصروفات المعتمدة', formatMoney(r.totals.expensesApproved)],
            ['المصروف فعلاً', formatMoney(r.totals.spent)],
            ['مساهمات إضافية', formatMoney(r.totals.extraContributions)],
          ],
        },
        {
          title: 'الشهور',
          table: {
            head: ['الشهر', 'المستحق', 'المحصّل', 'المصروف', 'التشغيلي آخر الشهر', 'الحصالة آخر الشهر'],
            rows: r.months.map((m) => [
              monthLabel(r.year, m.month),
              formatMoney(m.totalDues),
              formatMoney(m.collected),
              formatMoney(m.spent),
              formatMoney(m.operatingAtMonthEnd),
              formatMoney(m.reserveAtMonthEnd),
            ]),
          },
        },
      ]),
      `التقرير السنوي ${r.year}`,
    );

  return (
    <Screen>
      {header}
      {r.months.length === 0 ? (
        <EmptyState icon="calendar-outline" title="مفيش شهور في السنة دي" />
      ) : (
        <>
          <Card>
            <SectionTitle>الإجماليات</SectionTitle>
            <KeyValue label="إجمالي المستحق" value={formatMoney(r.totals.totalDues)} />
            <KeyValue label="المحصّل" value={formatMoney(r.totals.collected)} />
            <KeyValue label="المتأخر" value={formatMoney(r.totals.outstanding)} valueColor={colors.danger} />
            <KeyValue label="المصروفات المعتمدة" value={formatMoney(r.totals.expensesApproved)} />
            <KeyValue label="المصروف فعلاً" value={formatMoney(r.totals.spent)} />
            <KeyValue label="مساهمات إضافية" value={formatMoney(r.totals.extraContributions)} />
          </Card>
          <Button title="تصدير PDF" icon="document-text-outline" variant="secondary" onPress={() => void pdf()} />
          <SectionTitle>تطور الحصالة والتشغيلي</SectionTitle>
          {r.months.map((m) => (
            <Card key={m.monthId}>
              <SectionTitle action={<Badge label={monthStatusLabels[m.status as keyof typeof monthStatusLabels]?.label ?? m.status} tone="neutral" />}>
                {monthLabel(r.year, m.month)}
              </SectionTitle>
              <KeyValue label="المحصّل / المستحق" value={`${formatMoney(m.collected)} / ${formatMoney(m.totalDues)}`} />
              <KeyValue label="المصروف / الميزانية" value={`${formatMoney(m.spent)} / ${formatMoney(m.expensesApproved)}`} />
              <KeyValue label="الحصالة آخر الشهر" value={formatMoney(m.reserveAtMonthEnd)} bold />
              <KeyValue label="التشغيلي آخر الشهر" value={formatMoney(m.operatingAtMonthEnd)} />
              <Text onPress={() => router.push({ pathname: '/reports/monthly/[id]', params: { id: m.monthId } })} style={{ color: colors.primary, fontWeight: '700', textAlign: START }}>
                التقرير الشهري
              </Text>
            </Card>
          ))}
        </>
      )}
    </Screen>
  );
}
