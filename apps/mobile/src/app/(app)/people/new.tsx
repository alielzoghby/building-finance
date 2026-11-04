import { router } from 'expo-router';
import { useState } from 'react';
import { useCreatePerson } from '@/features/people/api';
import { newIdempotencyKey } from '@/lib/api';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { Banner, Button, Card, Field, Screen } from '@/ui/components';

export default function NewPersonScreen() {
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  // One key per form: retries and double taps don't create duplicates.
  const [idempotencyKey] = useState(newIdempotencyKey);
  const create = useCreatePerson();
  const errors = fieldErrors(create.error);

  function submit() {
    create.mutate(
      { body: { fullName, phone: phone.trim() || null, notes: notes.trim() || null }, idempotencyKey },
      { onSuccess: (p) => router.replace({ pathname: '/people/[id]', params: { id: p.id } }) },
    );
  }

  return (
    <Screen>
      <Card>
        {create.isError ? <Banner message={errorMessage(create.error)} /> : null}
        <Field label="الاسم *" value={fullName} onChangeText={setFullName} error={errors.fullName} />
        <Field label="رقم التليفون" value={phone} onChangeText={setPhone} keyboardType="phone-pad" error={errors.phone} />
        <Field label="ملاحظات" value={notes} onChangeText={setNotes} multiline error={errors.notes} />
        <Button title="حفظ" onPress={submit} loading={create.isPending} disabled={!fullName.trim()} />
      </Card>
    </Screen>
  );
}
