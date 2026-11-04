import { isIsoDate } from '@bfm/domain';
import { useState } from 'react';
import { Switch, Text, View } from 'react-native';
import type { ExpenseTemplateDto, ExpenseTemplateRequest } from '@bfm/contracts';
import { usePersons } from '@/features/people/api';
import { errorMessage } from '@/lib/errors';
import { today } from '@/lib/format';
import { Banner, Button, Card, ErrorState, Field, LoadingState, Screen } from '@/ui/components';
import { colors, START } from '@/ui/theme';
import {
  definitionPayload,
  emptyDefinition,
  ExpenseDefinitionForm,
  validateDefinition,
  type DefinitionState,
  type ParticipantOption,
} from './ExpenseDefinitionForm';
import { DateField } from '@/ui/DateField';

export function fromTemplate(t: ExpenseTemplateDto): DefinitionState {
  return {
    name: t.name,
    description: t.description ?? '',
    supplierName: t.supplierName ?? '',
    allocationMethod: t.allocationMethod,
    amount: t.defaultAmount ?? '',
    uniformRate: t.uniformRate ?? '',
    participantPersonIds: t.participants.map((p) => p.personId),
    rates: Object.fromEntries(t.apartmentRates.map((r) => [r.apartmentId, r.rate])),
  };
}

export function TemplateEditor({
  template,
  submitting,
  error,
  onSubmit,
}: {
  template?: ExpenseTemplateDto;
  submitting: boolean;
  error: unknown;
  onSubmit: (body: ExpenseTemplateRequest) => void;
}) {
  // Templates use today's responsible persons; each month recomputes apartments on its day 1.
  const persons = usePersons();
  const [state, setState] = useState<DefinitionState>(template ? fromTemplate(template) : emptyDefinition);
  const [validFrom, setValidFrom] = useState(template?.validFrom ?? `${today().slice(0, 8)}01`);
  const [validTo, setValidTo] = useState(template?.validTo ?? '');
  const [isActive, setIsActive] = useState(template?.isActive ?? true);
  const [touched, setTouched] = useState(false);

  if (persons.isLoading) return <LoadingState />;
  if (persons.isError) return <ErrorState message={errorMessage(persons.error)} onRetry={() => void persons.refetch()} />;
  const options: ParticipantOption[] = (persons.data ?? [])
    .filter((p) => p.status === 'ACTIVE' && p.currentApartments.length > 0)
    .map((p) => ({
      personId: p.id,
      personName: p.fullName,
      apartments: p.currentApartments.map((a) => ({ apartmentId: a.apartmentId, apartmentNumber: a.apartmentNumber })),
    }));

  const errors = validateDefinition(state, options);
  if (!isIsoDate(validFrom)) errors.validFrom = 'تاريخ غير صحيح';
  if (validTo && (!isIsoDate(validTo) || validTo < validFrom)) errors.validTo = 'تاريخ غير صحيح';
  const shown = touched ? errors : {};

  function submit() {
    setTouched(true);
    if (Object.keys(errors).length) return;
    onSubmit({
      ...definitionPayload(state, options),
      defaultAmount: state.allocationMethod === 'EQUAL_PER_APARTMENT' ? state.amount : null,
      validFrom,
      validTo: validTo || null,
      isActive,
    });
  }

  return (
    <Screen>
      {error ? <Banner message={errorMessage(error)} /> : null}
      <ExpenseDefinitionForm
        state={state}
        onChange={setState}
        options={options}
        errors={shown}
        amountLabel="المبلغ الشهري *"
        optionsHint="بيتنسخ للشهر الجديد كمسودة. عدد الشقق بيتحسب من المسؤولين في أول يوم من كل شهر. تعديل المصروف المتكرر مش بيغيّر الشهور اللي فاتت."
      />
      <Card>
        <DateField label="يبدأ من" value={validFrom} onChange={setValidFrom} error={shown.validFrom} />
        <Field label="ينتهي في (اختياري)" value={validTo} onChangeText={setValidTo} error={shown.validTo} />
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ color: colors.text, textAlign: START }}>نشط (بيتولد كل شهر)</Text>
          <Switch value={isActive} onValueChange={setIsActive} />
        </View>
      </Card>
      <Button title="حفظ" onPress={submit} loading={submitting} />
    </Screen>
  );
}
