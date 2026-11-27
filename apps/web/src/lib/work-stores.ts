import { useQuery } from '@tanstack/react-query';
import type { WorkStoreDto } from '@mengine/contracts';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from './api';

export function useWorkStores() {
  const { profile } = useAuth();
  return useQuery({
    queryKey: ['work-stores', profile?.companyId, profile?.memberId, profile?.workContext],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<WorkStoreDto[]>('/api/v1/auth/work-context/stores')).data,
  });
}
