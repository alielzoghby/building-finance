import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useExpense, useExpenseAction, useExpensePreview } from '@/features/expenses/api';
import { allocationReasonLabels, approvalLabels, methodLabels, paymentLabels } from '@/features/expenses/labels';
import type { ReallocationDto } from '@bfm/contracts';
import { GuardError, ReallocationReview, useReallocationGuard } from '@/features/payments/ReallocationReview';
import { SupplierPayments } from '@/features/payments/SupplierPayments';
import { api } from '@/lib/api';
import { usePermissions } from '@/lib/auth';
import { ApiError, errorMessage } from '@/lib/errors';
import { formatDate, formatMoney, monthLabel } from '@/lib/format';
import { Badge, Banner, Body, Button, Card, ErrorState, Field, LoadingState, Screen, SectionTitle } from '@/ui/components';
import { colors, START } from '@/ui/theme';

function AmountRow({ label, sub, amount }: { label: string; sub?: string; amount: string | null }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.text, fontWeight: '600', textAlign: START }}>{label}</Text>
        {sub ? <Text style={{ color: colors.textMuted, fontSize: 13, textAlign: START }}>{sub}</Text> : null}
      </View>
      <Text style={{ color: colors.text, fontWeight: '700' }}>{formatMoney(amount)}</Text>
    </View>
  );
}

function allocationError(err: unknown): string {
  if (err instanceof ApiError && err.code === 'ALLOCATION_INVALID') {
    const reason = (err.details as { reason?: string } | undefined)?.reason;
    if (reason && allocationReasonLabels[reason]) return allocationReasonLabels[reason]!;
  }
  return errorMessage(err);
}

