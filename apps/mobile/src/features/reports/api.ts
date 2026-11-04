import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AnnualReportDto, ArrearsReportDto, DashboardDto, MessageSettings, MonthlyMessageDto, TreasuryReportDto } from '@bfm/contracts';
import { api } from '@/lib/api';

export const useDashboard = () =>
  useQuery({ queryKey: ['reports', 'dashboard'], queryFn: () => api.request<DashboardDto>('GET', '/reports/dashboard') });

export const useArrears = () =>
  useQuery({ queryKey: ['reports', 'arrears'], queryFn: () => api.request<ArrearsReportDto>('GET', '/reports/arrears') });

export const useAnnual = (year: number) =>
  useQuery({ queryKey: ['reports', 'annual', year], queryFn: () => api.request<AnnualReportDto>('GET', `/reports/annual?year=${year}`) });

export const useTreasuryReport = (from: string, to: string) =>
  useQuery({
    queryKey: ['reports', 'treasury', from, to],
    queryFn: () => api.request<TreasuryReportDto>('GET', `/reports/treasury?from=${from}&to=${to}`),
    enabled: from <= to,
  });

export const useMonthlyMessage = (duesMonthId: string | undefined, spendMonthId: string | undefined) =>
  useQuery({
    queryKey: ['reports', 'message', duesMonthId, spendMonthId],
    queryFn: () =>
      api.request<MonthlyMessageDto>('GET', `/reports/monthly-message?duesMonthId=${duesMonthId}${spendMonthId ? `&spendMonthId=${spendMonthId}` : ''}`),
    enabled: !!duesMonthId,
  });

export interface MessageSettingsResponse {
  settings: MessageSettings;
  templates: { templateId: string; name: string }[];
}

export const useMessageSettings = () =>
  useQuery({ queryKey: ['reports', 'message-settings'], queryFn: () => api.request<MessageSettingsResponse>('GET', '/reports/message-settings') });

export function useSaveMessageSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: MessageSettings) => api.request<{ settings: MessageSettings }>('PUT', '/reports/message-settings', body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reports'] }),
  });
}
