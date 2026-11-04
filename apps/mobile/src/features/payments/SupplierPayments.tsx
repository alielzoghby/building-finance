import { isIsoDate } from '@bfm/domain';
import { router } from 'expo-router';
import { useState } from 'react';
import { Switch, Text, View } from 'react-native';
import type { OnBehalfResultDto, PaymentMethod } from '@bfm/contracts';
import { PersonPicker } from '@/features/people/PersonPicker';
import { newIdempotencyKey } from '@/lib/api';
import { usePermissions } from '@/lib/auth';
import { ApiError, errorMessage } from '@/lib/errors';
import { formatDate, formatMoney, MONEY_INPUT_RE, today } from '@/lib/format';
import { Badge, Banner, Body, Button, Card, Choices, Field, SectionTitle, MoneyField } from '@/ui/components';
import { colors, START } from '@/ui/theme';
import { previewOnBehalf, useExpensePayments, useOnBehalf, usePayExpense, useReverseExpensePayment } from './api';
import { accountLabels, methodLabels, periodLabel } from './labels';
import { OverdraftPrompt, isOverdraftError } from './OverdraftPrompt';
import { DateField } from '@/ui/DateField';

function overBudgetDetails(err: unknown): { over: string; after: string; budget: string } | null {
  return err instanceof ApiError && err.code === 'OVER_BUDGET_NOT_CONFIRMED' ? (err.details as { over: string; after: string; budget: string }) : null;
}

function OverBudgetConfirm({ err, confirmed, onChange }: { err: unknown; confirmed: boolean; onChange: (v: boolean) => void }) {
  const d = overBudgetDetails(err);
  if (!d) return null;
  return (
    <>
      <Banner message={`الصرف هيوصل ${formatMoney(d.after)} والمحدد للبند ${formatMoney(d.budget)}، يعني تجاوز ${formatMoney(d.over)}. التجاوز بيتدفع من فلوس العمارة، والمطلوب من السكان مش هيتغير.`} />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ color: colors.text, flex: 1, textAlign: START }}>أيوه، سجّله كتجاوز</Text>
        <Switch value={confirmed} onValueChange={onChange} />
      </View>
    </>
  );
}

/** Spending paid by the building (treasury), from Operating, Reserve or both. */
function TreasurySpendForm({ expenseId, remaining, onDone }: { expenseId: string; remaining: string; onDone: () => void }) {
  const pay = usePayExpense(expenseId);
  const [operating, setOperating] = useState(remaining === '0.00' ? '' : remaining);
  const [reserve, setReserve] = useState('');
  const [date, setDate] = useState(today());
  const [method, setMethod] = useState<PaymentMethod>('CASH');
  const [notes, setNotes] = useState('');
  const [confirmOver, setConfirmOver] = useState(false);
  const [asLoan, setAsLoan] = useState(true);
  const [key] = useState(newIdempotencyKey);

  const parts = [
    { account: 'OPERATING' as const, amount: operating.trim() },
    { account: 'RESERVE' as const, amount: reserve.trim() },
  ].filter((p) => p.amount !== '' && /[1-9]/.test(p.amount));
  const valid = parts.length > 0 && parts.every((p) => MONEY_INPUT_RE.test(p.amount)) && isIsoDate(date);
  const needsOverConfirm = !!overBudgetDetails(pay.error);
  const usesReserve = parts.some((p) => p.account === 'RESERVE');

  function submit(overdraft?: { approveOverdraft: true; overdraftReason: string }) {
    pay.mutate(
      { idempotencyKey: key, body: { sources: parts, paidDate: date, method, notes: notes.trim() || null, confirmOverBudget: confirmOver, reserveAsLoan: usesReserve && asLoan, ...(overdraft ?? {}) } },
      { onSuccess: onDone },
    );
  }

  return (
    <>
      <SectionTitle>صرف من الخزينة</SectionTitle>
      <Body muted>سجّل كل مرة صرفت فيها (مثلاً شحن 400، وبعدين 200).</Body>
      <MoneyField label="من الرصيد التشغيلي" value={operating} onChangeText={setOperating} />
      <MoneyField label="من الحصالة" value={reserve} onChangeText={setReserve} />
      {usesReserve ? (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ color: colors.text, flex: 1, textAlign: START }}>سلفة على الشهر (تترد للحصالة في قفل الشهر)</Text>
            <Switch value={asLoan} onValueChange={setAsLoan} />
          </View>
          <Body muted>
            {asLoan
              ? 'المبلغ ده بيتحسب على الشهر وبيزوّد المتاح له، وفي القفل بيترد للحصالة الأول قبل الفائض. لو التشغيلي مكفّاش، الباقي بتغطيه الحصالة.'
              : 'صرف نهائي من الحصالة (مش هيترد).'}
          </Body>
        </>
      ) : null}
      <DateField label="التاريخ" value={date} onChange={setDate} max={today()} />
      <Choices value={method} onChange={setMethod} options={(Object.keys(methodLabels) as PaymentMethod[]).map((k) => ({ value: k, label: methodLabels[k] }))} />
      <Field label="ملاحظات" value={notes} onChangeText={setNotes} />
      <OverBudgetConfirm err={pay.error} confirmed={confirmOver} onChange={setConfirmOver} />
      {isOverdraftError(pay.error) ? (
        <OverdraftPrompt error={pay.error} loading={pay.isPending} onApprove={(r) => submit({ approveOverdraft: true, overdraftReason: r })} />
      ) : (
        <>
          {pay.isError && !needsOverConfirm ? <Banner message={errorMessage(pay.error)} /> : null}
          <Button title="تسجيل الصرف" disabled={!valid || (needsOverConfirm && !confirmOver)} loading={pay.isPending} onPress={() => submit()} />
        </>
      )}
      <Button title="رجوع" variant="secondary" onPress={onDone} />
    </>
  );
}

