import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import type { AdjustmentDto, PersonStatementDto, ReallocationDto, StatementMonthDto } from '@bfm/contracts';
import { paymentKindLabels, periodLabel } from '@/features/payments/labels';
import { ResidentCreditCard } from '@/features/payments/ResidentCredit';
import { GuardError, ReallocationReview, useReallocationGuard } from '@/features/payments/ReallocationReview';
import { api } from '@/lib/api';
import { useReverseAdjustment, useStatement } from '@/features/dues/api';
import { AdjustmentForm } from '@/features/dues/AdjustmentForm';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatMoney, monthLabel, today } from '@/lib/format';
import { buildHtml, exportPdf } from '@/features/reports/pdf';
import { Badge, Banner, Body, Button, Card, EmptyState, ErrorState, Field, LoadingState, Screen, SectionTitle } from '@/ui/components';
import { colors, START } from '@/ui/theme';

function statementPdf(s: PersonStatementDto) {
  return exportPdf(
    buildHtml(`كشف حساب: ${s.personName}`, `حتى ${today()}`, [
      {
        title: 'الملخص',
        lines: [
          ['إجمالي المستحقات', formatMoney(s.summary.totalDue)],
          ['إجمالي المدفوع', formatMoney(s.summary.totalPaid)],
          ['المتبقي عليه', formatMoney(s.summary.outstanding)],
          ...(s.summary.residentCredit !== '0.00' ? ([['له عند العمارة', formatMoney(s.summary.residentCredit)]] as [string, string][]) : []),
        ],
      },
      {
        title: 'الشهور',
        table: {
          head: ['الشهر', 'المستحق', 'المدفوع', 'المتبقي'],
          rows: s.months.map((m) => [
            m.periodType === 'OPENING' ? 'رصيد افتتاحي' : monthLabel(m.year, m.month),
            formatMoney(m.totalDue),
            formatMoney(m.paidAmount),
            formatMoney(m.remainingAmount),
          ]),
        },
      },
      {
        title: 'التحصيلات',
        table: {
          head: ['الإيصال', 'التاريخ', 'المبلغ', 'عن'],
          rows: s.payments
            .filter((p) => p.status === 'POSTED')
            .map((p) => [p.receiptNumber, p.receivedAt.slice(0, 10), formatMoney(p.totalAmount), p.allocations.map((a) => periodLabel(a)).join('، ') || '—']),
        },
      },
    ]),
    `كشف حساب ${s.personName}`,
  );
}

function Line({ label, amount, muted, bold }: { label: string; amount: string; muted?: boolean; bold?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 }}>
      <Text style={{ color: muted ? colors.textMuted : colors.text, flex: 1, textAlign: START, fontWeight: bold ? '700' : '400' }}>{label}</Text>
      <Text style={{ color: colors.text, fontWeight: bold ? '700' : '400' }}>{formatMoney(amount)}</Text>
    </View>
  );
}