export default function ExpenseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { canOperate, isAdmin } = usePermissions();
  const q = useExpense(id);
  const isDraft = q.data?.approvalStatus === 'DRAFT';
  const preview = useExpensePreview(id, isDraft);
  const action = useExpenseAction(id);
  const [panel, setPanel] = useState<null | 'cancel' | 'reverse'>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const review = useReallocationGuard();

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const e = q.data;
  const editable = e.monthStatus === 'OPEN' || e.monthStatus === 'ACTIVE';
  const canEdit = canOperate && editable && (e.approvalStatus === 'DRAFT' || e.approvalStatus === 'APPROVED');

  return (
    <Screen>
      <Card>
        <SectionTitle>{e.name}</SectionTitle>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Badge label={approvalLabels[e.approvalStatus].label} tone={approvalLabels[e.approvalStatus].tone} />
          <Badge label={e.expenseType === 'RECURRING' ? 'متكرر' : 'متغير'} />
          {e.approvalStatus === 'APPROVED' ? <Badge label={paymentLabels[e.paymentStatus]} /> : null}
        </View>
        <Body>الشهر: {monthLabel(e.monthYear, e.monthNumber)}</Body>
        <Body>الإجمالي: {formatMoney(e.totalAmount)}</Body>
        <Body>طريقة التوزيع: {methodLabels[e.allocationMethod]}</Body>
        {e.uniformRate ? <Body>المبلغ لكل شقة: {formatMoney(e.uniformRate)}</Body> : null}
        <Body muted>التاريخ: {formatDate(e.expenseDate)}</Body>
        {e.supplierName ? <Body muted>المورد: {e.supplierName}</Body> : null}
        {e.description ? <Body muted>{e.description}</Body> : null}
        {e.reversalReason ? <Body muted>سبب الإلغاء/العكس: {e.reversalReason}</Body> : null}
      </Card>

      {notice ? <Banner message={notice} tone="success" /> : null}
      {action.isError ? <Banner message={allocationError(action.error)} /> : null}

      {isDraft ? (
        <Card>
          <SectionTitle>معاينة التوزيع</SectionTitle>
          <Body muted>محسوبة بالمسؤولين في أول يوم من الشهر. لسه ما اتحفظتش، والمسودة مش داخلة في مستحقات السكان.</Body>
          {preview.isLoading ? <LoadingState /> : null}
          {preview.data && !preview.data.ok ? (
            <Banner message={allocationReasonLabels[preview.data.code] ?? preview.data.message} />
          ) : null}
          {preview.data?.ok ? (
            <>
              {preview.data.persons.map((p) => (
                <AmountRow
                  key={p.personId}
                  label={p.personName}
                  sub={p.apartmentCount ? `${p.apartmentCount} شقة: ${p.apartments.map((a) => `${a.apartmentNumber} (${formatMoney(a.amount)})`).join('، ')}` : 'مالوش شقق في الشهر ده'}
                  amount={p.amount}
                />
              ))}
              <AmountRow label="الإجمالي" amount={preview.data.total} />
            </>
          ) : null}
        </Card>
      ) : null}

      {e.allocations.length ? (
        <Card>
          <SectionTitle>التوزيع المعتمد (Snapshot)</SectionTitle>
          {e.participants.map((p) => (
            <AmountRow
              key={p.personId}
              label={p.personName}
              sub={`${p.apartmentCount ?? 0} شقة: ${e.allocations.filter((a) => a.personId === p.personId).map((a) => `${a.apartmentNumber} (${formatMoney(a.amount)})`).join('، ') || '—'}`}
              amount={p.amount}
            />
          ))}
          <AmountRow label="الإجمالي" amount={e.totalAmount} />
        </Card>
      ) : null}

      {canOperate && editable ? (
        <Card>
          {isDraft ? (
            <Button
              title="اعتماد المصروف"
              loading={action.isPending}
              disabled={preview.data ? !preview.data.ok : false}
              onPress={() => action.mutate({ kind: 'approve' }, { onSuccess: () => setNotice('اتعتمد المصروف واتحفظ التوزيع.') })}
            />
          ) : null}
          {canEdit ? (
            <Button title={isDraft ? 'تعديل' : 'تعديل مصروف معتمد'} variant="secondary" onPress={() => router.push({ pathname: '/expenses/edit/[id]', params: { id } })} />
          ) : null}
          {e.templateId && canEdit ? (
            <Button
              title="استخدم القيم دي للشهور الجاية"
              variant="secondary"
              loading={action.isPending}
              onPress={() => action.mutate({ kind: 'apply-to-template' }, { onSuccess: () => setNotice('اتحدّث المصروف المتكرر للشهور الجاية.') })}
            />
          ) : null}
          {isDraft ? <Button title="إلغاء المسودة" variant="danger" onPress={() => setPanel('cancel')} /> : null}
          {e.approvalStatus === 'APPROVED' && isAdmin ? <Button title="عكس المصروف" variant="danger" onPress={() => setPanel('reverse')} /> : null}
        </Card>
      ) : null}

      {panel ? (
        <Card>
          <SectionTitle>{panel === 'cancel' ? 'إلغاء المسودة' : 'عكس مصروف معتمد'}</SectionTitle>
          <Body muted>
            {panel === 'cancel'
              ? 'المسودة هتتعلّم ملغية وهتفضل في السجل، ومش هتتولد تاني للشهر ده.'
              : 'المصروف هيخرج من مستحقات السكان، والتوزيع القديم هيفضل محفوظ في السجل.'}
          </Body>
          <Field label="السبب *" value={reason} onChangeText={setReason} />
          <GuardError error={review.error} />
          {review.pending ? (
            <ReallocationReview reallocations={review.pending.reallocations} loading={action.isPending} onConfirm={review.pending.run} onCancel={review.clear} />
          ) : (
            <Button
              title="تأكيد"
              variant="danger"
              loading={action.isPending || review.checking}
              disabled={reason.trim().length < 3}
              onPress={() => {
                const kind = panel;
                const run = () =>
                  action.mutate({ kind, reason: reason.trim() }, { onSuccess: () => { setPanel(null); setReason(''); review.clear(); } });
                if (kind === 'cancel') return run();
                // Reversing can leave residents over-paid → show the re-allocation first.
                void review.guard(
                  () => api.request<{ reallocations: ReallocationDto[] }>('POST', `/expenses/${id}/reverse?dryRun=1`, { reason: reason.trim() }),
                  run,
                );
              }}
            />
          )}
          <Button title="رجوع" variant="secondary" onPress={() => { setPanel(null); review.clear(); }} />
        </Card>
      ) : null}

      {e.approvalStatus === 'APPROVED' ? <SupplierPayments expenseId={id} /> : null}
    </Screen>
  );
}
