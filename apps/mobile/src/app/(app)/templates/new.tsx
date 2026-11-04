import { router } from 'expo-router';
import { useState } from 'react';
import { useCreateTemplate } from '@/features/expenses/api';
import { TemplateEditor } from '@/features/expenses/TemplateEditor';
import { newIdempotencyKey } from '@/lib/api';

export default function NewTemplateScreen() {
  const create = useCreateTemplate();
  const [idempotencyKey] = useState(newIdempotencyKey);
  return (
    <TemplateEditor
      submitting={create.isPending}
      error={create.error}
      onSubmit={(body) => create.mutate({ body, idempotencyKey }, { onSuccess: () => router.back() })}
    />
  );
}
