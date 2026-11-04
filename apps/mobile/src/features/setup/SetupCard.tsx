import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { firstDayOfMonth } from '@bfm/domain';
import { api } from '@/lib/api';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatDate, monthLabel, today } from '@/lib/format';
import { Badge, Banner, Body, Button, Card, ErrorState, Field, LoadingState, SectionTitle } from '@/ui/components';
import { useSetup, useSetupAction } from './api';

/** First accounting month; changeable by ADMIN while no month exists. */
function StartMonth({ startDate, canChange }: { startDate: string; canChange: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const current = { year: Number(startDate.slice(0, 4)), month: Number(startDate.slice(5, 7)) };
  const [year, setYear] = useState(String(current.year));
  const [month, setMonth] = useState(String(current.month));
  const save = useMutation({
    mutationFn: (systemStartDate: string) => api.request('PATCH', '/building', { systemStartDate }),
    onSuccess: () => Promise.all(['setup', 'months'].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });
  const y = Number(year);
  const m = Number(month);
  const valid = Number.isInteger(y) && y >= 2000 && y <= 2100 && Number.isInteger(m) && m >= 1 && m <= 12;

  return (
    <>
      <Body>أول شهر محاسبي: {monthLabel(current.year, current.month)}</Body>
      {canChange && !editing ? (
        <Button title="تغيير أول شهر" variant="secondary" onPress={() => { const t = today(); setYear(t.slice(0, 4)); setMonth(String(Number(t.slice(5, 7)))); setEditing(true); }} />
      ) : null}
      {editing ? (
        <>
          {save.isError ? <Banner message={errorMessage(save.error)} /> : null}
          <Field label="السنة" value={year} onChangeText={setYear} keyboardType="number-pad" />
          <Field label="الشهر (1-12)" value={month} onChangeText={setMonth} keyboardType="number-pad" />
          <Button
            title={valid ? `حفظ (${monthLabel(y, m)})` : 'حفظ'}
            disabled={!valid}
            loading={save.isPending}
            onPress={() => save.mutate(firstDayOfMonth(y, m), { onSuccess: () => setEditing(false) })}
          />
          <Button title="رجوع" variant="secondary" onPress={() => setEditing(false)} />
        </>
      ) : null}
    </>
  );
}

/** Settings → "تجهيز البيانات": checklist + complete / reopen setup (ADMIN). */
export function SetupCard() {
  const { isAdmin } = usePermissions();
  const q = useSetup();
  const action = useSetupAction();
  const [confirming, setConfirming] = useState(false);

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const c = s.checklist;
  const inSetup = s.status === 'IN_SETUP';

  return (
    <Card>
      <SectionTitle>تجهيز البيانات</SectionTitle>
      <Badge label={inSetup ? 'وضع التجهيز' : 'معتمد'} tone={inSetup ? 'neutral' : 'success'} />
      {inSetup ? (
        <Body muted>
          وانت في وضع التجهيز تقدر تمسح أي شخص أو شقة أو مسؤولية اتضافت غلط، وتعدّل تواريخ المسؤولية براحتك. المسح بيشيل العنصر من غير أي أثر.
        </Body>
      ) : (
        <Body muted>اتعتمد {s.completedAt ? `يوم ${formatDate(s.completedAt.slice(0, 10))}` : ''}. التصحيح دلوقتي بالطرق العادية (تغيير مسؤول، إيقاف) من غير مسح.</Body>
      )}

      <StartMonth startDate={s.systemStartDate} canChange={isAdmin && s.canChangeStartDate} />

      <Body>السكان: {c.persons} · الشقق: {c.apartments} · المصروفات المتكررة: {c.templates}</Body>
      {c.apartmentsWithoutResponsible.length ? (
        <Body muted>شقق من غير مسؤول: {c.apartmentsWithoutResponsible.join('، ')}</Body>
      ) : null}
      {c.personsWithoutApartments.length ? (
        <Body muted>أشخاص من غير شقق: {c.personsWithoutApartments.join('، ')}</Body>
      ) : null}

      {action.isError ? <Banner message={errorMessage(action.error)} /> : null}

      {isAdmin && inSetup && !confirming ? <Button title="اعتماد التجهيز" onPress={() => setConfirming(true)} /> : null}
      {isAdmin && inSetup && confirming ? (
        <>
          <Banner message="بعد الاعتماد مش هتقدر تمسح أشخاص أو شقق. هتقدر ترجع لوضع التجهيز بس لو لسه ما فتحتش أي شهر." />
          <Button title="تأكيد الاعتماد" loading={action.isPending} onPress={() => action.mutate('complete', { onSuccess: () => setConfirming(false) })} />
          <Button title="رجوع" variant="secondary" onPress={() => setConfirming(false)} />
        </>
      ) : null}
      {isAdmin && !inSetup && s.canReopen ? (
        <Button title="رجوع لوضع التجهيز" variant="secondary" loading={action.isPending} onPress={() => action.mutate('reopen')} />
      ) : null}
      {isAdmin && !inSetup && !s.canReopen ? (
        <Body muted>مينفعش ترجع لوضع التجهيز لأن فيه شهر محاسبي اتفتح.</Body>
      ) : null}
      {!isAdmin && inSetup ? <Body muted>اعتماد التجهيز للمدير بس.</Body> : null}
    </Card>
  );
}
