import { isIsoDate } from '@bfm/domain';
import { useState } from 'react';
import type { AccountTypeValue } from '@bfm/contracts';
import { newIdempotencyKey } from '@/lib/api';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatMoney, MONEY_INPUT_RE, today } from '@/lib/format';
import { Banner, Body, Button, Card, Choices, Field, SectionTitle, MoneyField } from '@/ui/components';
import { useCreditAction, useResidentCredit } from './api';
import { accountLabels } from './labels';
import { OverdraftPrompt, isOverdraftError } from './OverdraftPrompt';
import { DateField } from '@/ui/DateField';

const kindLabels = {
  ON_BEHALF_EXCESS: 'زيادة من مصروف دفعه',
  REALLOCATION: 'إعادة توزيع',
  REFUND: 'اتردّ له',
  APPLIED_TO_DUES: 'اتخصم من مستحقاته',
  REVERSAL: 'عكس',
} as const;

/** Money the building owes this resident (only from expenses they paid out of pocket). */
export function ResidentCreditCard({ personId }: { personId: string }) {
  const { canOperate, isAdmin } = usePermissions();
  const q = useResidentCredit(personId);
  const action = useCreditAction(personId);
  const [refunding, setRefunding] = useState(false);
  const [amount, setAmount] = useState('');
  const [account, setAccount] = useState<AccountTypeValue>('OPERATING');
  const [date, setDate] = useState(today());
  const [applyKey, setApplyKey] = useState(newIdempotencyKey);
  const [refundKey, setRefundKey] = useState(newIdempotencyKey);

  if (!q.data || (q.data.balance === '0.00' && q.data.entries.length === 0)) return null;
  const c = q.data;
  const valid = MONEY_INPUT_RE.test(amount) && /[1-9]/.test(amount) && isIsoDate(date);

  function refund(overdraft?: { approveOverdraft: true; overdraftReason: string }) {
    action.mutate(
      { kind: 'refund', idempotencyKey: refundKey, body: { amount, account, date, ...(overdraft ?? {}) } },
      { onSuccess: () => { setRefunding(false); setAmount(''); setRefundKey(newIdempotencyKey()); } },
    );
  }

  return (
    <Card>
      <SectionTitle>فلوس ليه عند العمارة: {formatMoney(c.balance)}</SectionTitle>
      <Body muted>من مصروفات دفعها من جيبه وزادت عن مستحقاته.</Body>
      {c.entries.slice(0, 5).map((e) => (
        <Body key={e.id} muted>
          {formatDate(e.createdAt.slice(0, 10))} · {kindLabels[e.kind]} · {e.direction === 'IN' ? '+' : '−'}
          {formatMoney(e.amount)}
        </Body>
      ))}
      {action.isError && !isOverdraftError(action.error) ? <Banner message={errorMessage(action.error)} /> : null}

      {c.balance !== '0.00' && canOperate && !refunding ? (
        <Button
          title="خصم من مستحقاته"
          loading={action.isPending}
          onPress={() => action.mutate({ kind: 'apply', idempotencyKey: applyKey }, { onSuccess: () => setApplyKey(newIdempotencyKey()) })}
        />
      ) : null}
      {c.balance !== '0.00' && isAdmin && !refunding ? (
        <Button title="رد المبلغ له نقداً" variant="secondary" onPress={() => { setRefunding(true); setAmount(c.balance); action.reset(); }} />
      ) : null}

      {refunding ? (
        <>
          <MoneyField label="المبلغ" value={amount} onChangeText={setAmount} />
          <Body muted>يخرج من:</Body>
          <Choices value={account} onChange={setAccount} options={(['OPERATING', 'RESERVE'] as const).map((a) => ({ value: a, label: accountLabels[a] }))} />
          <DateField label="التاريخ" value={date} onChange={setDate} max={today()} />
          {isOverdraftError(action.error) ? (
            <OverdraftPrompt error={action.error} loading={action.isPending} onApprove={(r) => refund({ approveOverdraft: true, overdraftReason: r })} />
          ) : (
            <Button title="تأكيد الرد" disabled={!valid} loading={action.isPending} onPress={() => refund()} />
          )}
          <Button title="رجوع" variant="secondary" onPress={() => setRefunding(false)} />
        </>
      ) : null}
    </Card>
  );
}
