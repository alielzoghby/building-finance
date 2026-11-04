import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BulkApproveResultDto,
  CloseMonthRequest,
  ClosingPreviewDto,
  ClosureDto,
  ChangeMonthStatusRequest,
  CreateExpenseRequest,
  CreateMonthRequest,
  ExpenseDto,
  ExpensePreviewDto,
  ExpenseSummaryDto,
  ExpenseTemplateDto,
  ExpenseTemplateRequest,
  GenerateRecurringResultDto,
  MonthDto,
  MonthParticipantOptionDto,
  NextMonthDto,
  UpdateExpenseRequest,
} from '@bfm/contracts';
import { api } from '@/lib/api';

export const expenseKeys = {
  months: ['months'] as const,
  nextMonth: ['months', 'next'] as const,
  month: (id: string) => ['month', id] as const,
  monthExpenses: (id: string) => ['month', id, 'expenses'] as const,
  participantOptions: (id: string) => ['month', id, 'participants'] as const,
  expense: (id: string) => ['expense', id] as const,
  preview: (id: string) => ['expense', id, 'preview'] as const,
  templates: ['templates'] as const,
  template: (id: string) => ['template', id] as const,
};

export const useMonths = () =>
  useQuery({ queryKey: expenseKeys.months, queryFn: () => api.request<MonthDto[]>('GET', '/months') });
export const useNextMonth = () =>
  useQuery({ queryKey: expenseKeys.nextMonth, queryFn: () => api.request<NextMonthDto>('GET', '/months/next') });
export const useMonth = (id: string) =>
  useQuery({ queryKey: expenseKeys.month(id), queryFn: () => api.request<MonthDto>('GET', `/months/${id}`) });
export const useMonthExpenses = (id: string) =>
  useQuery({
    queryKey: expenseKeys.monthExpenses(id),
    queryFn: () => api.request<ExpenseSummaryDto[]>('GET', `/months/${id}/expenses`),
  });
export const useParticipantOptions = (monthId: string | undefined) =>
  useQuery({
    queryKey: expenseKeys.participantOptions(monthId ?? ''),
    queryFn: () => api.request<MonthParticipantOptionDto[]>('GET', `/months/${monthId}/participant-options`),
    enabled: !!monthId,
  });
export const useExpense = (id: string) =>
  useQuery({ queryKey: expenseKeys.expense(id), queryFn: () => api.request<ExpenseDto>('GET', `/expenses/${id}`) });
export const useExpensePreview = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: expenseKeys.preview(id),
    queryFn: () => api.request<ExpensePreviewDto>('GET', `/expenses/${id}/preview`),
    enabled,
  });
export const useTemplates = () =>
  useQuery({ queryKey: expenseKeys.templates, queryFn: () => api.request<ExpenseTemplateDto[]>('GET', '/expense-templates') });
export const useTemplate = (id: string) =>
  useQuery({ queryKey: expenseKeys.template(id), queryFn: () => api.request<ExpenseTemplateDto>('GET', `/expense-templates/${id}`) });

/** Expense changes affect months, expenses and templates; refresh them all. */
function useInvalidate() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['months', 'month', 'expense', 'templates', 'template', 'dues', 'statement', 'treasury', 'ledger', 'expense-payments', 'outstanding', 'payment', 'reports'].map(
        (k) => qc.invalidateQueries({ queryKey: [k] }),
      ),
    );
}

function useAction<TVars, TResult>(fn: (v: TVars) => Promise<TResult>) {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: fn, onSuccess: invalidate });
}

export const useCreateMonth = () =>
  useAction((v: { body: CreateMonthRequest; idempotencyKey: string }) =>
    api.request<MonthDto>('POST', '/months', v.body, { idempotencyKey: v.idempotencyKey }),
  );
export const useChangeMonthStatus = (id: string) =>
  useAction((body: ChangeMonthStatusRequest) => api.request<MonthDto>('POST', `/months/${id}/status`, body));
export const useClosingPreview = (id: string) =>
  useQuery({ queryKey: ['month', id, 'closing'], queryFn: () => api.request<ClosingPreviewDto>('GET', `/months/${id}/closing-preview`) });
export const useClosure = (id: string, enabled = true) =>
  useQuery({ queryKey: ['month', id, 'closure'], queryFn: () => api.request<ClosureDto>('GET', `/months/${id}/closure`), enabled });
export const useCloseMonth = (id: string) =>
  useAction((v: { body: CloseMonthRequest; idempotencyKey: string }) =>
    api.request<ClosureDto>('POST', `/months/${id}/close`, v.body, { idempotencyKey: v.idempotencyKey }),
  );
export const useDeleteMonth = (id: string) => useAction(() => api.request<null>('DELETE', `/months/${id}`));
export const useGenerateRecurring = (id: string) =>
  useAction(() => api.request<GenerateRecurringResultDto>('POST', `/months/${id}/generate-recurring`, {}));
export const useApproveDrafts = (id: string) =>
  useAction(() => api.request<BulkApproveResultDto>('POST', `/months/${id}/approve-drafts`, {}));

export const useCreateExpense = () =>
  useAction((v: { body: CreateExpenseRequest; idempotencyKey: string }) =>
    api.request<ExpenseDto>('POST', '/expenses', v.body, { idempotencyKey: v.idempotencyKey }),
  );
export const useUpdateExpense = (id: string) =>
  useAction((body: UpdateExpenseRequest) => api.request<ExpenseDto>('PUT', `/expenses/${id}`, body));
export const useExpenseAction = (id: string) =>
  useAction((a: { kind: 'approve' } | { kind: 'cancel' | 'reverse'; reason: string } | { kind: 'apply-to-template' }) =>
    api.request<unknown>('POST', `/expenses/${id}/${a.kind}`, 'reason' in a ? { reason: a.reason } : {}),
  );

export const useCreateTemplate = () =>
  useAction((v: { body: ExpenseTemplateRequest; idempotencyKey: string }) =>
    api.request<ExpenseTemplateDto>('POST', '/expense-templates', v.body, { idempotencyKey: v.idempotencyKey }),
  );
export const useUpdateTemplate = (id: string) =>
  useAction((body: ExpenseTemplateRequest) => api.request<ExpenseTemplateDto>('PUT', `/expense-templates/${id}`, body));
