import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity, Bot, PhoneCall, PhoneForwarded, Radio, Search, Square, X, Waves, AlertTriangle,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useAdmin, useAdminStaff } from '../hooks';
import {
  ABadge, AButton, ACard, ACardHeader, AEmpty, AField, AInput, AModal, APagination,
  ASelect, ASkeleton, ATable, AError, APageHeader,
} from '../ui';
import { fmtDateTime, fmtDuration, fmtNum } from '../../lib/format';

/* ============================== المكالمات المباشرة ============================== */

interface LiveCall {
  id: string; organization_name: string; agent_name: string; caller_number: string | null;
  started_at: string; duration_seconds: number; status: string; session_id: string | null;
  source: string; sip_status: string; engine_status: string; voice: string;
}

export function AdminLiveCalls() {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { staff } = useAdminStaff();
  const [endTarget, setEndTarget] = useState<LiveCall | null>(null);
  const [reason, setReason] = useState('');
  const [forceError, setForceError] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch } = useAdmin<{ calls: LiveCall[]; sip_provider: { name: string; status: string } | null }>(
    '/api/admin/calls', { mode: 'live' }, { refetchInterval: 5000 }
  );
  const detail = useAdmin<{
    call: LiveCall; agent: { name: string } | null; organization: { name: string } | null;
    events: { id: string; event_type: string; payload: Record<string, unknown> | null; sequence?: number; created_at: string }[];
    stage_timings: Record<string, Record<string, unknown>>; errors: { event_type: string; payload: Record<string, unknown> | null; created_at: string }[];
    usage: { usage_type: string; quantity: number; estimated_cost: number; provider: string }[];
    transcripts: { speaker: string; content: string; starts_at: number }[] | null; transcripts_restricted: boolean;
  }>('/api/admin/calls', { id: detailId || '' }, { enabled: Boolean(detailId), refetchInterval: 4000 });

  const forceEnd = async () => {
    if (!endTarget) return;
    try {
      await api('/api/admin/calls', { method: 'POST', body: { call_id: endTarget.id, reason } });
      push('تم إنهاء المكالمة وتسجيل العملية في سجل التدقيق', 'success');
      setEndTarget(null); setReason(''); setForceError(null);
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      setForceError(err instanceof Error ? err.message : 'تعذر الإنهاء');
    }
  };

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  const canForceEnd = staff && ['super_admin', 'technical_operator'].includes(staff.role);

  return (
    <div>
      <APageHeader
        title="مركز المكالمات المباشرة"
        description="المكالمات الجارية لحظياً عبر كل الشركات مع حالة SIP وحالة محرك الصوت — تحديث تلقائي كل 5 ثوانٍ."
        actions={
          <div className="flex items-center gap-2">
            <ABadge tone="emerald"><span className="pulse-dot h-1.5 w-1.5 rounded-full bg-emerald-500" />{data ? `${fmtNum(data.calls.length)} مكالمة جارية` : '…'}</ABadge>
            {data?.sip_provider && <ABadge tone="teal">SIP: {data.sip_provider.name} — {data.sip_provider.status}</ABadge>}
          </div>
        }
      />

      {!canForceEnd && (
        <ACard className="mb-4 flex items-center gap-3 border-amber-200 bg-amber-50 p-3.5">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
          <p className="text-[12px] leading-6 text-amber-800">إنهاء مكالمة جارية يتطلب صلاحية Super Admin أو Technical Operator — دورك الحالي: {staff?.role}</p>
        </ACard>
      )}

      <ACard>
        <ACardHeader title="الجلسات الجارية" subtitle="اضغط أي مكالمة لعرض مراحل STT/LLM/TTS وأخطاء الاتصال" icon={<Radio className="h-5 w-5" />} />
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 4 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
        ) : !data || data.calls.length === 0 ? (
          <AEmpty icon={<PhoneCall className="h-8 w-8" />} title="لا توجد مكالمات جارية الآن"
            description="افتح اختبار وكيل من لوحة الشركة لتشاهد جلسة مباشرة هنا — المؤشرات مرتبطة بالبيانات الفعلية" />
        ) : (
          <ATable head={['المعرف', 'الشركة', 'المتصل', 'الوكيل', 'البدء', 'المدة', 'SIP', 'المحرك', 'إجراءات']} minWidth={1020}>
            {data.calls.map((call) => {
              const seconds = Math.round((Date.now() - new Date(call.started_at).getTime()) / 1000);
              return (
                <tr key={call.id} className="cursor-pointer transition hover:bg-slate-50/70" onClick={() => setDetailId(call.id)}>
                  <td className="px-4 py-3"><span className="font-mono text-[11px] text-slate-500" dir="ltr">{(call.session_id || call.id).slice(0, 14)}</span></td>
                  <td className="px-4 py-3 text-[12.5px] font-medium text-slate-800">{call.organization_name}</td>
                  <td className="px-4 py-3 font-mono text-[12px] text-slate-600" dir="ltr">{call.caller_number}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12.5px] text-slate-700">{call.agent_name}</span>
                      <ABadge tone="slate">{call.voice}</ABadge>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-[12px] text-slate-500">{fmtDateTime(call.started_at)}</td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[12.5px] font-bold text-emerald-700">
                      <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-emerald-500" />{fmtDuration(seconds)}
                    </span>
                  </td>
                  <td className="px-4 py-3"><ABadge tone="sky">{call.sip_status}</ABadge></td>
                  <td className="px-4 py-3"><ABadge tone="teal">{call.engine_status}</ABadge></td>
                  <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                    {canForceEnd && (
                      <AButton variant="ghost" size="sm" className="text-red-600" icon={<Square className="h-3.5 w-3.5" />} onClick={() => { setEndTarget(call); setForceError(null); }} aria-label="إنهاء" />
                    )}
                  </td>
                </tr>
              );
            })}
          </ATable>
        )}
      </ACard>

      {/* تفاصيل مكالمة مباشرة */}
      <AnimatePresence>
        {detailId && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-sm" onClick={() => setDetailId(null)} />
            <motion.aside initial={{ x: '-100%' }} animate={{ x: 0 }} exit={{ x: '-100%' }} transition={{ type: 'spring', damping: 30, stiffness: 300 }}
              className="fixed inset-y-0 end-0 z-50 flex w-full max-w-[560px] flex-col border-s border-slate-200 bg-white">
              <div className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
                <div>
                  <h3 className="text-[16px] font-bold text-slate-900">مكالمة جارية</h3>
                  <p className="mt-0.5 text-[11.5px] text-slate-500">{detail.data?.organization?.name} · {detail.data?.agent?.name} · <span dir="ltr" className="font-mono">{detail.data?.call.caller_number}</span></p>
                </div>
                <button onClick={() => setDetailId(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
              </div>
              <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
                {detail.isLoading ? (
                  <div className="space-y-3">{Array.from({ length: 5 }).map((_, i) => <ASkeleton key={i} className="h-16" />)}</div>
                ) : detail.data ? (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { l: 'الحالة', v: 'نشطة' },
                        { l: 'الأدوار', v: String(detail.data.call.duration_seconds ?? 0) },
                        { l: 'مصدر', v: detail.data.call.source === 'browser_test' ? 'اختبار متصفح' : 'SIP' },
                      ].map((x) => (
                        <div key={x.l} className="rounded-xl border border-slate-100 bg-slate-50 p-2.5 text-center">
                          <p className="text-[10px] text-slate-400">{x.l}</p><p className="text-[13px] font-semibold text-slate-800">{x.v}</p>
                        </div>
                      ))}
                    </div>

                    <div className="rounded-xl border border-slate-100 p-4">
                      <p className="mb-2.5 flex items-center gap-2 text-[12.5px] font-bold text-slate-700"><Waves className="h-4 w-4 text-emerald-600" />مراحل المعالجة (زمن كل مرحلة)</p>
                      <div className="space-y-2">
                        {(['stt', 'llm', 'tts'] as const).map((stage) => {
                          const payload = detail.data?.stage_timings?.[stage];
                          const label = stage === 'stt' ? 'STT — التعرف على الكلام' : stage === 'llm' ? 'LLM — فهم وتوليد الرد' : 'TTS — توليد الصوت';
                          return (
                            <div key={stage} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-[12px]">
                              <span className="text-slate-600">{label}</span>
                              {payload ? (
                                <span className="font-mono text-emerald-700" dir="ltr">{String(payload.duration_seconds ?? '') + 's'}</span>
                              ) : <span className="text-slate-400">قيد التشغيل…</span>}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-100 p-4">
                      <p className="mb-2 flex items-center gap-2 text-[12.5px] font-bold text-slate-700"><Activity className="h-4 w-4 text-teal-600" />أحداث الجلسة</p>
                      <div className="max-h-56 space-y-1.5 overflow-y-auto">
                        {(detail.data.events || []).slice().reverse().slice(0, 20).map((e) => (
                          <div key={e.id} className="rounded-lg bg-slate-50 px-3 py-1.5">
                            <div className="flex items-center justify-between">
                              <span className="font-mono text-[10.5px] text-teal-700" dir="ltr">{e.event_type}</span>
                              <span className="text-[10px] text-slate-400">#{e.sequence}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {detail.data.errors && detail.data.errors.length > 0 && (
                      <div className="rounded-xl border border-red-100 bg-red-50 p-4">
                        <p className="mb-2 text-[12.5px] font-bold text-red-700">أخطاء الاتصال</p>
                        {detail.data.errors.map((e, i) => (
                          <p key={i} className="text-[11.5px] text-red-600"><span className="font-mono" dir="ltr">{e.event_type}</span> — {fmtDateTime(e.created_at)}</p>
                        ))}
                      </div>
                    )}

                    <div className="rounded-xl border border-slate-100 p-4">
                      <p className="mb-2 text-[12.5px] font-bold text-slate-700">استهلاك الجلسة</p>
                      {(detail.data.usage || []).map((u) => (
                        <div key={u.usage_type + u.provider} className="flex justify-between py-0.5 text-[11.5px]">
                          <span className="text-slate-500" dir="ltr">{u.provider} · {u.usage_type}</span>
                          <span className="font-mono text-slate-700">{u.quantity.toFixed(2)}</span>
                        </div>
                      ))}
                      {detail.data.usage.length === 0 && <p className="text-[11.5px] text-slate-400">لم يُسجل استهلاك بعد</p>}
                    </div>

                    {detail.data.transcripts_restricted && (
                      <div className="rounded-xl border border-amber-100 bg-amber-50 p-3.5 text-[11.5px] leading-6 text-amber-800">
                        محتوى المحادثة الحساسة مقيد — متاح فقط لـ Super Admin وAdmin. هذه سياسة حماية بيانات العملاء.
                      </div>
                    )}
                  </>
                ) : null}
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <AModal open={Boolean(endTarget)} onClose={() => setEndTarget(null)} title="إنهاء مكالمة جارية"
        subtitle="عملية خطيرة — تُسجل في سجل التدقيق مع اسمك والدور"
        footer={<><AButton variant="ghost" onClick={() => setEndTarget(null)}>إلغاء</AButton>
          <AButton variant="danger" onClick={forceEnd}>إنهاء المكالمة</AButton></>}>
        <div className="space-y-3">
          <p className="text-[13px] leading-7 text-slate-600">
            سيتم إنهاء مكالمة <span className="font-semibold">{endTarget?.organization_name}</span> من المتصل{' '}
            <span className="font-mono" dir="ltr">{endTarget?.caller_number}</span> فوراً.
          </p>
          <AField label="سبب الإنهاء" hint="يُحفظ في سجل التدقيق">
            <AInput value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثال: مشكلة فنية في القناة" />
          </AField>
          {forceError && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-[12px] text-red-700">{forceError}</p>}
        </div>
      </AModal>
    </div>
  );
}

/* ============================== سجل المكالمات ============================== */

export function AdminCalls() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [outcome, setOutcome] = useState('');
  const [page, setPage] = useState(1);

  const { data, isLoading, isError, error, refetch } = useAdmin<{
    calls: { id: string; organization_name: string; agent_name: string; caller_number: string; status: string; outcome: string | null; started_at: string; duration_seconds: number; turn_count: number; barge_in_count: number; source: string; session_id: string | null }[];
    total: number; page: number; limit: number;
  }>('/api/admin/calls', { search, status, outcome, page });

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  return (
    <div>
      <APageHeader
        title="سجل المكالمات — كل الشركات"
        description="سجل مركزي قابل للتصفية والبحث والترقيم. تفاصيل كل مكالمة (الأحداث والمراحل والاستهلاك) عبر مركز المكالمات المباشرة."
        actions={<ABadge tone="slate">{data ? `${fmtNum(data.total)} مكالمة` : '…'}</ABadge>}
      />

      <ACard className="mb-4 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-44 flex-1"><AField label="بحث">
            <div className="relative">
              <AInput value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="رقم المتصل أو الجلسة…" className="ps-9" />
              <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            </div>
          </AField></div>
          <div className="w-36"><AField label="الحالة">
            <ASelect value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">الكل</option><option value="active">نشطة</option><option value="completed">مكتملة</option>
              <option value="transferred">محوّلة</option><option value="abandoned">مهجورة</option><option value="failed">فاشلة</option>
            </ASelect>
          </AField></div>
          <div className="w-36"><AField label="النتيجة">
            <ASelect value={outcome} onChange={(e) => { setOutcome(e.target.value); setPage(1); }}>
              <option value="">الكل</option><option value="resolved">حل ذاتي</option><option value="transferred">تحويل لموظف</option>
              <option value="abandoned">مهجورة</option><option value="failed">فشل</option>
            </ASelect>
          </AField></div>
        </div>
      </ACard>

      <ACard>
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 8 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
        ) : !data || data.calls.length === 0 ? (
          <AEmpty icon={<PhoneCall className="h-8 w-8" />} title="لا توجد مكالمات مطابقة" />
        ) : (
          <>
            <ATable head={['الشركة', 'الوكيل', 'المتصل', 'البداية', 'المدة', 'النتيجة', 'أدوار', 'مقاطعات', 'المصدر']} minWidth={900}>
              {data.calls.map((call) => (
                <tr key={call.id} className="transition hover:bg-slate-50/70">
                  <td className="px-4 py-3 text-[12.5px] font-medium text-slate-800">{call.organization_name}</td>
                  <td className="px-4 py-3 text-[12.5px] text-slate-700">{call.agent_name}</td>
                  <td className="px-4 py-3 font-mono text-[12px] text-slate-600" dir="ltr">{call.caller_number}</td>
                  <td className="px-4 py-3 text-[12px] text-slate-500">{fmtDateTime(call.started_at)}</td>
                  <td className="px-4 py-3 text-center font-mono text-[12.5px] text-slate-700">{fmtDuration(call.duration_seconds)}</td>
                  <td className="px-4 py-3 text-center">
                    <ABadge tone={call.outcome === 'resolved' ? 'emerald' : call.outcome === 'transferred' ? 'teal' : call.outcome === 'failed' ? 'red' : 'slate'}>
                      {call.outcome === 'resolved' ? 'حل ذاتي' : call.outcome === 'transferred' ? 'تحويل' : call.outcome || '—'}
                    </ABadge>
                  </td>
                  <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-500">{call.turn_count ?? '—'}</td>
                  <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-500">{call.barge_in_count || 0}</td>
                  <td className="px-4 py-3 text-center text-[11px] text-slate-500">{call.source === 'browser_test' ? 'اختبار' : 'SIP'}</td>
                </tr>
              ))}
            </ATable>
            <APagination page={data.page} total={data.total} limit={data.limit} onPage={setPage} />
          </>
        )}
      </ACard>
    </div>
  );
}

export { PhoneForwarded, Bot };
