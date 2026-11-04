import { Money } from '@bfm/domain';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import type { ClosingBlocker } from '@bfm/contracts';
import { useCloseMonth, useClosingPreview } from '@/features/expenses/api';
import { ClosingFigures } from '@/features/expenses/ClosingFigures';
import { OverdraftPrompt, isOverdraftError } from '@/features/payments/OverdraftPrompt';
import { newIdempotencyKey } from '@/lib/api';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatMoney, MONEY_INPUT_RE, monthLabel } from '@/lib/format';
import { Banner, Body, Button, Card, ErrorState, Field, LoadingState, Screen, SectionTitle, MoneyField } from '@/ui/components';

const blockerLabels: Record<ClosingBlocker, string> = {
  NOT_READY: 'لازم تحوّل الشهر لـ "جاهز للمراجعة" الأول.',
  NOT_ENDED: 'الشهر لسه ما خلصش. تقدر تقفله بعد آخر يوم فيه.',
  PREVIOUS_NOT_CLOSED: 'لازم تقفل الشهر اللي قبله الأول.',
  HAS_DRAFTS: 'فيه مسودات: اعتمدها أو الغيها الأول.',
};

/** Pre-closing review and the ADMIN's explicit surplus/deficit decision (USER_FLOWS §9). */
export default function CloseMonthScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { isAdmin } = usePermissions();
  const q = useClosingPreview(id);
  const close = useCloseMonth(id);
  const [transfer, setTransfer] = useState('');
  const [cover, setCover] = useState('0');
  const [notes, setNotes] = useState('');
  const [key] = useState(newIdempotencyKey);

  // Default: propose transferring the whole surplus; deficit coverage starts at 0 (nothing automatic).
  useEffect(() => {
    if (q.data && transfer === '') setTransfer(q.data.figures.transferableSurplus);
  }, [q.data, transfer]);

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const p = q.data;
  const f = p.figures;
  const surplus = Money.parse(f.transferableSurplus);
  const deficit = Money.parse(f.deficit);
  const ok = (s: string, max: Money) => MONEY_INPUT_RE.test(s) && Money.parse(s) <= max;
  const valid = ok(transfer || '0', surplus) && ok(cover || '0', deficit);

  function submit(overdraft?: { approveOverdraft: true; overdraftReason: string }) {
    close.mutate(
      { idempotencyKey: key, body: { surplusTransfer: transfer || '0', deficitCover: cover || '0', notes: notes.trim() || null, ...(overdraft ?? {}) } },
      { onSuccess: () => router.replace({ pathname: '/months/closure/[id]', params: { id } }) },
    );
  }

  return (
    <Screen>
      <Card>
        <SectionTitle>قفل شهر {monthLabel(p.year, p.month)}</SectionTitle>
        {p.blockers.map((b) => (
          <Banner key={b} message={blockerLabels[b]} />
        ))}
      </Card>

      <ClosingFigures f={f} />

      <Card>
        <SectionTitle>البنود</SectionTitle>
        {p.expenses.map((e) => (
          <Body key={e.expenseId}>
            {e.name}: المحدد {formatMoney(e.budget)} · المصروف {formatMoney(e.spent)}
            {e.over !== '0.00' ? ` · تجاوز ${formatMoney(e.over)}` : ` · توفير ${formatMoney(e.saving)}`}
          </Body>
        ))}
      </Card>

      <Card>
        <SectionTitle>القرار</SectionTitle>
        {f.reserveLoanRepayment !== "0.00" ? (
          <Banner tone="info" message={`هيترد ${formatMoney(f.reserveLoanRepayment)} للحصالة تلقائي (استرداد سحب من الحصالة) قبل حساب الفائض.`} />
        ) : null}
        {f.reserveLoanCovered !== "0.00" ? (
          <Body muted>{formatMoney(f.reserveLoanCovered)} من السلفة مش هيترد (التشغيلي مكفّاش) وبتغطيه الحصالة.</Body>
        ) : null}
        {surplus > 0 ? (
          <>
            <Body>فائض الشهر: {formatMoney(f.transferableSurplus)}. تقدر ترحّله كله أو جزء منه للحصالة، أو تسيبه في التشغيلي (اكتب 0).</Body>
            <MoneyField label="المبلغ اللي هيترحّل للحصالة" value={transfer} onChangeText={setTransfer} error={ok(transfer || '0', surplus) ? null : 'أكبر من الفائض'} />
          </>
        ) : null}
        {deficit > 0 ? (
          <>
            <Body>عجز الشهر: {formatMoney(f.deficit)} (الحصالة فيها {formatMoney(p.reserveNow)}). تقدر تغطيه كله أو جزء منه من الحصالة، أو تسيبه ظاهر كاحتياج تمويل (اكتب 0).</Body>
            <MoneyField label="المبلغ اللي هيتغطى من الحصالة" value={cover} onChangeText={setCover} error={ok(cover || '0', deficit) ? null : 'أكبر من العجز'} />
          </>
        ) : null}
        {surplus === 0 && deficit === 0 ? <Body muted>مفيش فائض ولا عجز.</Body> : null}
        <Field label="ملاحظات" value={notes} onChangeText={setNotes} multiline />
        {isOverdraftError(close.error) ? (
          <OverdraftPrompt error={close.error} loading={close.isPending} onApprove={(r) => submit({ approveOverdraft: true, overdraftReason: r })} />
        ) : (
          <>
            {close.isError ? <Banner message={errorMessage(close.error)} /> : null}
            {isAdmin ? (
              <Button title="تأكيد قفل الشهر" variant="danger" disabled={!p.canClose || !valid} loading={close.isPending} onPress={() => submit()} />
            ) : (
              <Body muted>قفل الشهر للمدير بس.</Body>
            )}
          </>
        )}
        <Body muted>بعد القفل: المصروفات والتسويات بتتقفل، والأرقام دي بتتحفظ زي ما هي. التحصيل المتأخر والصرف على البنود مسموحين.</Body>
      </Card>
    </Screen>
  );
}
