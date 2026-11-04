import { router, useLocalSearchParams } from 'expo-router';
import { useTemplate, useUpdateTemplate } from '@/features/expenses/api';
import { TemplateEditor } from '@/features/expenses/TemplateEditor';
import { errorMessage } from '@/lib/errors';
import { ErrorState, LoadingState } from '@/ui/components';

export default function EditTemplateScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useTemplate(id);
  const update = useUpdateTemplate(id);
  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  return (
    <TemplateEditor
      template={q.data}
      submitting={update.isPending}
      error={update.error}
      onSubmit={(body) => update.mutate(body, { onSuccess: () => router.back() })}
    />
  );
}