/** A resident paid (part of) this expense out of pocket. */
function ResidentPaidForm({ expenseId, onDone }: { expenseId: string; onDone: () => void }) {
  const onBehalf = useOnBehalf(expenseId);
  const [personId, setPersonId] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today());
  const [notes, setNotes] = useState('');
  const [confirmOver, setConfirmOver] = useState(false);
  const [preview, setPreview] = useState<OnBehalfResultDto | null>(null);
  const [previewError, setPreviewError] = useState<unknown>(null);
  const [checking, setChecking] = useState(false);
  const [key] = useState(newIdempotencyKey);
  const valid = !!personId && MONEY_INPUT_RE.test(amount) && /[1-9]/.test(amount) && isIsoDate(date);
  const body = () => ({ personId: personId!, amount, paidDate: date, notes: notes.trim() || null, confirmOverBudget: confirmOver });

  async function review() {
    setChecking(true);
    setPreviewError(null);
    try {
      setPreview(await previewOnBehalf(expenseId, body()));
    } catch (err) {
      setPreviewError(err);
    } finally {
      setChecking(false);
    }
  }

  if (preview) {
    return (
      <>
        <SectionTitle>مراجعة</SectionTitle>
        <Body>المبلغ {formatMoney(amount)} هيتسجل كإيصال باسمه، ويتخصم من مستحقاته:</Body>
        {preview.allocations.length === 0 ? <Body muted>مفيش عليه مستحقات.</Body> : null}
        {preview.allocations.map((a) => (
          <Body key={a.monthId}>
            {periodLabel(a)}: {formatMoney(a.amount)}
          </Body>
        ))}
        {preview.creditAmount !== '0.00' ? (
          <Banner tone="success" message={`${formatMoney(preview.creditAmount)} زيادة عن مستحقاته، هتتسجل فلوس ليه عند العمارة (ترجع له أو تتخصم من مستحقاته الجاية).`} />
        ) : null}
        <Body muted>الخزينة مش هتتأثر، لأن الفلوس ما دخلتش فيها.</Body>
        {onBehalf.isError ? <Banner message={errorMessage(onBehalf.error)} /> : null}
        <Button
          title="تأكيد"
          loading={onBehalf.isPending}
          onPress={() => onBehalf.mutate({ idempotencyKey: key, body: body() }, { onSuccess: (r) => router.push({ pathname: '/payments/[id]', params: { id: r.paymentId } }) })}
        />
        <Button title="تعديل" variant="secondary" onPress={() => setPreview(null)} />
      </>
    );
  }

  return (
    <>
      <SectionTitle>ساكن دفعها من جيبه</SectionTitle>
      <PersonPicker value={personId} onChange={setPersonId} />
      <MoneyField label="المبلغ اللي دفعه" value={amount} onChangeText={setAmount} />
      <DateField label="التاريخ" value={date} onChange={setDate} max={today()} />
      <Field label="ملاحظات" value={notes} onChangeText={setNotes} />
      <OverBudgetConfirm err={previewError} confirmed={confirmOver} onChange={setConfirmOver} />
      {previewError && !overBudgetDetails(previewError) ? <Banner message={errorMessage(previewError)} /> : null}
      <Button title="مراجعة" disabled={!valid || (!!overBudgetDetails(previewError) && !confirmOver)} loading={checking} onPress={() => void review()} />
      <Button title="رجوع" variant="secondary" onPress={onDone} />
    </>
  );
}

