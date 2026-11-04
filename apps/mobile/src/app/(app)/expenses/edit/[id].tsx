import { router, useLocalSearchParams } from 'expo-router';
import type { ReallocationDto, UpdateExpenseRequest } from '@bfm/contracts';
import { useExpense, useUpdateExpense } from '@/features/expenses/api';
import { ExpenseEditor, fromExpense } from '@/features/expenses/ExpenseEditor';
import { GuardError, ReallocationReview, useReallocationGuard } from '@/features/payments/ReallocationReview';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { ErrorState, LoadingState, Screen } from '@/ui/components';

export default function EditExpenseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const expense = useExpense(id);
  const update = useUpdateExpense(id);
  const review = useReallocationGuard();

  if (expense.isLoading) return <LoadingState />;
  if (expense.isError || !expense.data) return <ErrorState message={errorMessage(expense.error)} />;
  const e = expense.data;

  if (review.pending) {
    return (
      <Screen>
        <ReallocationReview
          reallocations={review.pending.reallocations}
          loading={update.isPending}
          onConfirm={review.pending.run}
          onCancel={review.clear}
        />
      </Screen>
    );
  }

  return (
    <>
      <GuardError error={review.error} />
      <ExpenseEditor
        monthId={e.monthId}
        initial={fromExpense(e)}
        initialDate={e.expenseDate}
        requireReason={e.approvalStatus === 'APPROVED'}
        submitting={update.isPending || review.checking}
        error={update.error}
        onSubmit={(payload: UpdateExpenseRequest) => {
          const run = () => update.mutate(payload, { onSuccess: () => router.back() });
          if (e.approvalStatus !== 'APPROVED') return run();
          // An approved expense can lower residents' dues below what they paid → review first.
          void review.guard(() => api.request<{ reallocations: ReallocationDto[] }>('PUT', `/expenses/${id}?dryRun=1`, payload), run);
        }}
      />
    </>
  );
}
