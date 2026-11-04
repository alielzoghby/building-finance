import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import {
  useApproveDrafts,
  useChangeMonthStatus,
  useDeleteMonth,
  useGenerateRecurring,
  useMonth,
  useMonthExpenses,
} from '@/features/expenses/api';
import { approvalLabels, methodLabels, monthStatusLabels } from '@/features/expenses/labels';
import { useMonthDues } from '@/features/dues/api';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatMoney, monthLabel } from '@/lib/format';
import { Badge, Banner, Body, Button, Card, EmptyState, ErrorState, ListRow, LoadingState, Screen, SectionTitle } from '@/ui/components';

function MonthDuesSection({ monthId }: { monthId: string }) {
  const dues = useMonthDues(monthId);
  if (dues.isLoading || !dues.data) return null;
  const d = dues.data;
  return (
    <>
      <SectionTitle>مستحقات السكان</SectionTitle>
      {d.persons.length === 0 ? (
        <Body muted>مفيش مستحقات لسه. المستحقات بتظهر لما المصروفات تتعتمد.</Body>
      ) : (
        <>
          <Body>
            الإجمالي: {formatMoney(d.totals.totalDue)} · المدفوع: {formatMoney(d.totals.paidAmount)} · المتبقي: {formatMoney(d.totals.remainingAmount)}
          </Body>
          {d.persons.map((p) => (
            <ListRow
              key={p.personId}
              title={`${p.personName} — ${formatMoney(p.totalDue)}`}
              subtitle={`مصروفات ${formatMoney(p.expenseAmount)}${p.adjustmentAmount !== '0.00' ? ` · تسويات ${formatMoney(p.adjustmentAmount)}` : ''} · متبقي ${formatMoney(p.remainingAmount)}`}
              onPress={() => router.push({ pathname: '/people/statement/[id]', params: { id: p.personId } })}
            />
          ))}
        </>
      )}
    </>
  );
}