/** Expense screen section "الصرف الفعلي": the expense total is the budget; spending is recorded against it. */
export function SupplierPayments({ expenseId }: { expenseId: string }) {
  const { canOperate, isAdmin } = usePermissions();
  const q = useExpensePayments(expenseId);
  const reverse = useReverseExpensePayment();
  const [mode, setMode] = useState<null | 'treasury' | 'resident'>(null);
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  if (!q.data) return null;
  const d = q.data;

  return (
    <Card>
      <SectionTitle>الصرف الفعلي</SectionTitle>
      <Body>المحدد للبند: {formatMoney(d.totalAmount)}</Body>
      <Body>المصروف منه: {formatMoney(d.paidAmount)}</Body>
      {d.overBudget !== '0.00' ? <Badge label={`تجاوز ${formatMoney(d.overBudget)}`} tone="danger" /> : <Body>الباقي: {formatMoney(d.remainingToSupplier)}</Body>}

      {d.payments.map((p) => (
        <View key={p.id} style={{ gap: 4, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 }}>
          <Text style={{ color: colors.text, textAlign: START, textDecorationLine: p.status === 'REVERSED' ? 'line-through' : 'none' }}>
            {formatDate(p.paidAt.slice(0, 10))} — {formatMoney(p.amount)}
          </Text>
          {p.funding === 'RESIDENT' ? (
            <Text
              style={{ color: colors.primary, textAlign: START }}
              onPress={() => p.residentPaymentId && router.push({ pathname: '/payments/[id]', params: { id: p.residentPaymentId } })}
            >
              دفعها {p.paidByName} من جيبه (الإيصال)
            </Text>
          ) : (
            <Body muted>{p.sources.map((s) => `${s.loan ? 'سلفة من الحصالة' : accountLabels[s.account]}: ${formatMoney(s.amount)}`).join(' · ')}</Body>
          )}
          {p.status === 'REVERSED' ? <Badge label={`معكوسة: ${p.reversalReason ?? ''}`} tone="danger" /> : null}
          {isAdmin && p.status === 'POSTED' && p.funding === 'TREASURY' && reversingId !== p.id ? (
            <Text style={{ color: colors.danger, textAlign: START }} onPress={() => { setReversingId(p.id); setReason(''); reverse.reset(); }}>
              عكس
            </Text>
          ) : null}
          {reversingId === p.id ? (
            <>
              <Field label="سبب العكس *" value={reason} onChangeText={setReason} />
              {reverse.isError ? <Banner message={errorMessage(reverse.error)} /> : null}
              <Button
                title="تأكيد العكس"
                variant="danger"
                disabled={reason.trim().length < 3}
                loading={reverse.isPending}
                onPress={() => reverse.mutate({ id: p.id, body: { reason: reason.trim() } }, { onSuccess: () => setReversingId(null) })}
              />
              <Button title="رجوع" variant="secondary" onPress={() => setReversingId(null)} />
            </>
          ) : null}
        </View>
      ))}

      {canOperate && !mode ? (
        <>
          <Button title="تسجيل صرف من الخزينة" onPress={() => setMode('treasury')} />
          <Button title="ساكن دفعها من جيبه" variant="secondary" onPress={() => setMode('resident')} />
        </>
      ) : null}
      {mode === 'treasury' ? <TreasurySpendForm expenseId={expenseId} remaining={d.remainingToSupplier} onDone={() => setMode(null)} /> : null}
      {mode === 'resident' ? <ResidentPaidForm expenseId={expenseId} onDone={() => setMode(null)} /> : null}
    </Card>
  );
}
