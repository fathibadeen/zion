import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';

/* مُوجِّه «مساحة العمل» — يفتح مساحة العمل المناسبة لقالب الشركة (عيادة/لوجستيات/…) بلا تكرار عناصر */
export default function WorkspaceDispatcher() {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id;
  const navigate = useNavigate();

  const { data, isLoading } = useQuery({
    queryKey: ['workspace-detect', orgId],
    queryFn: () => api<any>(`/api/logistics?view=workspace&organization_id=${orgId}`),
    enabled: !!orgId,
  });

  useEffect(() => {
    if (isLoading || !data) return;
    if (data?.data_source?.configured || data?.settings) navigate('/app/logistics', { replace: true });
    else navigate('/app/clinic', { replace: true });
  }, [data, isLoading, navigate]);

  return (
    <div className="flex h-64 items-center justify-center text-text-secondary">
      <Loader2 className="me-2 h-5 w-5 animate-spin" /> جارٍ فتح مساحة عملك…
    </div>
  );
}
