import { isIsoDate } from '@bfm/domain';
import { useState } from 'react';
import { Text, View } from 'react-native';
import type { AccountTypeValue } from '@bfm/contracts';
import { useLedger, useTreasury, useTreasuryAction } from '@/features/payments/api';
import { accountLabels, ledgerTypeLabels } from '@/features/payments/labels';
import { OverdraftPrompt, isOverdraftError } from '@/features/payments/OverdraftPrompt';
import { newIdempotencyKey } from '@/lib/api';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatMoney, MONEY_INPUT_RE, today } from '@/lib/format';
import { Badge, Banner, Body, Button, Card, Choices, ErrorState, Field, LoadingState, Screen, SectionTitle, MoneyField } from '@/ui/components';
import { colors, START } from '@/ui/theme';
import { DateField } from '@/ui/DateField';

type Action = null | 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' | 'OPENING';
const accountOptions = (['OPERATING', 'RESERVE'] as const).map((a) => ({ value: a, label: accountLabels[a] }));

function ActionForm({ action, reasonRequired, onDone }: { action: Exclude<Action, null>; reasonRequired: boolean; onDone: () => void }) {
  const mutation = useTreasuryAction();
  const [account, setAccount] = useState<AccountTypeValue>(action === 'TRANSFER' ? 'RESERVE' : 'OPERATING');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today());
  const [description, setDescription] = useState('');
  const [key] = useState(newIdempotencyKey);
  const other: AccountTypeValue = account === 'OPERATING' ? 'RESERVE' : 'OPERATING';
  const amountOk = MONEY_INPUT_RE.test(amount) && (action === 'OPENING' || /[1-9]/.test(amount));
  const descOk = action === 'OPENING' ? !reasonRequired || description.trim().length >= 3 : description.trim().length >= 3;
  const valid = amountOk && isIsoDate(date) && descOk;

  function submit(overdraft?: { approveOverdraft: true; overdraftReason: string }) {
    const extra = overdraft ?? {};
    if (action === 'OPENING') {
      mutation.mutate({ kind: 'opening', account, body: { amount, reason: description.trim() || null, ...extra } }, { onSuccess: onDone });
    } else if (action === 'TRANSFER') {
      mutation.mutate({ kind: 'transfer', idempotencyKey: key, body: { from: account, to: other, amount, date, description: description.trim(), ...extra } }, { onSuccess: onDone });
    } else {
      mutation.mutate({ kind: 'operation', idempotencyKey: key, body: { kind: action, account, amount, date, description: description.trim(), ...extra } }, { onSuccess: onDone });
    }
  }

  const titles = { DEPOSIT: 'إيداع يدوي', WITHDRAWAL: 'سحب يدوي', TRANSFER: 'تحويل بين الحسابين', OPENING: 'الرصيد الافتتاحي' };
  return (
    <Card>
      <SectionTitle>{titles[action]}</SectionTitle>
      <Body muted>{action === 'TRANSFER' ? 'من حساب:' : 'الحساب:'}</Body>
      <Choices value={account} onChange={setAccount} options={accountOptions} />
      {action === 'TRANSFER' ? <Body>إلى: {accountLabels[other]}</Body> : null}
      {action === 'OPENING' ? <Body muted>اكتب الرصيد اللي كان موجود فعلاً لما بدأت تستخدم النظام. التعديل بيتسجل بالفرق.</Body> : null}
      <MoneyField label={action === 'OPENING' ? 'الرصيد الافتتاحي' : 'المبلغ'} value={amount} onChangeText={setAmount} />
      {action !== 'OPENING' ? <DateField label="التاريخ" value={date} onChange={setDate} max={today()} /> : null}
      <Field
        label={action === 'OPENING' ? (reasonRequired ? 'سبب التعديل *' : 'ملاحظة') : 'الوصف / السبب *'}
        value={description}
        onChangeText={setDescription}
      />
      {isOverdraftError(mutation.error) ? (
        <OverdraftPrompt error={mutation.error} loading={mutation.isPending} onApprove={(r) => submit({ approveOverdraft: true, overdraftReason: r })} />
      ) : (
        <>
          {mutation.isError ? <Banner message={errorMessage(mutation.error)} /> : null}
          <Button title="تأكيد" disabled={!valid} loading={mutation.isPending} onPress={() => submit()} />
        </>
      )}
      <Button title="رجوع" variant="secondary" onPress={onDone} />
    </Card>
  );
}

