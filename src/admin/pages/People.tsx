import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, KeyRound, Pause, Play, Search, ShieldCheck, Users, Eye, RefreshCw, Activity } from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useAdmin, useAdminStaff, ROLE_LABELS, ROLE_TONES } from '../hooks';
import {
  ABadge, AButton, ACard, ACardHeader, AEmpty, AField, AInput, AModal, APagination,
  ASelect, ASkeleton, ATable, AError, APageHeader,
} from '../ui';
import { fmtDate, fmtDateTime, fmtNum } from '../../lib/format';

/* ============================ المستخدمون (عملاء المنصة) ============================ */

interface UserRow {
  id: string; full_name: string | null; email: string | null; created_at: string;
  organization: { id: string; name: string; status: string } | null;
  org_role: string | null; auth_banned: boolean; last_sign_in_at: string | null;
}

export function AdminUsers() {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { staff } = useAdminStaff();

  const { data, isLoading, isError, error, refetch } = useAdmin<{ users: UserRow[]; total: number; page: number; limit: number }>(
    '/api/admin/users', { search, page }
  );

  const setStatus = async (user: UserRow, status: 'active' | 'disabled') => {
    try {
      await api('/api/admin/users', { method: 'POST', body: { id: user.id, action: 'set_status', status } });
      push(status === 'disabled' ? `تم تعطيل حساب ${user.full_name || user.email}` : `تم تفعيل حساب ${user.full_name || user.email}`, 'success');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر تغيير حالة الحساب', 'error');
    }
  };

  const resetPassword = async (user: UserRow) => {
    try {
      const result = await api<{ temp_password: string }>('/api/admin/users', { method: 'POST', body: { id: user.id, action: 'reset_password' } });
      setTempPassword(result.temp_password);
      push('تم إعادة تعيين كلمة المرور — اعرضها مرة واحدة فقط', 'success');
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر إعادة التعيين', 'error');
    }
  };

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  return (
    <div>
      <APageHeader
        title="المستخدمون"
        description="جميع مستخدمي الشركات مع الشركة التابعة وآخر نشاط — مع تفعيل/تعطيل الحسابات وإعادة تعيين كلمات المرور بآلية آمنة."
        actions={<ABadge tone="slate">{data ? `${fmtNum(data.total)} مستخدم` : '…'}</ABadge>}
      />

      <ACard className="mb-4 p-4">
        <AField label="بحث بالاسم أو البريد">
          <div className="relative">
            <AInput value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="user@company.sa" className="ps-9" />
            <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          </div>
        </AField>
      </ACard>

      <ACard>
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 8 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
        ) : !data || data.users.length === 0 ? (
          <AEmpty icon={<Users className="h-8 w-8" />} title="لا يوجد مستخدمون مطابقون" />
        ) : (
          <>
            <ATable head={['المستخدم', 'الشركة', 'الدور', 'التسجيل', 'آخر دخول', 'الحالة', 'إجراءات']} minWidth={860}>
              {data.users.map((user) => (
                <tr key={user.id} className="transition hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <p className="font-semibold text-slate-900">{user.full_name || 'بدون اسم'}</p>
                    <p className="font-mono text-[11px] text-slate-400" dir="ltr">{user.email || '—'}</p>
                  </td>
                  <td className="px-4 py-3">
                    {user.organization ? (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[12.5px] text-slate-700">{user.organization.name}</span>
                        <ABadge tone={user.organization.status === 'active' ? 'emerald' : 'red'}>{user.organization.status === 'active' ? 'نشطة' : 'موقوفة'}</ABadge>
                      </div>
                    ) : <span className="text-[12px] text-slate-400">بدون شركة</span>}
                  </td>
                  <td className="px-4 py-3"><ABadge tone={user.org_role === 'owner' ? 'emerald' : 'slate'}>{user.org_role === 'owner' ? 'مالك' : user.org_role || '—'}</ABadge></td>
                  <td className="px-4 py-3 text-[12px] text-slate-500">{fmtDate(user.created_at)}</td>
                  <td className="px-4 py-3 text-[12px] text-slate-500">{user.last_sign_in_at ? fmtDateTime(user.last_sign_in_at) : 'لم يسجل بعد'}</td>
                  <td className="px-4 py-3"><ABadge tone={user.auth_banned ? 'red' : 'emerald'}>{user.auth_banned ? 'معطّل' : 'نشط'}</ABadge></td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <AButton variant="ghost" size="sm" icon={<KeyRound className="h-3.5 w-3.5" />} onClick={() => { setResetTarget(user); setTempPassword(null); }} aria-label="إعادة تعيين" />
                      {staff && ['super_admin', 'admin', 'support_agent'].includes(staff.role) && (
                        <AButton variant="ghost" size="sm" className={user.auth_banned ? 'text-emerald-600' : 'text-amber-600'}
                          icon={user.auth_banned ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                          onClick={() => setStatus(user, user.auth_banned ? 'active' : 'disabled')} aria-label="تغيير الحالة" />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </ATable>
            <APagination page={data.page} total={data.total} limit={data.limit} onPage={setPage} />
          </>
        )}
      </ACard>

      <AModal open={Boolean(resetTarget)} onClose={() => setResetTarget(null)}
        title="إعادة تعيين كلمة المرور"
        subtitle={resetTarget?.email || ''}
        footer={tempPassword ? <AButton onClick={() => setResetTarget(null)}>تم — إغلاق</AButton> : <AButton onClick={() => resetTarget && resetPassword(resetTarget)}>إعادة التعيين الآن</AButton>}>
        {tempPassword ? (
          <div className="space-y-3">
            <p className="text-[13px] text-slate-600">كلمة المرور المؤقتة (تظهر مرة واحدة فقط — سجّلت العملية في سجل التدقيق):</p>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-center">
              <p className="font-mono text-lg font-bold text-emerald-700" dir="ltr">{tempPassword}</p>
            </div>
            <AButton variant="secondary" size="sm" onClick={() => navigator.clipboard?.writeText(tempPassword)}>نسخ كلمة المرور</AButton>
          </div>
        ) : (
          <p className="text-[13px] leading-7 text-slate-600">
            سيتم توليد كلمة مرور مؤقتة آمنة وتحديثها في نظام المصادقة، مع تسجيل العملية في سجل التدقيق باسمك. المستخدم يغيّرها عند أول دخول.
          </p>
        )}
      </AModal>
    </div>
  );
}

/* ============================ مديرو وموظفو المنصة ============================ */

interface StaffRow {
  id: string; full_name: string; email: string; role: string; status: string;
  mfa_enabled: boolean; mfa_required: boolean; last_login_at: string | null; created_at: string;
}

export function AdminStaff() {
  const [page, setPage] = useState(1);
  const [modal, setModal] = useState<'new' | null>(null);
  const [form, setForm] = useState({ email: '', full_name: '', role: 'support_agent' });
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { staff: me } = useAdminStaff();

  const { data, isLoading, isError, error, refetch } = useAdmin<{ staff: StaffRow[]; total: number; page: number; limit: number; roles: string[] }>(
    '/api/admin/staff', { page }
  );

  const canManage = me?.role === 'super_admin';

  const create = async () => {
    setBusy(true); setFormError(null);
    try {
      const result = await api<{ temp_password: string }>('/api/admin/staff', { method: 'POST', body: form });
      setTempPassword(result.temp_password);
      push('تم إنشاء حساب الموظف', 'success');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الإنشاء');
    } finally { setBusy(false); }
  };

  const update = async (row: StaffRow, patch: Record<string, unknown>) => {
    try {
      await api('/api/admin/staff', { method: 'PUT', body: { id: row.id, ...patch } });
      push('تم تحديث الموظف', 'success');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التحديث', 'error');
    }
  };

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  return (
    <div>
      <APageHeader
        title="مديرو وموظفو المنصة"
        description="أدوار RBAC حقيقية مطبّقة في الخادم: Super Admin وAdmin وSupport Agent وFinance Manager وTechnical Operator — كل مسار يتحقق من الدور قبل التنفيذ."
        actions={canManage ? <AButton size="sm" icon={<Users className="h-4 w-4" />} onClick={() => { setModal('new'); setTempPassword(null); }}>إضافة موظف</AButton> : undefined}
      />

      {!canManage && (
        <ACard className="mb-4 flex items-center gap-3 border-amber-200 bg-amber-50 p-4">
          <ShieldCheck className="h-5 w-5 shrink-0 text-amber-600" />
          <p className="text-[12.5px] leading-6 text-amber-800">
            إدارة موظفي المنصة متاحة لـ Super Admin فقط — أنت مسجّل بدور {ROLE_LABELS[me?.role || ''] || me?.role}.
          </p>
        </ACard>
      )}

      <ACard>
        <ACardHeader title="فريق الإدارة" subtitle={`${data ? fmtNum(data.total) : '…'} موظف`} icon={<ShieldCheck className="h-5 w-5" />} />
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 4 }).map((_, i) => <ASkeleton key={i} className="h-14" />)}</div>
        ) : (
          <ATable head={['الموظف', 'الدور', 'MFA', 'آخر دخول', 'الحالة', 'إجراءات']} minWidth={820}>
            {(data?.staff || []).map((row) => (
              <tr key={row.id} className="transition hover:bg-slate-50/70">
                <td className="px-4 py-3">
                  <p className="font-semibold text-slate-900">{row.full_name}</p>
                  <p className="font-mono text-[11px] text-slate-400" dir="ltr">{row.email}</p>
                </td>
                <td className="px-4 py-3">
                  {canManage ? (
                    <div className="w-44"><ASelect value={row.role} onChange={(e) => update(row, { role: e.target.value })}>
                      {(data?.roles || []).map((r) => <option key={r} value={r}>{ROLE_LABELS[r] || r}</option>)}
                    </ASelect></div>
                  ) : <ABadge tone={ROLE_TONES[row.role] || 'slate'}>{ROLE_LABELS[row.role] || row.role}</ABadge>}
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-1.5">
                    <span className={row.mfa_enabled ? 'text-emerald-600' : 'text-amber-600'}>●</span>
                    <span className="text-[11.5px] text-slate-600">{row.mfa_enabled ? 'مفعّل' : 'غير مفعّل'}</span>
                    {row.mfa_required && !row.mfa_enabled && <ABadge tone="amber">مطلوب</ABadge>}
                  </div>
                </td>
                <td className="px-4 py-3 text-[12px] text-slate-500">{row.last_login_at ? fmtDateTime(row.last_login_at) : '—'}</td>
                <td className="px-4 py-3"><ABadge tone={row.status === 'active' ? 'emerald' : 'red'}>{row.status === 'active' ? 'نشط' : 'معطّل'}</ABadge></td>
                <td className="px-4 py-3">
                  {canManage && (
                    <div className="flex items-center gap-1">
                      <AButton variant="ghost" size="sm" className={row.status === 'active' ? 'text-amber-600' : 'text-emerald-600'}
                        onClick={() => update(row, { status: row.status === 'active' ? 'disabled' : 'active' })}>
                        {row.status === 'active' ? 'تعطيل' : 'تفعيل'}
                      </AButton>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </ATable>
        )}
      </ACard>

      <AModal open={modal === 'new'} onClose={() => setModal(null)} title="إضافة موظف منصة"
        subtitle="يُنشأ حساب مصادقة ويربط بالدور المحدد — RBAC مطبّق فوراً"
        footer={tempPassword ? <AButton onClick={() => setModal(null)}>تم</AButton> : <AButton loading={busy} onClick={create}>إنشاء الحساب</AButton>}>
        {tempPassword ? (
          <div className="space-y-3">
            <p className="text-[13px] text-slate-600">كلمة المرور المؤقتة (تظهر مرة واحدة فقط):</p>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-center">
              <p className="font-mono text-lg font-bold text-emerald-700" dir="ltr">{tempPassword}</p>
            </div>
            <AButton variant="secondary" size="sm" onClick={() => navigator.clipboard?.writeText(tempPassword)}>نسخ</AButton>
          </div>
        ) : (
          <div className="space-y-4">
            <AField label="الاسم الكامل" required error={formError || undefined}>
              <AInput value={form.full_name} onChange={(e) => setForm((f) => ({ ...f, full_name: e.target.value }))} placeholder="نورة الشمري" />
            </AField>
            <AField label="البريد الإلكتروني" required>
              <AInput dir="ltr" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} placeholder="noura@sawti.sa" />
            </AField>
            <AField label="الدور" hint="Super Admin يتطلب تفعيل MFA" required>
              <ASelect value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}>
                {(data?.roles || ['super_admin', 'admin', 'support_agent', 'finance_manager', 'technical_operator']).map((r) => (
                  <option key={r} value={r}>{ROLE_LABELS[r] || r}</option>
                ))}
              </ASelect>
            </AField>
          </div>
        )}
      </AModal>
    </div>
  );
}

/* ============================ الوكلاء الصوتيون (كل الشركات) ============================ */

interface AgentRow {
  id: string; name: string; status: string; voice_id: string; dialect: string; llm_model: string | null;
  organization: { id: string; name: string; status: string } | null;
  calls_count: number; completed: number; transferred: number; failed: number;
  success_rate: number; minutes: number; avg_duration: number; cost: number;
}

export function AdminAgents() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [diagId, setDiagId] = useState<string | null>(null);
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { staff } = useAdminStaff();

  const { data, isLoading, isError, error, refetch } = useAdmin<{ agents: AgentRow[]; total: number; page: number; limit: number }>(
    '/api/admin/agents', { search, status, page }
  );
  const diag = useAdmin<{
    agent: AgentRow; organization: { name: string } | null;
    calls: { id: string; status: string; outcome: string; duration_seconds: number; started_at: string }[];
    diagnostics: { event_type: string; payload: Record<string, unknown> | null; created_at: string }[];
    usage_summary: Record<string, number>;
  }>('/api/admin/agents', { id: diagId || '' }, { enabled: Boolean(diagId) });

  const setStatusFor = async (agent: AgentRow, next: string) => {
    try {
      await api('/api/admin/agents', { method: 'POST', body: { id: agent.id, action: 'set_status', status: next } });
      push(next === 'active' ? `تم تشغيل الوكيل ${agent.name}` : `تم إيقاف الوكيل ${agent.name}`, 'success');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التحديث', 'error');
    }
  };

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  const canOperate = staff && ['super_admin', 'admin', 'technical_operator'].includes(staff.role);

  return (
    <div>
      <APageHeader
        title="الوكلاء الصوتيون — كل الشركات"
        description="مركز تشغيلي للوكلاء: الحالة، المزود، النموذج، الأداء، الاستهلاك، والتشخيص. الإيقاف والتشغيل يتطلب صلاحية إدارية/تقنية ومسجّل."
        actions={<ABadge tone="slate">{data ? `${fmtNum(data.total)} وكيل` : '…'}</ABadge>}
      />

      <ACard className="mb-4 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-44 flex-1"><AField label="بحث">
            <div className="relative">
              <AInput value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="اسم الوكيل…" className="ps-9" />
              <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            </div>
          </AField></div>
          <div className="w-40"><AField label="الحالة">
            <ASelect value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">الكل</option><option value="active">يعمل</option><option value="paused">موقوف</option><option value="draft">مسودة</option>
            </ASelect>
          </AField></div>
        </div>
      </ACard>

      <ACard>
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 8 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
        ) : !data || data.agents.length === 0 ? (
          <AEmpty icon={<Bot className="h-8 w-8" />} title="لا يوجد وكلاء مطابقون" />
        ) : (
          <>
            <ATable head={['الوكيل', 'الشركة', 'الصوت / النموذج', 'الحالة', 'مكالمات', 'نجاح', 'دقائق', 'استجابة تقديرية', 'تكلفة', 'إجراءات']} minWidth={1080}>
              {data.agents.map((agent) => (
                <tr key={agent.id} className="transition hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <p className="font-semibold text-slate-900">{agent.name}</p>
                    <p className="text-[10.5px] text-slate-400">{agent.dialect}</p>
                  </td>
                  <td className="px-4 py-3">
                    <p className="text-[12.5px] text-slate-700">{agent.organization?.name || '—'}</p>
                    <ABadge tone={agent.organization?.status === 'active' ? 'emerald' : 'red'}>{agent.organization?.status === 'active' ? 'نشطة' : 'موقوفة'}</ABadge>
                  </td>
                  <td className="px-4 py-3">
                    <ABadge tone="teal">{agent.voice_id}</ABadge>
                    <p className="mt-1 font-mono text-[10px] text-slate-400" dir="ltr">{agent.llm_model || 'llama-3.3-70b'}</p>
                  </td>
                  <td className="px-4 py-3"><ABadge tone={agent.status === 'active' ? 'emerald' : agent.status === 'draft' ? 'slate' : 'amber'}>
                    {agent.status === 'active' ? 'يعمل' : agent.status === 'draft' ? 'مسودة' : 'موقوف'}
                  </ABadge></td>
                  <td className="px-4 py-3 text-center font-mono text-[12.5px] text-slate-700">{fmtNum(agent.calls_count)}</td>
                  <td className="px-4 py-3 text-center font-mono text-[12.5px] text-emerald-700">{agent.success_rate}%</td>
                  <td className="px-4 py-3 text-center font-mono text-[12.5px] text-slate-600">{agent.minutes}</td>
                  <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-500">{agent.avg_duration ? `${Math.round(agent.avg_duration / 3)}ث` : '—'}</td>
                  <td className="px-4 py-3 text-center font-mono text-[12px] text-amber-700">{agent.cost.toFixed(2)}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <AButton variant="ghost" size="sm" icon={<Activity className="h-3.5 w-3.5" />} onClick={() => setDiagId(agent.id)} aria-label="تشخيص" />
                      {canOperate && (
                        <AButton variant="ghost" size="sm" className={agent.status === 'active' ? 'text-amber-600' : 'text-emerald-600'}
                          icon={agent.status === 'active' ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                          onClick={() => setStatusFor(agent, agent.status === 'active' ? 'paused' : 'active')} aria-label="تشغيل/إيقاف" />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </ATable>
            <APagination page={data.page} total={data.total} limit={data.limit} onPage={setPage} />
          </>
        )}
      </ACard>

      <AModal open={Boolean(diagId)} onClose={() => setDiagId(null)} title={`تشخيص الوكيل: ${diag.data?.agent?.name || ''}`}
        subtitle="إعدادات، أخطاء، استهلاك وسجل أداء — بدون تعديل بيانات الشركة" wide
        footer={<AButton variant="ghost" onClick={() => setDiagId(null)}>إغلاق</AButton>}>
        {diag.isLoading ? (
          <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <ASkeleton key={i} className="h-16" />)}</div>
        ) : diag.data ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                { l: 'مكالمات', v: fmtNum(diag.data.calls.length) },
                { l: 'نجاح', v: `${diag.data.agent.success_rate}%` },
                { l: 'دقائق', v: String(diag.data.agent.minutes) },
                { l: 'تكلفة (ر.س)', v: diag.data.agent.cost.toFixed(2) },
              ].map((x) => (
                <div key={x.l} className="rounded-xl border border-slate-100 bg-slate-50 p-3 text-center">
                  <p className="text-[10.5px] text-slate-400">{x.l}</p><p className="font-mono text-[15px] font-bold text-slate-800">{x.v}</p>
                </div>
              ))}
            </div>
            <div className="rounded-xl border border-slate-100 p-4">
              <p className="mb-2 text-[12.5px] font-bold text-slate-700">إعدادات التشغيل</p>
              <div className="grid grid-cols-2 gap-2 text-[12px] text-slate-600">
                <span>الشركة: {diag.data.organization?.name || '—'}</span>
                <span>الحالة: {diag.data.agent.status}</span>
                <span>الصوت: {diag.data.agent.voice_id}</span>
                <span>اللهجة: {diag.data.agent.dialect}</span>
              </div>
            </div>
            <div className="rounded-xl border border-slate-100 p-4">
              <p className="mb-2 text-[12.5px] font-bold text-slate-700">سجل الأخطاء والأحداث السلبية</p>
              {diag.data.diagnostics.length === 0 ? (
                <p className="text-[12px] text-slate-400">لا توجد أخطاء مسجّلة — التشغيل سليم</p>
              ) : (
                <div className="space-y-1.5">
                  {diag.data.diagnostics.map((d, i) => (
                    <div key={i} className="rounded-lg bg-slate-50 px-3 py-2">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[11px] text-amber-700" dir="ltr">{d.event_type}</span>
                        <span className="text-[10.5px] text-slate-400">{fmtDateTime(d.created_at)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="rounded-xl border border-slate-100 p-4">
              <p className="mb-2 text-[12.5px] font-bold text-slate-700">آخر المكالمات</p>
              <div className="max-h-48 space-y-1 overflow-y-auto">
                {diag.data.calls.slice(0, 12).map((c) => (
                  <div key={c.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5 text-[11.5px]">
                    <span className="text-slate-500">{fmtDateTime(c.started_at)}</span>
                    <ABadge tone={c.status === 'completed' ? 'emerald' : c.status === 'failed' ? 'red' : 'slate'}>{c.status}</ABadge>
                    <span className="font-mono text-slate-600">{c.duration_seconds}ث</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </AModal>
    </div>
  );
}

export function AdminStaffLoginNote() {
  return null;
}

export { Eye, RefreshCw };
