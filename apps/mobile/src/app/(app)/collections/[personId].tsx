import { isIsoDate, Money } from '@bfm/domain';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Switch, Text, View } from 'react-native';
import type { PaymentMethod, PaymentPreviewDto, PaymentPreviewRequest } from '@bfm/contracts';
import { usePerson } from '@/features/people/api';
import { useCreatePayment, useOutstanding, usePreviewPayment } from '@/features/payments/api';
import { classLabels, methodLabels, periodLabel } from '@/features/payments/labels';
import { newIdempotencyKey } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatMoney, MONEY_INPUT_RE, today } from '@/lib/format';
import { Banner, Body, Button, Card, Choices, ErrorState, Field, LoadingState, Screen, SectionTitle, MoneyField } from '@/ui/components';
import { colors, START } from '@/ui/theme';
import { DateField } from '@/ui/DateField';

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 }}>
      <Text style={{ color: colors.text, flex: 1, textAlign: START, fontWeight: bold ? '700' : '400' }}>{label}</Text>
      <Text style={{ color: colors.text, fontWeight: bold ? '700' : '400' }}>{value}</Text>
    </View>
  );
}

export default function CollectPaymentScreen() {
  const { personId } = useLocalSearchParams<{ personId: string }>();
  const person = usePerson(personId);
  const outstanding = useOutstanding(personId);
  const preview = usePreviewPayment();
  const create = useCreatePayment();

  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today());
  const [method, setMethod] = useState<PaymentMethod>('CASH');
  const [mode, setMode] = useState<'AUTO' | 'MANUAL'>('AUTO');
  const [manual, setManual] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [reviewed, setReviewed] = useState<PaymentPreviewDto | null>(null);
  const [confirmExtra, setConfirmExtra] = useState(false);
  // One key per confirmation: a retry after a network error cannot record the payment twice.
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);

  if (person.isLoading || outstanding.isLoading) return <LoadingState />;
  if (person.isError || outstanding.isError) {
    return <ErrorState message={errorMessage(person.error ?? outstanding.error)} onRetry={() => void outstanding.refetch()} />;
  }
  const months = outstanding.data ?? [];
  const totalOutstanding = Money.toDecimalString(Money.sum(months.map((m) => Money.parse(m.remaining))));

  const amountOk = MONEY_INPUT_RE.test(amount) && /[1-9]/.test(amount);
  const manualOk = mode === 'AUTO' || Object.values(manual).every((v) => v === '' || MONEY_INPUT_RE.test(v));
  const valid = amountOk && isIsoDate(date) && manualOk;

  const request = (): PaymentPreviewRequest => ({
    personId,
    amount,
    receivedDate: date,
    method,
    notes: notes.trim() || null,
    mode,
    allocations: mode === 'MANUAL' ? Object.entries(manual).filter(([, v]) => v !== '').map(([monthId, v]) => ({ monthId, amount: v })) : null,
  });

  function edit() {
    setReviewed(null);
    setConfirmExtra(false);
    create.reset();
    setIdempotencyKey(newIdempotencyKey());
  }

  return (
    <Screen>
      <Card>
        <SectionTitle>{person.data?.fullName}</SectionTitle>
        <Body>إجمالي المتبقي عليه: {formatMoney(totalOutstanding)}</Body>
        {months.length === 0 ? <Body muted>مفيش عليه مستحقات. أي مبلغ هيتسجل مساهمة إضافية للحصالة.</Body> : null}
        {months.map((m) => (
          <Row key={m.monthId} label={periodLabel(m)} value={formatMoney(m.remaining)} />
        ))}
      </Card>

      {!reviewed ? (
        <Card>
          <MoneyField label="المبلغ المستلم *" value={amount} onChangeText={setAmount} />
          <DateField label="تاريخ الاستلام" value={date} onChange={setDate} max={today()} />
          <Body muted>طريقة الدفع</Body>
          <Choices value={method} onChange={setMethod} options={(Object.keys(methodLabels) as PaymentMethod[]).map((k) => ({ value: k, label: methodLabels[k] }))} />
          <Body muted>التوزيع</Body>
          <Choices
            value={mode}
            onChange={setMode}
            options={[
              { value: 'AUTO', label: 'تلقائي (الأقدم الأول)' },
              { value: 'MANUAL', label: 'يدوي' },
            ]}
          />
          {mode === 'MANUAL'
            ? months.map((m) => (
                <MoneyField
                  key={m.monthId}
                  label={`${periodLabel(m)} (المتبقي ${formatMoney(m.remaining)})`}
                  value={manual[m.monthId] ?? ''}
                  onChangeText={(v) => setManual({ ...manual, [m.monthId]: v })}
                />
              ))
            : null}
          <Field label="ملاحظات" value={notes} onChangeText={setNotes} />
          {preview.isError ? <Banner message={errorMessage(preview.error)} /> : null}
          <Button
            title="مراجعة التوزيع"
            disabled={!valid}
            loading={preview.isPending}
            onPress={() => preview.mutate(request(), { onSuccess: setReviewed })}
          />
        </Card>
      ) : (
        <Card>
          <SectionTitle>مراجعة قبل التأكيد</SectionTitle>
          <Row label="المبلغ المستلم" value={formatMoney(amount)} bold />
          {reviewed.allocations.length === 0 ? <Body muted>مفيش مستحقات هيتوزع عليها.</Body> : null}
          {reviewed.allocations.map((a) => (
            <Row key={a.monthId} label={`${periodLabel(a)} — ${classLabels[a.classification]}`} value={formatMoney(a.amount)} />
          ))}
          {reviewed.extra !== '0.00' ? <Row label="مساهمة إضافية ← الحصالة" value={formatMoney(reviewed.extra)} /> : null}
          <Row label="داخل الرصيد التشغيلي" value={formatMoney(reviewed.toOperating)} bold />
          <Row label="داخل الحصالة" value={formatMoney(reviewed.toReserve)} bold />
          <Row label="المتبقي عليه بعد الدفع" value={formatMoney(reviewed.outstandingAfter)} />
          <Body muted>الطريقة: {methodLabels[method]} · التاريخ: {date}</Body>

          {reviewed.extraWhileOutstanding ? (
            <>
              <Banner message={`فيه ${formatMoney(reviewed.extra)} هتتسجل مساهمة إضافية للعمارة، والساكن لسه عليه ${formatMoney(reviewed.outstandingAfter)}. المساهمة مش رصيد دائن ليه.`} />
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={{ color: colors.text, textAlign: START, flex: 1 }}>أيوه، سجّل الزيادة مساهمة إضافية</Text>
                <Switch value={confirmExtra} onValueChange={setConfirmExtra} />
              </View>
            </>
          ) : null}

          {create.isError ? <Banner message={errorMessage(create.error)} /> : null}
          <Button
            title="تأكيد التحصيل وإصدار الإيصال"
            loading={create.isPending}
            disabled={reviewed.extraWhileOutstanding && !confirmExtra}
            onPress={() =>
              create.mutate(
                { body: { ...request(), confirmExtraWhileOutstanding: confirmExtra }, idempotencyKey },
                { onSuccess: (p) => router.replace({ pathname: '/payments/[id]', params: { id: p.id } }) },
              )
            }
          />
          <Button title="تعديل" variant="secondary" onPress={edit} />
        </Card>
      )}
    </Screen>
  );
}
