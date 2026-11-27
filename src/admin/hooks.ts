import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';

export function useAdmin<T>(path: string, params?: Record<string, string | number | undefined | null>, options?: { refetchInterval?: number; enabled?: boolean }) {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') clean[k] = String(v);
  }
  const qs = new URLSearchParams(clean).toString();
  const url = `${path}${qs ? '?' + qs : ''}`;
  return useQuery<T>({
    queryKey: ['admin', path, qs],
    queryFn: () => api<T>(url),
    refetchInterval: options?.refetchInterval,
    enabled: options?.enabled !== false,
    retry: 1,
  });
}

export function useAdminMutation<TInput, TResult>() {
  const queryClient = useQueryClient();
  return useMutation<TResult, Error, { path: string; method?: 'POST' | 'PUT' | 'DELETE'; body?: unknown }>({
    mutationFn: async ({ path, method = 'POST', body }) => api<TResult>(path, { method, body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin'] }),
  });
}

export const ROLE_LABELS: Record<string, string> = {
  super_admin: 'Super Admin',
  admin: 'Admin',
  support_agent: 'الدعم الفني',
  finance_manager: 'المالية',
  technical_operator: 'التقنية',
};

export const ROLE_TONES: Record<string, 'violet' | 'emerald' | 'teal' | 'amber' | 'sky'> = {
  super_admin: 'violet',
  admin: 'emerald',
  support_agent: 'teal',
  finance_manager: 'amber',
  technical_operator: 'sky',
};

/* سياق موظف الإدارة — مشترك بين كل صفحات اللوحة */
import { createContext, useContext } from 'react';
export const AdminStaffContext = createContext<{ staff: { id: string; full_name: string; email: string; role: string; mfa_enabled: boolean; last_login_at: string | null } | null }>({ staff: null });
export const useAdminStaff = () => useContext(AdminStaffContext);
