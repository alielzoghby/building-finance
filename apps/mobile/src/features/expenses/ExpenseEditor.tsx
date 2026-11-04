import { isIsoDate } from '@bfm/domain';
import { useState } from 'react';
import type { ExpenseDto } from '@bfm/contracts';
import { errorMessage } from '@/lib/errors';
import { Banner, Button, Card, ErrorState, Field, LoadingState, Screen } from '@/ui/components';
import { useParticipantOptions } from './api';
import {
  definitionPayload,
  emptyDefinition,
  ExpenseDefinitionForm,
  validateDefinition,
  type DefinitionState,
} from './ExpenseDefinitionForm';
import { DateField } from '@/ui/DateField';

export function fromExpense(e: ExpenseDto): DefinitionState {
  return {
    name: e.name,
    description: e.description ?? '',
    supplierName: e.supplierName ?? '',
    allocationMethod: e.allocationMethod,
    amount: e.allocationMethod === 'EQUAL_PER_APARTMENT' ? e.totalAmount : '',
    uniformRate: e.uniformRate ?? '',
    participantPersonIds: e.participants.map((p) => p.personId),
    rates: Object.fromEntries(e.apartmentRates.map((r) => [r.apartmentId, r.rate])),
  };
}

/** Shared by "new expense" and "edit expense". Participant options = persons with apartments on day 1 of the month. */
export function ExpenseEditor({
  monthId,
  initial,
  initialDate,
  requireReason,
  submitting,
  error,
  onSubmit,
}: {
  monthId: string;
  initial?: DefinitionState;
  initialDate: string;
  requireReason: boolean;
  submitting: boolean;
  error: unknown;
  onSubmit: (payload: ReturnType<typeof definitionPayload> & { totalAmount: string | null; expenseDate: string; reason: string | null }) => void;
}) {
  const options = useParticipantOptions(monthId);
  const [state, setState] = useState<DefinitionState>(initial ?? emptyDefinition);
  const [expenseDate, setExpenseDate] = useState(initialDate);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);

  if (options.isLoading) return <LoadingState />;
  if (options.isError) return <ErrorState message={errorMessage(options.error)} onRetry={() => void options.refetch()} />;
  const opts = options.data ?? [];
  const errors = validateDefinition(state, opts);
  if (!isIsoDate(expenseDate)) errors.expenseDate = 'تاريخ غير صحيح';
  if (requireReason && reason.trim().length < 3) errors.reason = 'اكتب سبب التعديل';
  const shown = touched ? errors : {};

  function submit() {
    setTouched(true);
    if (Object.keys(errors).length) return;
    onSubmit({
      ...definitionPayload(state, opts),
      totalAmount: state.allocationMethod === 'EQUAL_PER_APARTMENT' ? state.amount : null,
      expenseDate,
      reason: requireReason ? reason.trim() : null,
    });
  }

  return (
    <Screen>
      {error ? <Banner message={errorMessage(error)} /> : null}
      <ExpenseDefinitionForm
        state={state}
        onChange={setState}
        options={opts}
        errors={shown}
        amountLabel="إجمالي المصروف *"
        optionsHint="الأشخاص المسؤولين عن شقق في أول يوم من الشهر. الشخص المشارك بيشارك بكل شققه."
      />
      <Card>
        <DateField label="تاريخ المصروف" value={expenseDate} onChange={setExpenseDate} error={shown.expenseDate} />
        {requireReason ? (
          <Field label="سبب تعديل مصروف معتمد *" value={reason} onChangeText={setReason} error={shown.reason} />
        ) : null}
      </Card>
      <Button title="حفظ" onPress={submit} loading={submitting} />
    </Screen>
  );
}
