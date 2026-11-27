import { useQuery } from '@tanstack/react-query';
import {
  Download, FileBarChart, LifeBuoy, Loader2, Save, ScrollText, Search, Settings2, Shield,
} from 'lucide-react';
import { useState } from 'react';
import { useAdmin, useAdminMutation } from '../hooks';
import { AButton, ACard, ACardHeader, ABadge, AInput, AModal } from '../ui';

/* ================= الصفحات الخمس (الدعم/الإشعارات/التقارير/الإعدادات/السجل) ================= */

/* ---------- الدعم الفني ---------- */
interface Ticket { id: string; subject: string; status: string; priority: string; organization_name: string; assignee_name: string | null; created_at: string; }
const TICKET_STATUS: Record<string, { label: string; tone: 'emerald' | 'amber' | 'rose' | 'slate' }> = {
  open: { label: 'مفتوحة', tone: 'amber' }, in_progress: { label: 'قيد المعالجة', tone: 'sky' as never },
  resolved: { label: 'محلولة', tone: 'emerald' }, closed: { label: 'مغلقة', tone: 'slate' },
};
export function AdminTickets() {
  const [page, setPage] = useState(1);
  const { data, isLoading } = useAdmin<{ tickets: Ticket[]; total: number; by_status: Record<string, number> }>('/api/admin/tickets', { page });
  if (isLoading) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-emerald-600" /></div>;
  const tickets = data?.tickets || [];
  return (
    <div className="space-y-5">
      <div><h1 className="text-xl font-bold text-slate-900">الدعم الفني</h1><p className="mt-1 text-[12.5px] text-slate-500">تذاكر العملاء عبر كل الشركات مع حالتها وأولوياتها.</p></div>
      <div className="grid grid-cols-3 gap-3">
        {Object.entries(data?.by_status || {}).map(([s, n]) => {
          const m = TICKET_STATUS[s] || { label: s, tone: 'slate' as const };
          return <ACard key={s} className="p-4 text-center"><p className="text-xl font-bold text-slate-900">{n}</p><p className="mt-0.5 text-[10.5px] text-slate-500">{m.label}</p></ACard>;
        })}
      </div>
      <ACard>
        <ACardHeader title="التذاكر" icon={<LifeBuoy className="h-4 w-4" />} subtitle={`الإجمالي: ${data?.total ?? 0}`} />
        <div className="overflow-x-auto">
          <table className="w-full text-right text-[12px]">
            <thead><tr className="border-b border-slate-200 text-slate-500"><th className="py-2 font-medium">الموضوع</th><th className="py-2 font-medium">الشركة</th><th className="py-2 font-medium">الأولوية</th><th className="py-2 font-medium">الحالة</th><th className="py-2 font-medium">المسؤول</th><th className="py-2 font-medium">التاريخ</th></tr></thead>
            <tbody>
              {tickets.map((t) => {
                const m = TICKET_STATUS[t.status] || { label: t.status, tone: 'slate' as const };
                return (
                  <tr key={t.id} className="border-b border-slate-100">
                    <td className="max-w-[280px] truncate py-2.5 font-medium text-slate-800">{t.subject}</td>
                    <td className="py-2.5 text-slate-600">{t.organization_name}</td>
                    <td className="py-2.5"><ABadge tone={t.priority === 'urgent' ? 'rose' : t.priority === 'high' ? 'amber' : 'slate'}>{t.priority}</ABadge></td>
                    <td className="py-2.5"><ABadge tone={m.tone}>{m.label}</ABadge></td>
                    <td className="py-2.5 text-slate-500">{t.assignee_name || '—'}</td>
                    <td className="py-2.5 text-slate-500">{new Date(t.created_at).toLocaleDateString('ar-SA')}</td>
                  </tr>
                );
              })}
              {!tickets.length && <tr><td colSpan={6} className="py-8 text-center text-slate-400">لا تذاكر</td></tr>}
            </tbody>
          </table>
        </div>
      </ACard>
      <div className="flex justify-center gap-2">
        <AButton variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</AButton>
        <AButton variant="secondary" size="sm" disabled={(data?.total ?? 0) <= page * 20} onClick={() => setPage(page + 1)}>التالي</AButton>
      </div>
    </div>
  );
}

