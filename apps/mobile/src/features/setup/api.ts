import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApartmentDetailsDto, SetupStateDto, UpdateAssignmentRequest } from '@bfm/contracts';
import { api } from '@/lib/api';

export const useSetup = () =>
  useQuery({ queryKey: ['setup'], queryFn: () => api.request<SetupStateDto>('GET', '/setup') });

/** True while the building is in setup mode (free edit/delete). */
export function useInSetup(): boolean {
  return useSetup().data?.status === 'IN_SETUP';
}

function useInvalidateAll() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['setup', 'persons', 'person', 'apartments', 'apartment', 'templates', 'template', 'months'].map((k) =>
        qc.invalidateQueries({ queryKey: [k] }),
      ),
    );
}

export function useSetupAction() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (kind: 'complete' | 'reopen') => api.request<SetupStateDto>('POST', `/setup/${kind}`, {}),
    onSuccess: invalidate,
  });
}

export function useDeletePerson() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (id: string) => api.request<null>('DELETE', `/persons/${id}`),
    onSuccess: invalidate,
  });
}

export function useDeleteApartment() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (id: string) => api.request<null>('DELETE', `/apartments/${id}`),
    onSuccess: invalidate,
  });
}

export function useAssignmentSetupAction(apartmentId: string) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (a: { kind: 'update'; assignmentId: string; body: UpdateAssignmentRequest } | { kind: 'delete'; assignmentId: string }) =>
      a.kind === 'update'
        ? api.request<ApartmentDetailsDto>('PUT', `/apartments/${apartmentId}/assignments/${a.assignmentId}`, a.body)
        : api.request<ApartmentDetailsDto>('DELETE', `/apartments/${apartmentId}/assignments/${a.assignmentId}`),
    onSuccess: invalidate,
  });
}
