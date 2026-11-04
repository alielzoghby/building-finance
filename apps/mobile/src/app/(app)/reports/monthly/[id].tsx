import { router, useLocalSearchParams } from 'expo-router';
import type { ClosingFiguresDto } from '@bfm/contracts';
import { useMonthDues } from '@/features/dues/api';
import { useClosingPreview, useClosure, useMonth } from '@/features/expenses/api';
import { ClosingFigures } from '@/features/expenses/ClosingFigures';
import { buildHtml, exportPdf } from '@/features/reports/pdf';
import { errorMessage } from '@/lib/errors';
import { formatMoney, monthLabel } from '@/lib/format';
import { Avatar, Badge, Banner, Button, Card, ErrorState, KeyValue, ListRow, LoadingState, Screen, SectionTitle } from '@/ui/components';
import { colors } from '@/ui/theme';

function figureLines(f: ClosingFiguresDto): [string, string][] {
  return [
    ['المحدد للبنود', formatMoney(f.totalExpensesApproved)],
    ['المصروف فعلاً', formatMoney(f.totalExpensesSpent)],
    ['توفير البنود', formatMoney(f.budgetSavings)],
    ['تجاوز البنود', formatMoney(f.overBudget)],
    ['إجمالي المستحق', formatMoney(f.totalDues)],
    ['تحصيل الشهر', formatMoney(f.currentMonthCollections)],
    ['تحصيل متأخرات', formatMoney(f.arrearsCollections)],
    ['مساهمات إضافية', formatMoney(f.extraContributions)],
    ['متبقي على السكان', formatMoney(f.outstandingResidentDues)],
    ['التشغيلي أول / آخر الشهر', `${formatMoney(f.operatingOpeningBalance)} / ${formatMoney(f.operatingBalanceAtMonthEnd)}`],
    ['الحصالة أول / آخر الشهر', `${formatMoney(f.reserveOpeningBalance)} / ${formatMoney(f.reserveBalanceAtMonthEnd)}`],
  ];
}

/** Monthly report: live figures for an open month, the frozen snapshot for a closed one. */
export default function MonthlyReportScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const month = useMonth(id);
  const closed = month.data?.status === 'CLOSED';
  const preview = useClosingPreview(id);
  const closure = useClosure(id, closed);
  const dues = useMonthDues(id);

  if (month.isLoading || preview.isLoading || dues.isLoading) return <LoadingState />;
  if (month.isError || !month.data || preview.isError || !preview.data) {
    return <ErrorState message={errorMessage(month.error ?? preview.error)} onRetry={() => void preview.refetch()} />;
  }
  const m = month.data;
  const figures = closed && closure.data ? closure.data.figures : preview.data.figures;
  const title = `التقرير الشهري — ${monthLabel(m.year, m.month)}`;

  const pdf = () =>
    exportPdf(
      buildHtml(title, closed ? 'شهر مقفول (أرقام ثابتة)' : 'شهر مفتوح (أرقام لحظية)', [
        { title: 'ملخص الشهر', lines: figureLines(figures) },
        {
          title: 'البنود',
          table: {
            head: ['البند', 'المحدد', 'المصروف', 'توفير / تجاوز'],
            rows: preview.data.expenses.map((e) => [
              e.name,
              formatMoney(e.budget),
              formatMoney(e.spent),
              e.over !== '0.00' ? `تجاوز ${formatMoney(e.over)}` : `توفير ${formatMoney(e.saving)}`,
            ]),
          },
        },
        {
          title: 'مستحقات السكان',
          table: {
            head: ['الاسم', 'المستحق', 'المدفوع', 'المتبقي'],
            rows: (dues.data?.persons ?? []).map((p) => [p.personName, formatMoney(p.totalDue), formatMoney(p.paidAmount), formatMoney(p.remainingAmount)]),
          },
        },
        ...(closed && closure.data
          ? [
              {
                title: 'قرار القفل',
                lines: [
                  ['الفائض / المرحّل', `${formatMoney(closure.data.figures.transferableSurplus)} / ${formatMoney(closure.data.surplusTransferred)}`],
                  ['العجز / المغطّى', `${formatMoney(closure.data.figures.deficit)} / ${formatMoney(closure.data.deficitCovered)}`],
                ] as [string, string][],
              },
            ]
          : []),
      ]),
      title,
    );

  return (
    <Screen>
      <Card>
        <SectionTitle action={<Badge label={closed ? 'مقفول' : 'مفتوح'} tone={closed ? 'neutral' : 'info'} />}>{monthLabel(m.year, m.month)}</SectionTitle>
        {!closed ? <Banner tone="info" message="الشهر لسه مفتوح، فالأرقام دي لحظية وممكن تتغير." /> : null}
        {closed && closure.data ? (
          <>
            <KeyValue label="الفائض / المرحّل للحصالة" value={`${formatMoney(closure.data.figures.transferableSurplus)} / ${formatMoney(closure.data.surplusTransferred)}`} />
            <KeyValue label="العجز / المغطّى" value={`${formatMoney(closure.data.figures.deficit)} / ${formatMoney(closure.data.deficitCovered)}`} />
          </>
        ) : null}
        <Button title="تصدير PDF" icon="document-text-outline" variant="secondary" onPress={() => void pdf()} />
      </Card>

      <ClosingFigures f={figures} />

      <SectionTitle>مستحقات السكان</SectionTitle>
      {(dues.data?.persons ?? []).map((p) => (
        <ListRow
          key={p.personId}
          left={<Avatar name={p.personName} />}
          title={p.personName}
          subtitle={`المستحق ${formatMoney(p.totalDue)} · المدفوع ${formatMoney(p.paidAmount)}`}
          right={
            <KeyValue label="" value={formatMoney(p.remainingAmount)} valueColor={p.remainingAmount === '0.00' ? colors.success : colors.danger} />
          }
          onPress={() => router.push({ pathname: '/people/statement/[id]', params: { id: p.personId } })}
        />
      ))}
    </Screen>
  );
}
