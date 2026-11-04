import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AdjustmentDto,
  CreateAdjustmentRequest,
  MonthDuesDto,
  OpeningBalancesDto,
  PersonStatementDto,
  SetOpeningBalanceRequest,
} from '@bfm/contracts';
import { api } from '@/lib/api';

export const useStatement = (personId: string) =>
  useQuery({
    queryKey: ['statement', personId],
    queryFn: () => api.request<PersonStatementDto>('GET', `/persons/${personId}/statement`),
  });

export const useMonthDues = (monthId: string) =>
  useQuery({ queryKey: ['dues', monthId], queryFn: () => api.request<MonthDuesDto>('GET', `/months/${monthId}/dues`) });

export const useOpeningBalances = () =>
  useQuery({ queryKey: ['opening-balances'], queryFn: () => api.request<OpeningBalancesDto>('GET', '/opening-balances') });

/** Anything that changes dues refreshes statements, month dues, months and opening balances. */
export function useInvalidateDues() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['statement', 'dues', 'months', 'month', 'opening-balances', 'setup', 'treasury', 'ledger', 'outstanding', 'payment', 'reports'].map((k) =>
        qc.invalidateQueries({ queryKey: [k] }),
      ),
    );
}

export function useCreateAdjustment() {
  const invalidate = useInvalidateDues();
  return useMutation({
    mutationFn: (v: { body: CreateAdjustmentRequest; idempotencyKey: string }) =>
      api.request<AdjustmentDto>('POST', '/adjustments', v.body, { idempotencyKey: v.idempotencyKey }),
    onSuccess: invalidate,
  });
}

export function useReverseAdjustment() {
  const invalidate = useInvalidateDues();
  return useMutation({
    mutationFn: (v: { id: string; reason: string }) => api.request<AdjustmentDto>('POST', `/adjustments/${v.id}/reverse`, { reason: v.reason }),
    onSuccess: invalidate,
  });
}

export function useSetOpeningBalance() {
  const invalidate = useInvalidateDues();
  return useMutation({
    mutationFn: (v: { personId: string; body: SetOpeningBalanceRequest }) =>
      api.request<OpeningBalancesDto>('PUT', `/opening-balances/${v.personId}`, v.body),
    onSuccess: invalidate,
  });
}
