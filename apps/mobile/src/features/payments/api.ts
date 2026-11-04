import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreatePaymentRequest,
  ExpensePaymentRequest,
  ExpensePaymentsDto,
  LedgerEntryDto,
  ManualOperationRequest,
  OnBehalfPaymentRequest,
  OnBehalfResultDto,
  RefundCreditRequest,
  ResidentCreditDto,
  OutstandingMonthDto,
  PaymentDto,
  PaymentPreviewDto,
  PaymentPreviewRequest,
  ReverseWithOverdraftRequest,
  SetAccountOpeningRequest,
  TransferRequest,
  TreasuryDto,
} from '@bfm/contracts';
import { api } from '@/lib/api';

/** Every money movement can change dues, statements, months, balances and the ledger. */
export function useInvalidateMoney() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['statement', 'dues', 'months', 'month', 'outstanding', 'payment', 'treasury', 'ledger', 'expense', 'expense-payments', 'opening-balances', 'credit', 'reports'].map(
        (k) => qc.invalidateQueries({ queryKey: [k] }),
      ),
    );
}

// ---------- Collections ----------

export const useOutstanding = (personId: string) =>
  useQuery({
    queryKey: ['outstanding', personId],
    queryFn: () => api.request<OutstandingMonthDto[]>('GET', `/payments/outstanding/${personId}`),
  });

export const usePreviewPayment = () =>
  useMutation({ mutationFn: (body: PaymentPreviewRequest) => api.request<PaymentPreviewDto>('POST', '/payments/preview', body) });

export function useCreatePayment() {
  const invalidate = useInvalidateMoney();
  return useMutation({
    mutationFn: (v: { body: CreatePaymentRequest; idempotencyKey: string }) =>
      api.request<PaymentDto>('POST', '/payments', v.body, { idempotencyKey: v.idempotencyKey }),
    onSuccess: invalidate,
  });
}

export const usePayment = (id: string) =>
  useQuery({ queryKey: ['payment', id], queryFn: () => api.request<PaymentDto>('GET', `/payments/${id}`) });

export function useReversePayment(id: string) {
  const invalidate = useInvalidateMoney();
  return useMutation({
    mutationFn: (body: ReverseWithOverdraftRequest) => api.request<PaymentDto>('POST', `/payments/${id}/reverse`, body),
    onSuccess: invalidate,
  });
}

// ---------- Treasury ----------

export const useTreasury = () => useQuery({ queryKey: ['treasury'], queryFn: () => api.request<TreasuryDto>('GET', '/treasury') });

export const useLedger = (account?: 'OPERATING' | 'RESERVE') =>
  useQuery({
    queryKey: ['ledger', account ?? 'ALL'],
    queryFn: () => api.request<LedgerEntryDto[]>('GET', `/treasury/ledger${account ? `?account=${account}` : ''}`),
  });

export function useTreasuryAction() {
  const invalidate = useInvalidateMoney();
  return useMutation({
    mutationFn: (
      a:
        | { kind: 'operation'; body: ManualOperationRequest; idempotencyKey: string }
        | { kind: 'transfer'; body: TransferRequest; idempotencyKey: string }
        | { kind: 'opening'; account: 'OPERATING' | 'RESERVE'; body: SetAccountOpeningRequest },
    ) =>
      a.kind === 'opening'
        ? api.request<TreasuryDto>('PUT', `/treasury/opening/${a.account}`, a.body)
        : api.request<TreasuryDto>('POST', a.kind === 'operation' ? '/treasury/operations' : '/treasury/transfers', a.body, {
            idempotencyKey: a.idempotencyKey,
          }),
    onSuccess: invalidate,
  });
}

// ---------- Supplier payments ----------

export const useExpensePayments = (expenseId: string, enabled = true) =>
  useQuery({
    queryKey: ['expense-payments', expenseId],
    queryFn: () => api.request<ExpensePaymentsDto>('GET', `/expenses/${expenseId}/payments`),
    enabled,
  });

export function usePayExpense(expenseId: string) {
  const invalidate = useInvalidateMoney();
  return useMutation({
    mutationFn: (v: { body: ExpensePaymentRequest; idempotencyKey: string }) =>
      api.request<ExpensePaymentsDto>('POST', `/expenses/${expenseId}/payments`, v.body, { idempotencyKey: v.idempotencyKey }),
    onSuccess: invalidate,
  });
}

/** A resident paid the expense out of pocket. */
export function useOnBehalf(expenseId: string) {
  const invalidate = useInvalidateMoney();
  return useMutation({
    mutationFn: (v: { body: OnBehalfPaymentRequest; idempotencyKey: string }) =>
      api.request<OnBehalfResultDto>('POST', `/expenses/${expenseId}/on-behalf`, v.body, { idempotencyKey: v.idempotencyKey }),
    onSuccess: invalidate,
  });
}

export const previewOnBehalf = (expenseId: string, body: OnBehalfPaymentRequest) =>
  api.request<OnBehalfResultDto>('POST', `/expenses/${expenseId}/on-behalf?dryRun=1`, body);

// ---------- Resident credit ----------

export const useResidentCredit = (personId: string) =>
  useQuery({ queryKey: ['credit', personId], queryFn: () => api.request<ResidentCreditDto>('GET', `/persons/${personId}/credit`) });

export function useCreditAction(personId: string) {
  const invalidate = useInvalidateMoney();
  return useMutation({
    mutationFn: (a: { kind: 'apply'; idempotencyKey: string } | { kind: 'refund'; body: RefundCreditRequest; idempotencyKey: string }) =>
      api.request<ResidentCreditDto>('POST', `/persons/${personId}/credit/${a.kind}`, a.kind === 'apply' ? {} : a.body, {
        idempotencyKey: a.idempotencyKey,
      }),
    onSuccess: invalidate,
  });
}

export function useReverseExpensePayment() {
  const invalidate = useInvalidateMoney();
  return useMutation({
    mutationFn: (v: { id: string; body: ReverseWithOverdraftRequest }) => api.request<null>('POST', `/expense-payments/${v.id}/reverse`, v.body),
    onSuccess: invalidate,
  });
}
