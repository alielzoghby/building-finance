import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useMonths } from '@/features/expenses/api';
import type { ReallocationDto } from '@bfm/contracts';
import { GuardError, ReallocationReview, useReallocationGuard } from '@/features/payments/ReallocationReview';
import { api, newIdempotencyKey } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { MONEY_INPUT_RE, monthLabel } from '@/lib/format';
import { Banner, Body, Button, Card, Field, SectionTitle, MoneyField } from '@/ui/components';
import { colors, radius, spacing } from '@/ui/theme';
import { useCreateAdjustment } from './api';

function Choice({ selected, label, onPress }: { selected: boolean; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      style={{
        flex: 1,
        padding: spacing.md,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: selected ? colors.primary : colors.border,
        backgroundColor: selected ? colors.successBg : colors.surface,
        alignItems: 'center',
      }}
    >
      <Text style={{ color: colors.text, fontWeight: selected ? '700' : '400' }}>{label}</Text>
    </Pressable>
  );
}

/** Add an increase or a discount on a person's dues for an OPEN/ACTIVE month. */
export function AdjustmentForm({ personId, onDone }: { personId: string; onDone: () => void }) {
  const months = useMonths();
  const create = useCreateAdjustment();
  const editable = (months.data ?? []).filter((m) => m.status === 'OPEN' || m.status === 'ACTIVE');
  const [monthId, setMonthId] = useState<string | null>(null);
  const [direction, setDirection] = useState<'increase' | 'decrease'>('increase');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [idempotencyKey] = useState(newIdempotencyKey);
  const review = useReallocationGuard();
  const selectedMonth = monthId ?? editable[0]?.id ?? null;
  const valid = !!selectedMonth && MONEY_INPUT_RE.test(amount) && /[1-9]/.test(amount) && reason.trim().length >= 3;

  return (
    <Card>
      <SectionTitle>تسوية على المستحق</SectionTitle>
      {editable.length === 0 ? <Body muted>مفيش شهر مفتوح أو نشط تقدر تسجل فيه تسوية.</Body> : null}
      <View style={{ gap: spacing.sm }}>
        {editable.map((m) => (
          <Choice key={m.id} selected={selectedMonth === m.id} label={monthLabel(m.year, m.month)} onPress={() => setMonthId(m.id)} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <Choice selected={direction === 'increase'} label="زيادة على المستحق" onPress={() => setDirection('increase')} />
        <Choice selected={direction === 'decrease'} label="خصم من المستحق" onPress={() => setDirection('decrease')} />
      </View>
      <MoneyField label="المبلغ" value={amount} onChangeText={setAmount} />
      <Field label="السبب *" value={reason} onChangeText={setReason} />
      {create.isError ? <Banner message={errorMessage(create.error)} /> : null}
      <GuardError error={review.error} />
      {review.pending ? (
        <ReallocationReview reallocations={review.pending.reallocations} loading={create.isPending} onConfirm={review.pending.run} onCancel={review.clear} />
      ) : (
        <Button
          title="حفظ التسوية"
          disabled={!valid}
          loading={create.isPending || review.checking}
          onPress={() => {
            const body = {
              personId,
              monthId: selectedMonth!,
              amount: direction === 'decrease' ? `-${amount.trim()}` : amount.trim(),
              kind: 'OTHER' as const,
              reason: reason.trim(),
            };
            const run = () => create.mutate({ body, idempotencyKey }, { onSuccess: onDone });
            if (direction === 'increase') return run();
            // A discount can leave the month over-paid → review the re-allocation first.
            void review.guard(() => api.request<{ reallocations: ReallocationDto[] }>('POST', '/adjustments?dryRun=1', body), run);
          }}
        />
      )}
      <Button title="رجوع" variant="secondary" onPress={onDone} />
    </Card>
  );
}
