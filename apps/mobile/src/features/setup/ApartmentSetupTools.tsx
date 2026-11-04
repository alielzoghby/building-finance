import { isIsoDate } from '@bfm/domain';
import { router } from 'expo-router';
import { useState } from 'react';
import type { ApartmentDetailsDto, AssignmentDto } from '@bfm/contracts';
import { PersonPicker } from '@/features/people/PersonPicker';
import { errorMessage } from '@/lib/errors';
import { formatDate } from '@/lib/format';
import { Banner, Body, Button, Card, Field, SectionTitle } from '@/ui/components';
import { useAssignmentSetupAction, useDeleteApartment } from './api';
import { DateField } from '@/ui/DateField';

function AssignmentEditor({ apartmentId, assignment, onDone }: { apartmentId: string; assignment: AssignmentDto; onDone: () => void }) {
  const action = useAssignmentSetupAction(apartmentId);
  const [personId, setPersonId] = useState<string | null>(assignment.personId);
  const [validFrom, setValidFrom] = useState(assignment.validFrom);
  const [validTo, setValidTo] = useState(assignment.validTo ?? '');
  const fromOk = isIsoDate(validFrom);
  const toOk = validTo === '' || (isIsoDate(validTo) && validTo >= validFrom);

  return (
    <>
      {action.isError ? <Banner message={errorMessage(action.error)} /> : null}
      <PersonPicker value={personId} onChange={setPersonId} />
      <DateField label="من" value={validFrom} onChange={setValidFrom} error={fromOk ? null : 'تاريخ غير صحيح'} />
      <Field label="إلى (فاضي = حالي)" value={validTo} onChangeText={setValidTo} error={toOk ? null : 'تاريخ غير صحيح'} />
      <Button
        title="حفظ"
        loading={action.isPending}
        disabled={!personId || !fromOk || !toOk}
        onPress={() =>
          action.mutate(
            { kind: 'update', assignmentId: assignment.id, body: { personId: personId!, validFrom, validTo: validTo || null } },
            { onSuccess: onDone },
          )
        }
      />
      <Button
        title="مسح المسؤولية دي"
        variant="danger"
        loading={action.isPending}
        onPress={() => action.mutate({ kind: 'delete', assignmentId: assignment.id }, { onSuccess: onDone })}
      />
      <Button title="رجوع" variant="secondary" onPress={onDone} />
    </>
  );
}

/** Setup mode tools on the apartment screen: rewrite/delete any assignment, delete the apartment. */
export function ApartmentSetupTools({ apartment }: { apartment: ApartmentDetailsDto }) {
  const del = useDeleteApartment();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const target = apartment.assignments.find((x) => x.id === editing);

  return (
    <Card>
      <SectionTitle>أدوات التجهيز</SectionTitle>
      <Body muted>متاحة بس في وضع التجهيز. أي تعديل أو مسح هنا مش بيسيب أثر في السجل.</Body>

      {target ? (
        <AssignmentEditor apartmentId={apartment.id} assignment={target} onDone={() => setEditing(null)} />
      ) : (
        apartment.assignments.map((x) => (
          <Button
            key={x.id}
            variant="secondary"
            title={`تعديل: ${x.personName} (${formatDate(x.validFrom)} ← ${x.validTo ? formatDate(x.validTo) : 'حالي'})`}
            onPress={() => setEditing(x.id)}
          />
        ))
      )}

      {!target ? (
        <>
          {del.isError ? <Banner message={errorMessage(del.error)} /> : null}
          {confirmDelete ? (
            <>
              <Banner message="الشقة ومسؤولياتها هيتمسحوا خالص." />
              <Button title="تأكيد مسح الشقة" variant="danger" loading={del.isPending} onPress={() => del.mutate(apartment.id, { onSuccess: () => router.back() })} />
              <Button title="رجوع" variant="secondary" onPress={() => setConfirmDelete(false)} />
            </>
          ) : (
            <Button title="مسح الشقة" variant="danger" onPress={() => setConfirmDelete(true)} />
          )}
        </>
      ) : null}
    </Card>
  );
}
