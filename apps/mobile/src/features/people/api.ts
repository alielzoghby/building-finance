import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ApartmentDetailsDto,
  ApartmentDto,
  AssignApartmentRequest,
  ChangeResponsibleRequest,
  ChangeStatusRequest,
  CreateApartmentRequest,
  CreatePersonRequest,
  EndAssignmentRequest,
  PersonDto,
  UpdateApartmentRequest,
  UpdatePersonRequest,
} from '@bfm/contracts';
import { api } from '@/lib/api';

export const keys = {
  persons: (search?: string) => ['persons', search ?? ''] as const,
  person: (id: string) => ['person', id] as const,
  apartments: (search?: string) => ['apartments', search ?? ''] as const,
  apartment: (id: string) => ['apartment', id] as const,
};

function qs(search?: string) {
  return search ? `?search=${encodeURIComponent(search)}` : '';
}

export const usePersons = (search?: string) =>
  useQuery({ queryKey: keys.persons(search), queryFn: () => api.request<PersonDto[]>('GET', `/persons${qs(search)}`) });

export const usePerson = (id: string) =>
  useQuery({ queryKey: keys.person(id), queryFn: () => api.request<PersonDto>('GET', `/persons/${id}`) });

export const useApartments = (search?: string) =>
  useQuery({
    queryKey: keys.apartments(search),
    queryFn: () => api.request<ApartmentDto[]>('GET', `/apartments${qs(search)}`),
  });

export const useApartment = (id: string) =>
  useQuery({ queryKey: keys.apartment(id), queryFn: () => api.request<ApartmentDetailsDto>('GET', `/apartments/${id}`) });

/** People and apartments reference each other, so any change refreshes both. */
function useInvalidateAll() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['persons', 'person', 'apartments', 'apartment', 'setup', 'reports', 'months', 'month'].map((k) => qc.invalidateQueries({ queryKey: [k] })),
    );
}

export function useCreatePerson() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (v: { body: CreatePersonRequest; idempotencyKey: string }) =>
      api.request<PersonDto>('POST', '/persons', v.body, { idempotencyKey: v.idempotencyKey }),
    onSuccess: invalidate,
  });
}

export function useUpdatePerson(id: string) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (body: UpdatePersonRequest) => api.request<PersonDto>('PATCH', `/persons/${id}`, body),
    onSuccess: invalidate,
  });
}

export function useChangePersonStatus(id: string) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (body: ChangeStatusRequest) => api.request<PersonDto>('POST', `/persons/${id}/status`, body),
    onSuccess: invalidate,
  });
}

export function useCreateApartment() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (v: { body: CreateApartmentRequest; idempotencyKey: string }) =>
      api.request<ApartmentDetailsDto>('POST', '/apartments', v.body, { idempotencyKey: v.idempotencyKey }),
    onSuccess: invalidate,
  });
}

export function useUpdateApartment(id: string) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (body: UpdateApartmentRequest) => api.request<ApartmentDetailsDto>('PATCH', `/apartments/${id}`, body),
    onSuccess: invalidate,
  });
}

export function useApartmentAction(id: string) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (
      action:
        | { kind: 'assign'; body: AssignApartmentRequest }
        | { kind: 'change'; body: ChangeResponsibleRequest }
        | { kind: 'end'; body: EndAssignmentRequest }
        | { kind: 'status'; body: ChangeStatusRequest },
    ) => {
      const path = {
        assign: `/apartments/${id}/assignments`,
        change: `/apartments/${id}/assignments/change`,
        end: `/apartments/${id}/assignments/end`,
        status: `/apartments/${id}/status`,
      }[action.kind];
      return api.request<ApartmentDetailsDto>('POST', path, action.body);
    },
    onSuccess: invalidate,
  });
}