export default function TreasuryScreen() {
  const { isAdmin } = usePermissions();
  const treasury = useTreasury();
  const [filter, setFilter] = useState<'ALL' | AccountTypeValue>('ALL');
  const ledger = useLedger(filter === 'ALL' ? undefined : filter);
  const [action, setAction] = useState<Action>(null);

  if (treasury.isLoading) return <LoadingState />;
  if (treasury.isError || !treasury.data) return <ErrorState message={errorMessage(treasury.error)} onRetry={() => void treasury.refetch()} />;

  return (
    <Screen>
      {treasury.data.accounts.map((a) => (
        <Card key={a.accountId}>
          <Text style={{ color: colors.textMuted, textAlign: START }}>{accountLabels[a.accountType]}</Text>
          <Text style={{ color: a.balance.startsWith('-') ? colors.danger : colors.text, fontSize: 26, fontWeight: '700', textAlign: START }}>
            {formatMoney(a.balance)}
          </Text>
          {a.balance.startsWith('-') ? <Badge label="احتياج تمويل" tone="danger" /> : null}
          <Body muted>الرصيد الافتتاحي: {formatMoney(a.openingBalance)}</Body>
        </Card>
      ))}
      <Body muted>الرصيدين محسوبين من دفتر الحركات بالكامل، ومحدش يقدر يعدّلهم يدوي.</Body>

      {isAdmin && !action ? (
        <View style={{ gap: 8 }}>
          <Button title="إيداع" variant="secondary" onPress={() => setAction('DEPOSIT')} />
          <Button title="سحب" variant="secondary" onPress={() => setAction('WITHDRAWAL')} />
          <Button title="تحويل بين الحسابين" variant="secondary" onPress={() => setAction('TRANSFER')} />
          <Button title="الرصيد الافتتاحي" variant="secondary" onPress={() => setAction('OPENING')} />
        </View>
      ) : null}
      {action ? <ActionForm action={action} reasonRequired={treasury.data.openingReasonRequired} onDone={() => setAction(null)} /> : null}

      <SectionTitle>دفتر الحركات</SectionTitle>
      <Choices value={filter} onChange={setFilter} options={[{ value: 'ALL', label: 'الكل' }, ...accountOptions]} />
      {ledger.isLoading ? <LoadingState /> : null}
      {ledger.data?.length === 0 ? <Body muted>مفيش حركات لسه.</Body> : null}
      {ledger.data?.map((l) => (
        <Card key={l.id}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: colors.text, fontWeight: '600', flex: 1, textAlign: START }}>
              {ledgerTypeLabels[l.type] ?? l.type} — {accountLabels[l.account]}
            </Text>
            <Text style={{ color: l.direction === 'IN' ? colors.success : colors.danger, fontWeight: '700' }}>
              {l.direction === 'IN' ? '+' : '−'} {formatMoney(l.amount)}
            </Text>
          </View>
          <Body muted>
            {formatDate(l.occurredAt.slice(0, 10))} · {l.description}
            {l.createdByName ? ` · ${l.createdByName}` : ''}
          </Body>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            {l.reversed ? <Badge label="معكوسة" tone="danger" /> : null}
            {l.overdraft ? <Badge label="بموافقة رصيد سالب" tone="danger" /> : null}
          </View>
        </Card>
      ))}
    </Screen>
  );
}