function AdjustmentLine({ a, canReverse }: { a: AdjustmentDto; canReverse: boolean }) {
  const reverse = useReverseAdjustment();
  const review = useReallocationGuard();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const reversed = a.status === 'REVERSED';
  return (
    <View style={{ gap: 4, paddingVertical: 4 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Text style={{ color: colors.textMuted, flex: 1, textAlign: START, textDecorationLine: reversed ? 'line-through' : 'none' }}>
          {a.kind === 'OPENING' ? 'رصيد افتتاحي' : 'تسوية'}: {a.reason}
        </Text>
        <Text style={{ color: colors.text, textDecorationLine: reversed ? 'line-through' : 'none' }}>{formatMoney(a.amount)}</Text>
      </View>
      {reversed ? <Badge label={`معكوسة: ${a.reversalReason ?? ''}`} tone="danger" /> : null}
      {canReverse && !reversed && a.kind !== 'OPENING' && !open ? (
        <Text onPress={() => setOpen(true)} style={{ color: colors.danger, textAlign: START }}>عكس التسوية</Text>
      ) : null}
      {open ? (
        <>
          {reverse.isError ? <Banner message={errorMessage(reverse.error)} /> : null}
          <GuardError error={review.error} />
          <Field label="سبب العكس *" value={reason} onChangeText={setReason} />
          {review.pending ? (
            <ReallocationReview reallocations={review.pending.reallocations} loading={reverse.isPending} onConfirm={review.pending.run} onCancel={review.clear} />
          ) : (
            <Button
              title="تأكيد العكس"
              variant="danger"
              disabled={reason.trim().length < 3}
              loading={reverse.isPending || review.checking}
              onPress={() => {
                const run = () => reverse.mutate({ id: a.id, reason: reason.trim() }, { onSuccess: () => { setOpen(false); review.clear(); } });
                void review.guard(
                  () => api.request<{ reallocations: ReallocationDto[] }>('POST', `/adjustments/${a.id}/reverse?dryRun=1`, { reason: reason.trim() }),
                  run,
                );
              }}
            />
          )}
          <Button title="رجوع" variant="secondary" onPress={() => { setOpen(false); review.clear(); }} />
        </>
      ) : null}
    </View>
  );
}

function MonthCard({ m, isAdmin }: { m: StatementMonthDto; isAdmin: boolean }) {
  const title = m.periodType === 'OPENING' ? `رصيد افتتاحي (قبل النظام)` : monthLabel(m.year, m.month);
  return (
    <Card>
      <SectionTitle>{title}</SectionTitle>
      {m.expenses.map((e) => (
        <Text
          key={e.expenseId}
          onPress={() => router.push({ pathname: '/expenses/[id]', params: { id: e.expenseId } })}
          style={{ color: colors.text, textAlign: START }}
        >
          {e.name} ({e.apartmentCount} شقة): {formatMoney(e.amount)}
        </Text>
      ))}
      {m.adjustments.map((a) => (
        <AdjustmentLine key={a.id} a={a} canReverse={isAdmin && (m.monthStatus === 'OPEN' || m.monthStatus === 'ACTIVE')} />
      ))}
      <Line label="إجمالي المستحق" amount={m.totalDue} bold />
      <Line label="المدفوع" amount={m.paidAmount} muted />
      <Line label="المتبقي" amount={m.remainingAmount} bold />
    </Card>
  );
}

function PaymentsHistory({ payments }: { payments: PersonStatementDto['payments'] }) {
  if (payments.length === 0) return null;
  return (
    <>
      <SectionTitle>سجل التحصيلات</SectionTitle>
      {payments.map((p) => (
        <Card key={p.id}>
          <Text
            onPress={() => router.push({ pathname: '/payments/[id]', params: { id: p.id } })}
            style={{ color: colors.primary, fontWeight: '700', textAlign: START, textDecorationLine: p.status === 'REVERSED' ? 'line-through' : 'none' }}
          >
            {p.receiptNumber} — {formatMoney(p.totalAmount)} ({paymentKindLabels[p.kind]})
          </Text>
          <Text style={{ color: colors.textMuted, textAlign: START }}>{p.receivedAt.slice(0, 10)}</Text>
          {p.allocations.map((a, i) => (
            <Line key={i} label={periodLabel(a)} amount={a.amount} muted />
          ))}
          {p.extraContribution !== '0.00' ? <Line label="مساهمة إضافية" amount={p.extraContribution} muted /> : null}
          {p.creditAmount !== '0.00' ? <Line label="زيادة بقت ليه عند العمارة" amount={p.creditAmount} muted /> : null}
          {p.status === 'REVERSED' ? <Badge label="معكوس" tone="danger" /> : null}
        </Card>
      ))}
    </>
  );
}

export default function StatementScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { canOperate, isAdmin } = usePermissions();
  const q = useStatement(id);
  const [adding, setAdding] = useState(false);

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const s = q.data;

  return (
    <Screen>
      <Card>
        <SectionTitle>{s.personName}</SectionTitle>
        <Line label="إجمالي المستحقات" amount={s.summary.totalDue} />
        <Line label="إجمالي المدفوع" amount={s.summary.totalPaid} />
        <Line label="المتبقي عليه" amount={s.summary.outstanding} bold />
        {s.summary.openingBalance !== '0.00' ? <Line label="منها رصيد افتتاحي" amount={s.summary.openingBalance} muted /> : null}
        {s.summary.extraContributions !== '0.00' ? <Line label="مساهمات إضافية (للعمارة، مش رصيد له)" amount={s.summary.extraContributions} muted /> : null}
      </Card>

      <Button title="تصدير / مشاركة PDF" icon="share-outline" variant="secondary" onPress={() => void statementPdf(s)} />

      <ResidentCreditCard personId={id} />

      {canOperate ? <Button title="تحصيل من الساكن" onPress={() => router.push({ pathname: '/collections/[personId]', params: { personId: id } })} /> : null}
      {canOperate && !adding ? <Button title="إضافة تسوية (زيادة أو خصم)" variant="secondary" onPress={() => setAdding(true)} /> : null}
      {adding ? <AdjustmentForm personId={id} onDone={() => setAdding(false)} /> : null}

      {s.months.length === 0 ? <EmptyState title="مفيش مستحقات لسه" hint="المستحقات بتظهر لما المصروفات تتعتمد." /> : null}
      {s.months.map((m) => (
        <MonthCard key={m.monthId} m={m} isAdmin={isAdmin} />
      ))}

      <PaymentsHistory payments={s.payments} />
    </Screen>
  );
}