export default function MonthScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { canOperate } = usePermissions();
  const month = useMonth(id);
  const expenses = useMonthExpenses(id);
  const status = useChangeMonthStatus(id);
  const generate = useGenerateRecurring(id);
  const approveAll = useApproveDrafts(id);
  const del = useDeleteMonth(id);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { isAdmin } = usePermissions();
  const [notice, setNotice] = useState<{ msg: string; tone: 'success' | 'danger' } | null>(null);

  if (month.isLoading || expenses.isLoading) return <LoadingState />;
  if (month.isError || !month.data) return <ErrorState message={errorMessage(month.error)} onRetry={() => void month.refetch()} />;
  const m = month.data;
  const editable = m.status === 'OPEN' || m.status === 'ACTIVE';
  const actionError = status.error ?? generate.error ?? approveAll.error;

  return (
    <Screen>
      <Card>
        <SectionTitle>{monthLabel(m.year, m.month)}</SectionTitle>
        <Badge label={monthStatusLabels[m.status].label} tone={monthStatusLabels[m.status].tone} />
        <Body>إجمالي المعتمد: {formatMoney(m.approvedTotal)}</Body>
        <Body muted>
          {m.counts.approved} معتمد · {m.counts.draft} مسودة · {m.counts.cancelled + m.counts.reversed} ملغي/معكوس
        </Body>
        {!editable ? <Body muted>الشهر ده مش بيقبل إضافة أو تعديل مصروفات دلوقتي.</Body> : null}
        {m.status === 'CLOSED' ? (
          <Button title="ملخص القفل" variant="secondary" onPress={() => router.push({ pathname: '/months/closure/[id]', params: { id } })} />
        ) : null}
      </Card>

      {notice ? <Banner message={notice.msg} tone={notice.tone} /> : null}
      {actionError ? <Banner message={errorMessage(actionError)} /> : null}

      {canOperate ? (
        <Card>
          {editable ? (
            <Button title="إضافة مصروف متغير" onPress={() => router.push({ pathname: '/expenses/new', params: { monthId: id } })} />
          ) : null}
          {editable && m.counts.draft > 0 ? (
            <Button
              title={`اعتماد كل المسودات (${m.counts.draft})`}
              loading={approveAll.isPending}
              onPress={() =>
                approveAll.mutate(undefined, {
                  onSuccess: (r) =>
                    setNotice(
                      r.failed.length
                        ? { msg: `اتعتمد ${r.approved.length}، وفشل ${r.failed.length}: ${r.failed.map((f) => f.name).join('، ')}`, tone: 'danger' }
                        : { msg: `اتعتمد ${r.approved.length} مصروف.`, tone: 'success' },
                    ),
                })
              }
            />
          ) : null}
          {editable ? (
            <Button
              title="توليد المصروفات المتكررة"
              variant="secondary"
              loading={generate.isPending}
              onPress={() =>
                generate.mutate(undefined, {
                  onSuccess: (r) => setNotice({ msg: r.created ? `اتولد ${r.created} مصروف.` : 'مفيش مصروفات متكررة جديدة.', tone: 'success' }),
                })
              }
            />
          ) : null}
          {m.status === 'OPEN' ? (
            <Button title="تفعيل الشهر" variant="secondary" loading={status.isPending} onPress={() => status.mutate({ status: 'ACTIVE' })} />
          ) : null}
          {m.status === 'ACTIVE' ? (
            <Button title="تجهيز للمراجعة والقفل" variant="secondary" loading={status.isPending} onPress={() => status.mutate({ status: 'READY' })} />
          ) : null}
          {m.status === 'READY' ? (
            <>
              <Button title="مراجعة وقفل الشهر" onPress={() => router.push({ pathname: '/months/close/[id]', params: { id } })} />
              <Button title="رجوع للتعديل (نشط)" variant="secondary" loading={status.isPending} onPress={() => status.mutate({ status: 'ACTIVE' })} />
            </>
          ) : null}
        </Card>
      ) : null}

      {isAdmin && (m.status === 'OPEN' || m.status === 'ACTIVE') && m.counts.approved === 0 && m.counts.reversed === 0 ? (
        <Card>
          {del.isError ? <Banner message={errorMessage(del.error)} /> : null}
          {confirmDelete ? (
            <>
              <Banner message={`هيتحذف ${monthLabel(m.year, m.month)} وكل المسودات اللي فيه. ده مسموح بس لآخر شهر ولو ما فيهوش أي حاجة مالية.`} />
              <Button title="تأكيد الحذف" variant="danger" loading={del.isPending} onPress={() => del.mutate(undefined, { onSuccess: () => router.back() })} />
              <Button title="رجوع" variant="secondary" onPress={() => setConfirmDelete(false)} />
            </>
          ) : (
            <Button title="حذف الشهر (اتفتح بالغلط)" variant="danger" onPress={() => { del.reset(); setConfirmDelete(true); }} />
          )}
        </Card>
      ) : null}

      <MonthDuesSection monthId={id} />

      <SectionTitle>المصروفات</SectionTitle>
      {expenses.isError ? <ErrorState message={errorMessage(expenses.error)} onRetry={() => void expenses.refetch()} /> : null}
      {expenses.data?.length === 0 ? <EmptyState title="مفيش مصروفات في الشهر ده" /> : null}
      {expenses.data?.map((e) => (
        <ListRow
          key={e.id}
          title={`${e.name} — ${formatMoney(e.totalAmount)}`}
          subtitle={`${e.expenseType === 'RECURRING' ? 'متكرر' : 'متغير'} · ${methodLabels[e.allocationMethod]} · ${e.participantCount} مشارك${
            e.approvalStatus === 'APPROVED' ? ` · اتصرف ${formatMoney(e.spentAmount)}` : ''
          }`}
          right={<Badge label={approvalLabels[e.approvalStatus].label} tone={approvalLabels[e.approvalStatus].tone} />}
          onPress={() => router.push({ pathname: '/expenses/[id]', params: { id: e.id } })}
        />
      ))}
    </Screen>
  );
}
