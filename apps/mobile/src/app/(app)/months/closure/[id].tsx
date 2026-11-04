import { router, useLocalSearchParams } from 'expo-router';
import { useClosure } from '@/features/expenses/api';
import { ClosingFigures } from '@/features/expenses/ClosingFigures';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatMoney, monthLabel } from '@/lib/format';
import { Body, Card, ErrorState, ListRow, LoadingState, Screen, SectionTitle } from '@/ui/components';

const surplusLabels = { APPROVED: 'اترحّل كله', PARTIAL: 'اترحّل جزء', REJECTED: 'ما اترحّلش', NOT_APPLICABLE: 'مفيش فائض' } as const;
const deficitLabels = { COVERED: 'اتغطى كله', PARTIAL: 'اتغطى جزء', NOT_COVERED: 'ما اتغطاش (احتياج تمويل)', NOT_APPLICABLE: 'مفيش عجز' } as const;

/** Snapshot of a closed month — never changes after closing. */
export default function ClosureScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useClosure(id);
  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const c = q.data;

  return (
    <Screen>
      <Card>
        <SectionTitle>ملخص قفل {monthLabel(c.year, c.month)}</SectionTitle>
        <Body muted>
          اتقفل يوم {formatDate(c.closedAt.slice(0, 10))}
          {c.closedByName ? ` بواسطة ${c.closedByName}` : ''}. الأرقام دي ثابتة ومش بتتغير.
        </Body>
        <Body>
          الفائض {formatMoney(c.figures.transferableSurplus)}: {surplusLabels[c.surplusDecision]}
          {c.surplusTransferred !== '0.00' ? ` (${formatMoney(c.surplusTransferred)})` : ''}
        </Body>
        <Body>
          العجز {formatMoney(c.figures.deficit)}: {deficitLabels[c.deficitDecision]}
          {c.deficitCovered !== '0.00' ? ` (${formatMoney(c.deficitCovered)})` : ''}
        </Body>
        <Body>التشغيلي بعد القرار: {formatMoney(c.operatingClosingBalance)} · الحصالة: {formatMoney(c.reserveClosingBalance)}</Body>
        {c.notes ? <Body muted>{c.notes}</Body> : null}
      </Card>

      <ClosingFigures f={c.figures} />

      <SectionTitle>مستحقات السكان وقت القفل</SectionTitle>
      {c.persons.map((p) => (
        <ListRow
          key={p.personId}
          title={`${p.personName} — متبقي ${formatMoney(p.remainingAmount)}`}
          subtitle={`المستحق ${formatMoney(p.totalDue)} · المدفوع ${formatMoney(p.paidAmount)}`}
          onPress={() => router.push({ pathname: '/people/statement/[id]', params: { id: p.personId } })}
        />
      ))}
    </Screen>
  );
}
