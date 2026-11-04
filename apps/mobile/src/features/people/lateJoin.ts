import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BuildingDto, LateJoinApplyRequest, LateJoinDto, LateJoinResultDto } from '@bfm/contracts';
import { api } from '@/lib/api';

export const useLateJoin = (apartmentId: string) =>
  useQuery({ queryKey: ['apartment', apartmentId, 'late-join'], queryFn: () => api.request<LateJoinDto>('GET', `/apartments/${apartmentId}/late-join`) });

export const previewLateJoin = (apartmentId: string, body: LateJoinApplyRequest) =>
  api.request<LateJoinResultDto>('POST', `/apartments/${apartmentId}/late-join?dryRun=1`, body);

export function useApplyLateJoin(apartmentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LateJoinApplyRequest) => api.request<LateJoinResultDto>('POST', `/apartments/${apartmentId}/late-join`, body),
    // Dues, months, statements, templates and reports all change.
    onSuccess: () => qc.invalidateQueries(),
  });
}

export const useBuilding = () => useQuery({ queryKey: ['building'], queryFn: () => api.request<BuildingDto>('GET', '/building') });

export function useSetLateJoinCutoff() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (lateJoinCutoffDay: number) => api.request<BuildingDto>('PATCH', '/building', { lateJoinCutoffDay }),
    onSuccess: () => qc.invalidateQueries(),
  });
}
