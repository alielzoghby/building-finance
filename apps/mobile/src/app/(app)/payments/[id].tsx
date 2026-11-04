import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Share, Text, View } from 'react-native';
import type { PaymentDto } from '@bfm/contracts';
import { usePayment, useReversePayment } from '@/features/payments/api';
import { accountLabels, ledgerTypeLabels, methodLabels, paymentKindLabels, periodLabel } from '@/features/payments/labels';
import { OverdraftPrompt, isOverdraftError } from '@/features/payments/OverdraftPrompt';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatMoney } from '@/lib/format';
import { Badge, Banner, Body, Button, Card, ErrorState, Field, LoadingState, Screen, SectionTitle } from '@/ui/components';
import { colors, START } from '@/ui/theme';

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 }}>
      <Text style={{ color: colors.textMuted, flex: 1, textAlign: START }}>{label}</Text>
      <Text style={{ color: colors.text, fontWeight: '600' }}>{value}</Text>
    </View>
  );
}

function receiptText(p: PaymentDto): string {
  const lines = [
    `إيصال استلام رقم ${p.receiptNumber}`,
    `استلمنا من: ${p.personName}`,
    `المبلغ: ${formatMoney(p.totalAmount)}`,
    `التاريخ: ${formatDate(p.receivedAt.slice(0, 10))}`,
    `الطريقة: ${methodLabels[p.method]}`,
    'وذلك عن:',
    ...p.allocations.filter((a) => a.status === 'ACTIVE').map((a) => `- ${periodLabel(a)}: ${formatMoney(a.amount)}`),
  ];
  if (p.extraContribution !== '0.00') lines.push(`- مساهمة إضافية للعمارة: ${formatMoney(p.extraContribution)}`);
  if (p.creditAmount !== '0.00') lines.push(`- زيادة له عند العمارة: ${formatMoney(p.creditAmount)}`);
  if (p.kind !== 'COLLECTION') lines.splice(1, 0, `(${paymentKindLabels[p.kind]})`);
  if (p.status === 'REVERSED') lines.unshift('⚠️ هذا الإيصال معكوس (ملغي)');
  return lines.join('\n');
}

export default function ReceiptScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { isAdmin } = usePermissions();
  const q = usePayment(id);
  const reverse = useReversePayment(id);
  const [reversing, setReversing] = useState(false);
  const [reason, setReason] = useState('');

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const p = q.data;

  return (
    <Screen>
      <Card>
        <SectionTitle>إيصال رقم {p.receiptNumber}</SectionTitle>
        <Body muted>{paymentKindLabels[p.kind]}</Body>
        {p.status === 'REVERSED' ? <Badge label={`معكوس: ${p.reversalReason ?? ''}`} tone="danger" /> : <Badge label="مسجل" tone="success" />}
        <Row label="من" value={p.personName} />
        <Row label="المبلغ" value={formatMoney(p.totalAmount)} />
        <Row label="التاريخ" value={formatDate(p.receivedAt.slice(0, 10))} />
        <Row label="الطريقة" value={methodLabels[p.method]} />
        {p.createdByName ? <Row label="سجّله" value={p.createdByName} /> : null}
        {p.notes ? <Body muted>{p.notes}</Body> : null}
      </Card>

      <Card>
        <SectionTitle>اتوزع على</SectionTitle>
        {p.allocations.map((a, i) => (
          <Row
            key={`${a.monthId}-${i}`}
            label={`${periodLabel(a)}${a.status === 'VOIDED' ? ' (ملغي)' : ''}${a.origin === 'REALLOCATION' ? ' (إعادة توزيع)' : ''}`}
            value={formatMoney(a.amount)}
          />
        ))}
        {p.extraContribution !== '0.00' ? <Row label="مساهمة إضافية للعمارة" value={formatMoney(p.extraContribution)} /> : null}
        {p.creditAmount !== '0.00' ? <Row label="زيادة بقت ليه عند العمارة" value={formatMoney(p.creditAmount)} /> : null}
      </Card>

      <Card>
        <SectionTitle>الحركات في الخزينة</SectionTitle>
        {p.ledger.map((l, i) => (
          <Row key={i} label={`${accountLabels[l.account]} — ${ledgerTypeLabels[l.type] ?? l.type}`} value={`${l.direction === 'IN' ? '+' : '−'} ${formatMoney(l.amount)}`} />
        ))}
      </Card>

      <Button title="مشاركة الإيصال" variant="secondary" onPress={() => void Share.share({ message: receiptText(p) })} />

      {isAdmin && p.status === 'POSTED' && !reversing ? <Button title="عكس الإيصال" variant="danger" onPress={() => setReversing(true)} /> : null}
      {reversing ? (
        <Card>
          <SectionTitle>عكس الإيصال</SectionTitle>
          <Body muted>التوزيع هيتلغي والمستحقات هترجع على الساكن، والفلوس هتخرج من الحسابات اللي دخلت فيها. الإيصال هيفضل في السجل.</Body>
          <Field label="السبب *" value={reason} onChangeText={setReason} />
          {reverse.isError && !isOverdraftError(reverse.error) ? <Banner message={errorMessage(reverse.error)} /> : null}
          {isOverdraftError(reverse.error) ? (
            <OverdraftPrompt
              error={reverse.error}
              loading={reverse.isPending}
              onApprove={(overdraftReason) => reverse.mutate({ reason: reason.trim(), approveOverdraft: true, overdraftReason }, { onSuccess: () => setReversing(false) })}
            />
          ) : (
            <Button
              title="تأكيد العكس"
              variant="danger"
              disabled={reason.trim().length < 3}
              loading={reverse.isPending}
              onPress={() => reverse.mutate({ reason: reason.trim() }, { onSuccess: () => setReversing(false) })}
            />
          )}
          <Button title="رجوع" variant="secondary" onPress={() => setReversing(false)} />
        </Card>
      ) : null}
    </Screen>
  );
}