/* ---------- الإشعارات ---------- */
interface Notification { id: string; title: string; body: string | null; type: string; is_read: boolean; created_at: string; }
export function AdminNotifications() {
  const { data, isLoading } = useAdmin<{ notifications: Notification[]; unread: number }>('/api/admin/notifications');
  const mut = useAdminMutation();
  const [open, setOpen] = useState<Notification | null>(null);
  if (isLoading) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-emerald-600" /></div>;
  const items = data?.notifications || [];
  return (
    <div className="space-y-5">
      <div><h1 className="text-xl font-bold text-slate-900">الإشعارات</h1><p className="mt-1 text-[12.5px] text-slate-500">غير مقروءة: {data?.unread ?? 0} من {items.length}.</p></div>
      <ACard>
        <div className="divide-y divide-slate-100">
          {items.map((n) => (
            <div key={n.id} className="flex items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className={`truncate text-[12.5px] ${n.is_read ? 'text-slate-500' : 'font-semibold text-slate-800'}`}>{n.title}</p>
                <p className="text-[10px] text-slate-400">{new Date(n.created_at).toLocaleString('ar-SA')} · {n.type}</p>
              </div>
              <div className="flex items-center gap-2">
                {!n.is_read && <AButton variant="outline" size="sm" loading={mut.isPending} onClick={() => mut.mutate({ path: `/api/admin/notifications?id=${n.id}`, method: 'POST', body: { action: 'read' } })}>تعليم كمقروء</AButton>}
                <AButton variant="ghost" size="sm" onClick={() => setOpen(n)}>عرض</AButton>
              </div>
            </div>
          ))}
          {!items.length && <p className="px-5 py-8 text-center text-[11.5px] text-slate-400">لا إشعارات</p>}
        </div>
      </ACard>
      <AModal open={!!open} onClose={() => setOpen(null)} title={open?.title || ''}>
        <p className="text-[12.5px] leading-7 text-slate-600">{open?.body || '—'}</p>
      </AModal>
    </div>
  );
}

/* ---------- التقارير ---------- */
interface ReportDay { date: string; calls: number; completed: number; transferred: number; failed: number; }
export function AdminReports() {
  const [days, setDays] = useState('7');
  const { data, isLoading } = useAdmin<{ totals: Record<string, number>; by_day: ReportDay[]; by_organization: { name: string; calls: number }[]; csv_url: string; definitions: Record<string, string> }>('/api/admin/reports', { days });
  if (isLoading) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-emerald-600" /></div>;
  const byDay = data?.by_day || [];
  const max = Math.max(...byDay.map((d) => d.calls), 1);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-xl font-bold text-slate-900">التقارير</h1><p className="mt-1 text-[12.5px] text-slate-500">مكالمات حقيقية بالفلاتر — بلا بيانات تجريبية.</p></div>
        <div className="flex gap-2">
          <AInput value={days} onChange={(e) => setDays(e.target.value)} className="w-24" />
          <a href={data?.csv_url || '#'}><AButton variant="outline" icon={<Download className="h-3.5 w-3.5" />}>CSV</AButton></a>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[['مكالمات', data?.totals.calls], ['مكتملة', data?.totals.completed], ['محوّلة', data?.totals.transferred], ['فاشلة', data?.totals.failed], ['متوسط (ث)', data?.totals.avg_duration]].map(([l, v]) => (
          <ACard key={String(l)} className="p-4 text-center"><p className="text-xl font-bold text-slate-900">{v ?? 0}</p><p className="mt-0.5 text-[10.5px] text-slate-500">{String(l)}</p></ACard>
        ))}
      </div>
      <ACard>
        <ACardHeader title="المكالمات يومياً" icon={<FileBarChart className="h-4 w-4" />} subtitle={`آخر ${days} يوماً`} />
        <div className="flex items-end gap-1.5 p-5" style={{ height: 180 }}>
          {byDay.map((d) => (
            <div key={d.date} className="flex flex-1 flex-col items-center gap-1" title={`${d.date}: ${d.calls}`}>
              <div className="w-full rounded-t bg-emerald-500/70" style={{ height: Math.max(4, (d.calls / max) * 130) }} />
              <span className="text-[8.5px] text-slate-400">{d.date.slice(5)}</span>
            </div>
          ))}
          {!byDay.length && <p className="w-full text-center text-[11.5px] text-slate-400">لا بيانات في الفترة</p>}
        </div>
      </ACard>
      <ACard>
        <ACardHeader title="حسب الشركة" icon={<FileBarChart className="h-4 w-4" />} />
        <div className="divide-y divide-slate-100">
          {(data?.by_organization || []).map((o) => (
            <div key={o.name} className="flex items-center justify-between px-5 py-2.5"><span className="text-[12px] text-slate-700">{o.name}</span><ABadge tone="emerald">{o.calls}</ABadge></div>
          ))}
        </div>
      </ACard>
    </div>
  );
}

