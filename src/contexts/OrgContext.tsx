import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from './AuthContext';
import type { MeResponse, OrganizationInfo } from '../types';

const STORAGE_KEY = 'sawti.active_org';

interface OrgState {
  me: MeResponse | null;
  organizations: OrganizationInfo[];
  activeOrg: OrganizationInfo | null;
  loading: boolean;
  error: string | null;
  setActiveOrg: (orgId: string) => void;
  refresh: () => Promise<void>;
  createOrganization: (name: string, businessType?: string) => Promise<OrganizationInfo>;
}

const OrgContext = createContext<OrgState>({
  me: null,
  organizations: [],
  activeOrg: null,
  loading: true,
  error: null,
  setActiveOrg: () => {},
  refresh: async () => {},
  createOrganization: async () => { throw new Error('no provider'); },
});

export function OrgProvider({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth();
  const queryClient = useQueryClient();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const meRef = useRef<MeResponse | null>(null);

  const load = useCallback(async () => {
    if (!user) {
      meRef.current = null;
      setMe(null);
      setError(null);
      setLoading(false);
      return;
    }
    // لا نُظهر شاشة التحميل الكاملة عند إعادة المحاولة بعد خطأ مؤقت.
    if (!meRef.current) setLoading(true);
    try {
      const data = await api<MeResponse>('/api/me');
      meRef.current = data;
      setMe(data);
      setError(null);
    } catch (err) {
      // جلسة منتهية: أعد المستخدم إلى صفحة الدخول بدل شاشة إنشاء مساحة العمل.
      if (err instanceof ApiRequestError && err.status === 401) {
        await signOut();
        return;
      }
      // لا نمسح بيانات مساحة العمل المحمّلة مسبقاً بسبب خطأ شبكة مؤقت.
      setError(err instanceof Error ? err.message : 'تعذر تحميل مساحة العمل');
    } finally {
      setLoading(false);
    }
  }, [user, signOut]);

  useEffect(() => {
    load();
  }, [load]);

  // إعادة محاولة تلقائية عند فشل تحميل مساحة العمل (شبكة/نفق).
  useEffect(() => {
    if (!error || !user) return;
    const timer = setTimeout(() => { load(); }, 4000);
    return () => clearTimeout(timer);
  }, [error, user, load]);

  const organizations = useMemo(() => me?.organizations ?? [], [me]);

  const activeOrg = useMemo(() => {
    if (!organizations.length) return null;
    const stored = localStorage.getItem(STORAGE_KEY);
    const found = organizations.find((o) => o.id === stored);
    return found || organizations[0];
  }, [organizations]);

  useEffect(() => {
    if (activeOrg) localStorage.setItem(STORAGE_KEY, activeOrg.id);
  }, [activeOrg]);

  const setActiveOrg = useCallback((orgId: string) => {
    localStorage.setItem(STORAGE_KEY, orgId);
    queryClient.invalidateQueries();
    load();
  }, [load, queryClient]);

  const createOrganization = useCallback(async (name: string, businessType?: string) => {
    const result = await api<{ organization: OrganizationInfo }>('/api/me', {
      method: 'POST',
      body: { organization_name: name, business_type: businessType },
    });
    await load();
    return result.organization;
  }, [load]);

  return (
    <OrgContext.Provider value={{ me, organizations, activeOrg, loading, error, setActiveOrg, refresh: load, createOrganization }}>
      {children}
    </OrgContext.Provider>
  );
}

export const useOrg = () => useContext(OrgContext);
