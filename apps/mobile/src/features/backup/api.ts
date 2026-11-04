import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BackupStatusDto } from '@bfm/contracts';
import { api } from '@/lib/api';

export const useBackupStatus = () => useQuery({ queryKey: ['backup'], queryFn: () => api.request<BackupStatusDto>('GET', '/backup') });

export function useRefreshBackup() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['backup'] }), qc.invalidateQueries({ queryKey: ['reports'] })]);
}
