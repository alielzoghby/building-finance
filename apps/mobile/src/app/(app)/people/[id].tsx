import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { useChangePersonStatus, usePerson, useUpdatePerson } from '@/features/people/api';
import { useDeletePerson, useInSetup } from '@/features/setup/api';
import { usePermissions } from '@/lib/auth';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { formatDate } from '@/lib/format';
import { Badge, Banner, Body, Button, Card, ErrorState, Field, ListRow, LoadingState, Screen, SectionTitle } from '@/ui/components';

export default function PersonDetailsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { canOperate } = usePermissions();
  const q = usePerson(id);
  const update = useUpdatePerson(id);
  const status = useChangePersonStatus(id);
  const inSetup = useInSetup();
  const del = useDeletePerson();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [editing, setEditing] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [statusReason, setStatusReason] = useState('');

  useEffect(() => {
    if (q.data && !editing) {
      setFullName(q.data.fullName);
      setPhone(q.data.phone ?? '');
      setNotes(q.data.notes ?? '');
    }
  }, [q.data, editing]);

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const p = q.data;
  const errors = fieldErrors(update.error);
  const nextStatus = p.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';

  return (
    <Screen>
      <Card>
        {editing ? (
          <>
            {update.isError ? <Banner message={errorMessage(update.error)} /> : null}
            <Field label="الاسم" value={fullName} onChangeText={setFullName} error={errors.fullName} />
            <Field label="رقم التليفون" value={phone} onChangeText={setPhone} keyboardType="phone-pad" error={errors.phone} />
            <Field label="ملاحظات" value={notes} onChangeText={setNotes} multiline />
            <Button
              title="حفظ التعديلات"
              loading={update.isPending}
              onPress={() =>
                update.mutate(
                  { fullName, phone: phone.trim() || null, notes: notes.trim() || null },
                  { onSuccess: () => setEditing(false) },
                )
              }
            />
            <Button title="إلغاء" variant="secondary" onPress={() => setEditing(false)} />
          </>
        ) : (
          <>
            <SectionTitle>{p.fullName}</SectionTitle>
            <Badge label={p.status === 'ACTIVE' ? 'نشط' : 'غير نشط'} tone={p.status === 'ACTIVE' ? 'success' : 'danger'} />
            <Body>التليفون: {p.phone ?? '—'}</Body>
            {p.notes ? <Body muted>{p.notes}</Body> : null}
            {canOperate ? <Button title="تعديل" variant="secondary" onPress={() => setEditing(true)} /> : null}
          </>
        )}
      </Card>

      <Button title="كشف الحساب" onPress={() => router.push({ pathname: '/people/statement/[id]', params: { id } })} />

      <SectionTitle>الشقق الحالية</SectionTitle>
      {p.currentApartments.length === 0 ? <Body muted>مش مسؤول عن أي شقة حالياً.</Body> : null}
      {p.currentApartments.map((a) => (
        <ListRow
          key={a.apartmentId}
          title={`شقة ${a.apartmentNumber} — الدور ${a.floorNumber}`}
          subtitle={`من ${formatDate(a.validFrom)}${a.validTo ? ` إلى ${formatDate(a.validTo)}` : ''}`}
          onPress={() => router.push({ pathname: '/apartments/[id]', params: { id: a.apartmentId } })}
        />
      ))}

      {canOperate && inSetup ? (
        <Card>
          <SectionTitle>مسح الشخص (وضع التجهيز)</SectionTitle>
          <Body muted>هيتمسح هو ومسؤولياته عن الشقق من غير أي أثر. الشقق نفسها هتفضل.</Body>
          {del.isError ? <Banner message={errorMessage(del.error)} /> : null}
          {confirmDelete ? (
            <>
              <Button title="تأكيد المسح" variant="danger" loading={del.isPending} onPress={() => del.mutate(id, { onSuccess: () => router.back() })} />
              <Button title="رجوع" variant="secondary" onPress={() => setConfirmDelete(false)} />
            </>
          ) : (
            <Button title="مسح" variant="danger" onPress={() => setConfirmDelete(true)} />
          )}
        </Card>
      ) : null}

      {canOperate ? (
        <Card>
          <SectionTitle>{nextStatus === 'INACTIVE' ? 'إيقاف الشخص' : 'إعادة تفعيل الشخص'}</SectionTitle>
          {status.isError ? <Banner message={errorMessage(status.error)} /> : null}
          <Field label="السبب *" value={statusReason} onChangeText={setStatusReason} />
          <Button
            title={nextStatus === 'INACTIVE' ? 'إيقاف' : 'تفعيل'}
            variant={nextStatus === 'INACTIVE' ? 'danger' : 'primary'}
            loading={status.isPending}
            disabled={statusReason.trim().length < 3}
            onPress={() =>
              status.mutate({ status: nextStatus, reason: statusReason.trim() }, { onSuccess: () => setStatusReason('') })
            }
          />
        </Card>
      ) : null}
    </Screen>
  );
}
