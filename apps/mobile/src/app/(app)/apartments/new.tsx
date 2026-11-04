import { isIsoDate } from '@bfm/domain';
import { router } from 'expo-router';
import { useState } from 'react';
import { useCreateApartment } from '@/features/people/api';
import { PersonPicker } from '@/features/people/PersonPicker';
import { newIdempotencyKey } from '@/lib/api';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { today } from '@/lib/format';
import { Banner, Body, Button, Card, Field, Screen, SectionTitle } from '@/ui/components';
import { DateField } from '@/ui/DateField';

export default function NewApartmentScreen() {
  const [apartmentNumber, setApartmentNumber] = useState('');
  const [floor, setFloor] = useState('');
  const [personId, setPersonId] = useState<string | null>(null);
  const [validFrom, setValidFrom] = useState(today());
  const [idempotencyKey] = useState(newIdempotencyKey);
  const create = useCreateApartment();
  const errors = fieldErrors(create.error);

  const floorNumber = Number(floor);
  const floorValid = floor.trim() !== '' && Number.isInteger(floorNumber);
  const dateValid = !personId || isIsoDate(validFrom);

  function submit() {
    create.mutate(
      {
        body: {
          apartmentNumber: apartmentNumber.trim(),
          floorNumber,
          ...(personId ? { initialAssignment: { personId, validFrom } } : {}),
        },
        idempotencyKey,
      },
      { onSuccess: (a) => router.replace({ pathname: '/apartments/[id]', params: { id: a.id } }) },
    );
  }

  return (
    <Screen>
      <Card>
        {create.isError ? <Banner message={errorMessage(create.error)} /> : null}
        <Field label="رقم الشقة *" value={apartmentNumber} onChangeText={setApartmentNumber} error={errors.apartmentNumber} />
        <Field label="الدور *" value={floor} onChangeText={setFloor} keyboardType="number-pad" error={floor && !floorValid ? 'رقم غير صحيح' : errors.floorNumber} />
      </Card>
      <Card>
        <SectionTitle>المسؤول عن الشقة (اختياري)</SectionTitle>
        <PersonPicker value={personId} onChange={setPersonId} />
        {personId ? (
          <DateField
            label="بداية المسؤولية"
            value={validFrom}
            onChange={setValidFrom}
            error={dateValid ? errors['initialAssignment.validFrom'] : 'تاريخ غير صحيح'}
          />
        ) : (
          <Body muted>ممكن تحدد المسؤول بعدين من شاشة الشقة.</Body>
        )}
      </Card>
      <Button
        title="حفظ"
        onPress={submit}
        loading={create.isPending}
        disabled={!apartmentNumber.trim() || !floorValid || !dateValid}
      />
    </Screen>
  );
}
