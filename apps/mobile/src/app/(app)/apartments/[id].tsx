import { isIsoDate } from '@bfm/domain';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useApartment, useApartmentAction } from '@/features/people/api';
import { LateJoinBanner } from '@/features/people/LateJoinBanner';
import { PersonPicker } from '@/features/people/PersonPicker';
import { useInSetup } from '@/features/setup/api';
import { ApartmentSetupTools } from '@/features/setup/ApartmentSetupTools';
import { usePermissions } from '@/lib/auth';
import { errorMessage } from '@/lib/errors';
import { formatDate, today } from '@/lib/format';
import { Badge, Banner, Body, Button, Card, ErrorState, Field, ListRow, LoadingState, Screen, SectionTitle } from '@/ui/components';
import { DateField } from '@/ui/DateField';

type Panel = null | 'assign' | 'change' | 'end' | 'status';

export default function ApartmentDetailsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { canOperate } = usePermissions();
  const q = useApartment(id);
  const action = useApartmentAction(id);
  const inSetup = useInSetup();

  const [panel, setPanel] = useState<Panel>(null);
  const [personId, setPersonId] = useState<string | null>(null);
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const a = q.data;
  const open = a.assignments.find((x) => x.validTo === null) ?? null;

  function openPanel(p: Panel) {
    action.reset();
    setPanel(p);
    setPersonId(null);
    setDate(today());
    setReason('');
  }
  const done = { onSuccess: () => setPanel(null) };
  const dateOk = isIsoDate(date);
  const reasonOk = reason.trim().length >= 3;

  return (
    <Screen>
      <LateJoinBanner apartmentId={id} />
      <Card>
        <SectionTitle>
          شقة {a.apartmentNumber} — الدور {a.floorNumber}
        </SectionTitle>
        <Badge label={a.status === 'ACTIVE' ? 'نشطة' : 'غير نشطة'} tone={a.status === 'ACTIVE' ? 'success' : 'danger'} />
        <Body>
          المسؤول الحالي: {a.currentAssignment ? a.currentAssignment.personName : 'لا يوجد'}
        </Body>
      </Card>

      {canOperate && a.status === 'ACTIVE' ? (
        <Card>
          {!open ? <Button title="تعيين مسؤول" onPress={() => openPanel('assign')} /> : null}
          {open ? <Button title="تغيير المسؤول" onPress={() => openPanel('change')} /> : null}
          {open ? <Button title="إنهاء المسؤولية" variant="secondary" onPress={() => openPanel('end')} /> : null}
          {!open ? <Button title="إيقاف الشقة" variant="secondary" onPress={() => openPanel('status')} /> : null}
        </Card>
      ) : null}
      {canOperate && a.status === 'INACTIVE' ? (
        <Button title="إعادة تفعيل الشقة" variant="secondary" onPress={() => openPanel('status')} />
      ) : null}

      {panel ? (
        <Card>
          {action.isError ? <Banner message={errorMessage(action.error)} /> : null}

          {panel === 'assign' || panel === 'change' ? (
            <>
              <SectionTitle>{panel === 'assign' ? 'تعيين مسؤول' : 'تغيير المسؤول'}</SectionTitle>
              <PersonPicker value={personId} onChange={setPersonId} excludeId={open?.personId} />
              <DateField
                label={panel === 'assign' ? 'بداية المسؤولية' : 'تاريخ بداية المسؤول الجديد'}
                value={date}
                onChange={setDate}
                error={dateOk ? null : 'تاريخ غير صحيح'}
              />
              {panel === 'change' ? (
                <>
                  <Body muted>مسؤولية الشخص الحالي هتنتهي في اليوم السابق للتاريخ ده، وتاريخه هيفضل محفوظ.</Body>
                  <Field label="السبب *" value={reason} onChangeText={setReason} />
                </>
              ) : null}
              <Button
                title="تأكيد"
                loading={action.isPending}
                disabled={!personId || !dateOk || (panel === 'change' && !reasonOk)}
                onPress={() =>
                  panel === 'assign'
                    ? action.mutate({ kind: 'assign', body: { personId: personId!, validFrom: date } }, done)
                    : action.mutate({ kind: 'change', body: { personId: personId!, effectiveFrom: date, reason: reason.trim() } }, done)
                }
              />
            </>
          ) : null}

          {panel === 'end' ? (
            <>
              <SectionTitle>إنهاء المسؤولية</SectionTitle>
              <DateField label="آخر يوم مسؤولية" value={date} onChange={setDate} error={dateOk ? null : 'تاريخ غير صحيح'} />
              <Field label="السبب *" value={reason} onChangeText={setReason} />
              <Button
                title="تأكيد"
                variant="danger"
                loading={action.isPending}
                disabled={!dateOk || !reasonOk}
                onPress={() => action.mutate({ kind: 'end', body: { validTo: date, reason: reason.trim() } }, done)}
              />
            </>
          ) : null}

          {panel === 'status' ? (
            <>
              <SectionTitle>{a.status === 'ACTIVE' ? 'إيقاف الشقة' : 'إعادة تفعيل الشقة'}</SectionTitle>
              <Field label="السبب *" value={reason} onChangeText={setReason} />
              <Button
                title="تأكيد"
                variant={a.status === 'ACTIVE' ? 'danger' : 'primary'}
                loading={action.isPending}
                disabled={!reasonOk}
                onPress={() =>
                  action.mutate(
                    { kind: 'status', body: { status: a.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE', reason: reason.trim() } },
                    done,
                  )
                }
              />
            </>
          ) : null}

          <Button title="إلغاء" variant="secondary" onPress={() => setPanel(null)} />
        </Card>
      ) : null}

      {canOperate && inSetup ? <ApartmentSetupTools apartment={a} /> : null}

      <SectionTitle>سجل المسؤولين</SectionTitle>
      {a.assignments.length === 0 ? <Body muted>مفيش سجل مسؤولية للشقة دي.</Body> : null}
      {a.assignments.map((x) => (
        <ListRow
          key={x.id}
          title={x.personName}
          subtitle={`من ${formatDate(x.validFrom)} ${x.validTo ? `إلى ${formatDate(x.validTo)}` : '(حالي)'}`}
          onPress={() => router.push({ pathname: '/people/[id]', params: { id: x.personId } })}
        />
      ))}
    </Screen>
  );
}
