import { useState } from 'react';
import { Text, View } from 'react-native';
import { Money } from '@bfm/domain';
import type { OpeningBalanceDto, ReallocationDto } from '@bfm/contracts';
import { GuardError, ReallocationReview, useReallocationGuard } from '@/features/payments/ReallocationReview';
import { api } from '@/lib/api';
import { useOpeningBalances, useSetOpeningBalance } from '@/features/dues/api';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatMoney, MONEY_INPUT_RE, monthLabel } from '@/lib/format';
import { Banner, Body, Button, Card, EmptyState, ErrorState, Field, LoadingState, Screen, MoneyField } from '@/ui/components';
import { colors, START } from '@/ui/theme';

function Row({ p, reasonRequired, reason, canEdit }: { p: OpeningBalanceDto; reasonRequired: boolean; reason: string; canEdit: boolean }) {
  const save = useSetOpeningBalance();
  const review = useReallocationGuard();
  const [amount, setAmount] = useState(p.amount === '0.00' ? '' : p.amount);
  const value = amount.trim() === '' ? '0' : amount.trim();
  const valid = MONEY_INPUT_RE.test(value);
  const changed = valid && formatMoney(value) !== formatMoney(p.amount);

  return (
    <Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ color: colors.text, fontWeight: '600', textAlign: START }}>
          {p.personName}
          {p.status === 'INACTIVE' ? ' (غير نشط)' : ''}
        </Text>
        <Text style={{ color: colors.textMuted }}>الحالي: {formatMoney(p.amount)}</Text>
      </View>
      {canEdit ? (
        <>
          <MoneyField label="المديونية من قبل النظام" value={amount} onChangeText={setAmount} error={valid ? null : 'مبلغ غير صحيح'} />
          {save.isError ? <Banner message={errorMessage(save.error)} /> : null}
          <GuardError error={review.error} />
          {review.pending ? (
            <ReallocationReview reallocations={review.pending.reallocations} loading={save.isPending} onConfirm={review.pending.run} onCancel={review.clear} />
          ) : changed ? (
            <Button
              title="حفظ"
              loading={save.isPending || review.checking}
              disabled={reasonRequired && reason.trim().length < 3}
              onPress={() => {
                const body = { amount: value, reason: reason.trim() || null };
                const run = () => save.mutate({ personId: p.personId, body }, { onSuccess: review.clear });
                if (Money.parse(value) >= Money.parse(p.amount)) return run();
                // Lowering a balance that was already (partly) paid re-allocates the payment → review first.
                void review.guard(() => api.request<{ reallocations: ReallocationDto[] }>('PUT', `/opening-balances/${p.personId}?dryRun=1`, body), run);
              }}
            />
          ) : null}
        </>
      ) : null}
    </Card>
  );
}

/** Opening balances: arrears from before the system (BRD v1.1 §7 Opening Period). */
export default function OpeningBalancesScreen() {
  const { canOperate } = usePermissions();
  const q = useOpeningBalances();
  const [reason, setReason] = useState('');

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const o = q.data;

  return (
    <Screen>
      <Card>
        <Body>
          المديونيات اللي على السكان من قبل ما تبدأ تستخدم النظام. بتتسجل في فترة افتتاحية ({monthLabel(o.period.year, o.period.month)})، وبتظهر في كشف الحساب كأقدم مستحق.
        </Body>
        <Body>الإجمالي: {formatMoney(o.total)}</Body>
        {o.reasonRequired ? (
          <>
            <Body muted>التجهيز معتمد، فأي تعديل محتاج سبب وبيتسجل في سجل العمليات.</Body>
            <Field label="سبب التعديل *" value={reason} onChangeText={setReason} />
          </>
        ) : (
          <Body muted>وانت في وضع التجهيز، عدّل براحتك.</Body>
        )}
      </Card>
      {o.persons.length === 0 ? <EmptyState title="ضيف السكان الأول" /> : null}
      {o.persons.map((p) => (
        <Row key={p.personId} p={p} reasonRequired={o.reasonRequired} reason={reason} canEdit={canOperate} />
      ))}
    </Screen>
  );
}
