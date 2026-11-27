import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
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
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) {
      setMe(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await api<MeResponse>('/api/me');
      setMe(data);
      setError(null);
    } catch (err) {
      setMe(null);
      setError(err instanceof Error ? err.message : 'تعذر تحميل مساحة العمل');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    load();
  }, [load]);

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
