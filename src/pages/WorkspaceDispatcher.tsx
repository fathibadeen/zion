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

  /* التوجيه بالقالب الفعلي: قالب العيادة → مساحة العيادة (أو معالج الإعداد إن لم تُنشأ)، وإلا حجوزات الوكيل الداخلية، وإلا اللوجستيات */
  const { data, isLoading } = useQuery({
    queryKey: ['workspace-detect', orgId],
    queryFn: () => api<any>(`/api/clinic?view=workspace&organization_id=${orgId}`),
    enabled: !!orgId,
  });

  useEffect(() => {
    if (isLoading || !data) return;
    /* clinic: مساحة العيادة (أو المعالج عند عدم وجود عيادة) · booking: حجوزات الوكيل الداخلية · logistics: افتراضي */
    const kind = data?.clinic ? 'clinic' : (data?.workspace_kind || 'logistics');
    const target = kind === 'clinic'
      ? (data?.clinic ? '/app/clinic' : '/app/clinic/setup')
      : kind === 'booking'
        ? '/app/extensions/workspace?code=booking'
        : '/app/logistics';
    navigate(target, { replace: true });
  }, [data, isLoading, navigate]);

  return (
    <div className="flex h-64 items-center justify-center text-text-secondary">
      <Loader2 className="me-2 h-5 w-5 animate-spin" /> جارٍ فتح مساحة عملك…
    </div>
  );
}