/* ---------- إعدادات المنصة ---------- */
interface Setting { id: string; key: string; value: unknown; category: string | null; updated_at: string | null; }
export function AdminPlatformSettings() {
  const { data, isLoading } = useAdmin<{ settings: Setting[] }>('/api/admin/settings');
  const mut = useAdminMutation();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Setting | null>(null);
  const [val, setVal] = useState('');
  if (isLoading) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-emerald-600" /></div>;
  const rows = (data?.settings || []).filter((s) => !q || s.key.includes(q.toLowerCase()));
  const grouped = rows.reduce<Record<string, Setting[]>>((acc, s) => { (acc[s.category || 'general'] = acc[s.category || 'general'] || []).push(s); return acc; }, {});
  return (
    <div className="space-y-5">
      <div><h1 className="text-xl font-bold text-slate-900">إعدادات المنصة</h1><p className="mt-1 text-[12.5px] text-slate-500">إعدادات فعلية تُقرأ وتُكتب في قاعدة البيانات.</p></div>
      <div className="flex items-center gap-2"><Search className="h-4 w-4 text-slate-400" /><AInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="ابحث في الإعدادات" /></div>
      {Object.entries(grouped).map(([cat, items]) => (
        <ACard key={cat}>
          <ACardHeader title={cat} icon={<Settings2 className="h-4 w-4" />} subtitle={`${items.length} إعداد`} />
          <div className="divide-y divide-slate-100">
            {items.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                <div className="min-w-0"><p className="text-[12px] font-medium text-slate-800" dir="ltr">{s.key}</p><p className="truncate text-[10px] text-slate-400" dir="auto">{String(s.value ?? '—')}</p></div>
                <AButton variant="outline" size="sm" onClick={() => { setEditing(s); setVal(String(s.value ?? '')); }}>تعديل</AButton>
              </div>
            ))}
          </div>
        </ACard>
      ))}
      <AModal open={!!editing} onClose={() => setEditing(null)} title={`تعديل: ${editing?.key || ''}`}>
        <AInput value={val} onChange={(e) => setVal(e.target.value)} dir="ltr" />
        <div className="mt-4 flex gap-2">
          <AButton loading={mut.isPending} icon={<Save className="h-3.5 w-3.5" />} onClick={async () => { await mut.mutateAsync({ path: '/api/admin/settings', method: 'PUT', body: { key: editing?.key, value: val, category: editing?.category || 'general' } }); setEditing(null); }}>حفظ</AButton>
          <AButton variant="ghost" onClick={() => setEditing(null)}>إلغاء</AButton>
        </div>
      </AModal>
    </div>
  );
}

/* ---------- سجل العمليات ---------- */
interface AuditRow { id: string; action: string; entity_type: string | null; entity_id: string | null; created_at: string; staff_email?: string | null; }
export function AdminAuditLogs() {
  const [page, setPage] = useState(1);
  const { data, isLoading } = useAdmin<{ logs: AuditRow[]; total: number; by_action: Record<string, number> }>('/api/admin/audit', { page });
  if (isLoading) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-emerald-600" /></div>;
  const logs = data?.logs || [];
  const actions = Object.entries(data?.by_action || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
  return (
    <div className="space-y-5">
      <div><h1 className="text-xl font-bold text-slate-900">سجل العمليات</h1><p className="mt-1 text-[12.5px] text-slate-500">كل إجراء إداري موثق — الإجمالي: {data?.total ?? 0}.</p></div>
      <div className="flex flex-wrap gap-2">
        {actions.map(([a, n]) => <ABadge key={a} tone="slate"><Shield className="me-1 inline h-3 w-3" />{a} × {n}</ABadge>)}
      </div>
      <ACard>
        <ACardHeader title="الأحداث" icon={<ScrollText className="h-4 w-4" />} subtitle="الأحدث أولاً" />
        <div className="divide-y divide-slate-100">
          {logs.map((l) => (
            <div key={l.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
              <div className="min-w-0">
                <p className="text-[12px] font-medium text-slate-800" dir="ltr">{l.action}</p>
                <p className="text-[10px] text-slate-400">{new Date(l.created_at).toLocaleString('ar-SA')}{l.staff_email ? ` · ${l.staff_email}` : ''}</p>
              </div>
              <span className="text-[10px] text-slate-400" dir="ltr">{l.entity_type || '—'}</span>
            </div>
          ))}
          {!logs.length && <p className="px-5 py-8 text-center text-[11.5px] text-slate-400">لا عمليات</p>}
        </div>
      </ACard>
      <div className="flex justify-center gap-2">
        <AButton variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</AButton>
        <AButton variant="secondary" size="sm" disabled={(data?.total ?? 0) <= page * 50} onClick={() => setPage(page + 1)}>التالي</AButton>
      </div>
    </div>
  );
}
