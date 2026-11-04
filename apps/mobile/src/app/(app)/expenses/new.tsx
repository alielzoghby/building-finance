import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useCreateExpense, useMonth } from '@/features/expenses/api';
import { ExpenseEditor } from '@/features/expenses/ExpenseEditor';
import { newIdempotencyKey } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { ErrorState, LoadingState } from '@/ui/components';

export default function NewExpenseScreen() {
  const { monthId } = useLocalSearchParams<{ monthId: string }>();
  const month = useMonth(monthId);
  const create = useCreateExpense();
  const [idempotencyKey] = useState(newIdempotencyKey);

  if (month.isLoading) return <LoadingState />;
  if (month.isError || !month.data) return <ErrorState message={errorMessage(month.error)} />;
  const m = month.data;
  const firstDay = `${m.year}-${String(m.month).padStart(2, '0')}-01`;

  return (
    <ExpenseEditor
      monthId={monthId}
      initialDate={firstDay}
      requireReason={false}
      submitting={create.isPending}
      error={create.error}
      onSubmit={({ reason: _reason, ...payload }) =>
        create.mutate(
          { body: { monthId, ...payload }, idempotencyKey },
          { onSuccess: (e) => router.replace({ pathname: '/expenses/[id]', params: { id: e.id } }) },
        )
      }
    />
  );
}
