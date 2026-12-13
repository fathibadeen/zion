import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Activity, Coins, FileText, PhoneCall, Volume2, X } from 'lucide-react';
import { useCallDetail } from '../../hooks/queries';
import { useOrg } from '../../contexts/OrgContext';
import { Badge, Skeleton, Tabs } from '../ui';
import { CallStatusBadge, OutcomeBadge, SpeakerBadge } from '../bits';
import { fmtCost, fmtDateTime, fmtDuration, fmtNum } from '../../lib/format';
import { shortId } from '../../lib/utils';

type DrawerTab = 'transcript' | 'events' | 'recording' | 'usage';

export default function CallDetailDrawer({ callId, onClose }: { callId: string | null; onClose: () => void }) {
  const [tab, setTab] = useState<DrawerTab>('transcript');
  const { activeOrg } = useOrg();
  const { data, isLoading } = useCallDetail(activeOrg?.id, callId);
  const call = data?.call;

  return (
    <AnimatePresence>
      {callId && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-40 bg-ink-950/70 backdrop-blur-sm"
            onClick={onClose}
          />
          <motion.aside
            initial={{ x: '-100%' }}
            animate={{ x: 0 }}
            exit={{ x: '-100%' }}
            transition={{ type: 'spring', damping: 30, stiffness: 300 }}
            className="fixed inset-y-0 end-0 z-50 flex w-full max-w-[520px] flex-col border-s border-white/10 bg-ink-900"
          >
            <div className="flex items-start justify-between gap-3 border-b border-line/70 px-5 py-4">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-[15px] font-semibold text-text-main">تفاصيل المكالمة</h3>
                  {call && <CallStatusBadge status={call.status} />}
                </div>
                {call && (
                  <p className="mt-1 text-[11.5px] text-text-secondary">
                    <span className="font-mono" dir="ltr">{call.caller_number}</span> · {fmtDateTime(call.started_at)} · {fmtDuration(call.duration_seconds)}
                    {call.transferred_to ? ` · حُوّلت إلى ${call.transferred_to}` : ''}
                  </p>
                )}
              </div>
              <button onClick={onClose} className="rounded-lg p-1.5 text-text-muted transition hover:bg-white/5 hover:text-text-main">
                <X className="h-5 w-5" />
              </button>
            </div>

            {isLoading || !data ? (
              <div className="space-y-3 p-5">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
            ) : (
              <>
                {/* ملخص جودة المكالمة — من أحداث المحرك */}
                <div className="border-b border-line/70 px-5 py-3">
                  {(() => {
                    const booking = data.events.find((e) => e.event_type === 'booking.saved');
                    const callback = data.events.find((e) => e.event_type === 'callback.saved');
                    const emptyReplies = data.events.filter((e) => e.event_type === 'response.empty').length;
                    const lowConfidence = data.events.filter((e) => e.event_type === 'stt.low_confidence').length;
                    const bookingPayload = (booking?.payload || {}) as Record<string, unknown>;
                    const callbackPayload = (callback?.payload || {}) as Record<string, unknown>;
                    const causeLabels: Record<string, string> = {
                      livekit_disconnected: 'انقطاع المتصل',
                      agent_failed: 'فشل الوكيل',
                      caller: 'أنهى المتصل',
                      website_widget: 'أُنهيت من الويدجت',
                      stale_no_participant: 'مغلقة تلقائياً',
                    };
                    const cause = data.call.hangup_cause ? (causeLabels[data.call.hangup_cause] || data.call.hangup_cause) : '—';
                    return (
                      <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                        {[
                          { label: 'سبب الإنهاء', value: cause, tone: 'text-text-main' },
                          { label: 'ردود فارغة', value: String(emptyReplies), tone: emptyReplies ? 'text-amber-300' : 'text-text-main' },
                          {
                            label: 'حجز مسجل',
                            value: bookingPayload.code ? String(bookingPayload.code) : '—',
                            tone: bookingPayload.code ? 'text-brand-300' : 'text-text-muted',
                          },
                          {
                            label: 'طلب تواصل',
                            value: callbackPayload.phone ? String(callbackPayload.phone) : '—',
                            tone: callbackPayload.phone ? 'text-glow-300' : 'text-text-muted',
                          },
                        ].map((item) => (
                          <div key={item.label} className="rounded-lg border border-line/60 bg-ink-850/50 px-2.5 py-2">
                            <p className="text-[10px] text-text-secondary">{item.label}</p>
                            <p className={`mt-0.5 font-mono text-[12px] ${item.tone}`} dir="auto">{item.value}</p>
                          </div>
                        ))}
                        {lowConfidence > 0 && (
                          <p className="col-span-2 text-[10.5px] text-amber-300/80 sm:col-span-4">
                            {lowConfidence} مرة لم يُسمع كلام المتصل بوضوح وطُلب التكرار.
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
                <div className="border-b border-line/70 px-5 py-3">
                  <Tabs<DrawerTab>
                    tabs={[
                      { id: 'transcript', label: 'التفريغ النصي', icon: <FileText className="h-3.5 w-3.5" /> },
                      { id: 'events', label: 'الأحداث', icon: <Activity className="h-3.5 w-3.5" /> },
                      { id: 'recording', label: 'التسجيل', icon: <Volume2 className="h-3.5 w-3.5" /> },
                      { id: 'usage', label: 'الاستهلاك', icon: <Coins className="h-3.5 w-3.5" /> },
                    ]}
                    active={tab}
                    onChange={setTab}
                  />
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-4">
                  {tab === 'transcript' && (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between text-[11px] text-text-secondary">
                        <span>{fmtNum(data.transcripts.length)} مقطع في المحادثة</span>
                        <span>الوكيل: {data.agent?.name || '—'}</span>
                      </div>
                      {data.transcripts.map((t) => (
                        <div key={t.id} className="flex gap-3">
                          <div className="w-16 shrink-0 pt-1 font-mono text-[10px] text-text-secondary">{fmtDuration(t.starts_at || 0)}</div>
                          <div className="min-w-0 flex-1">
                            <div className="mb-1 flex items-center gap-2">
                              <SpeakerBadge speaker={t.speaker} />
                              {t.speaker === 'caller' && t.confidence != null && (
                                <span className="font-mono text-[10px] text-text-secondary">ثقة {(t.confidence * 100).toFixed(0)}%</span>
                              )}
                            </div>
                            <p className={
                              'rounded-xl border px-3.5 py-2.5 text-[13px] leading-7 ' +
                              (t.speaker === 'agent'
                                ? 'border-brand-500/15 bg-brand-500/[0.05] text-text-main'
                                : t.speaker === 'caller'
                                ? 'border-line/70 bg-ink-850/60 text-text-main'
                                : 'border-line/70 bg-secondary/40 text-[12px] text-text-muted')
                            }>
                              {t.content}
                            </p>
                          </div>
                        </div>
                      ))}
                      {data.transcripts.length === 0 && <p className="py-8 text-center text-[12px] text-text-secondary">لا يوجد تفريغ نصي</p>}
                    </div>
                  )}

                  {tab === 'events' && (
                    <div className="space-y-2">
                      {data.events.map((event) => (
                        <div key={event.id} className="rounded-xl border border-line/60 bg-ink-850/50 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[11px] text-glow-300" dir="ltr">{event.event_type}</span>
                            <span className="font-mono text-[10px] text-text-secondary">#{event.sequence}</span>
                          </div>
                          {event.payload && Object.keys(event.payload).length > 0 && (
                            <pre dir="ltr" className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-ink-950/70 p-2 font-mono text-[10px] leading-5 text-text-muted">
                              {JSON.stringify(event.payload, null, 1)}
                            </pre>
                          )}
                        </div>
                      ))}
                      {data.events.length === 0 && <p className="py-8 text-center text-[12px] text-text-secondary">لا توجد أحداث</p>}
                    </div>
                  )}

                  {tab === 'recording' && (
                    <div className="space-y-4">
                      {data.recordings.length === 0 ? (
                        <div className="flex flex-col items-center gap-3 py-10 text-center">
                          <PhoneCall className="h-8 w-8 text-text-secondary" />
                          <p className="text-[13px] text-text-secondary">لا يوجد تسجيل لهذه المكالمة</p>
                          <p className="max-w-xs text-[11.5px] leading-5 text-text-secondary">التسجيلات تُحفظ في تخزين كائني متوافق S3 عند تفعيل التخزين</p>
                        </div>
                      ) : (
                        data.recordings.map((rec) => {
                          const wave = Array.isArray(rec.waveform) ? (rec.waveform as number[]) : Array.from({ length: 40 }, (_, i) => 18 + ((i * 29) % 55));
                          return (
                            <div key={rec.id} className="rounded-xl border border-line/70 bg-ink-850/50 p-4">
                              <div className="mb-3 flex items-center justify-between">
                                <div className="flex items-center gap-2 text-[12px] text-text-muted">
                                  <Volume2 className="h-4 w-4 text-brand-400" />
                                  تسجيل المكالمة — {rec.format.toUpperCase()} {rec.sample_rate / 1000}kHz
                                </div>
                                <Badge tone="slate">{fmtDuration(rec.duration_seconds || 0)}</Badge>
                              </div>
                              <div dir="ltr" className="flex h-12 items-center gap-[2px]">
                                {wave.map((v, i) => (
                                  <span key={i} className="w-[3px] rounded-full bg-gradient-to-t from-brand-600/60 to-glow-400/80" style={{ height: `${Math.max(6, v)}%` }} />
                                ))}
                              </div>
                              <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] text-text-secondary">
                                <div className="rounded-lg bg-ink-900/60 px-3 py-2">
                                  <span className="block text-text-secondary">الحجم</span>
                                  <span className="font-mono text-text-main">{((rec.file_size_bytes || 0) / 1024 / 1024).toFixed(2)} MB</span>
                                </div>
                                <div className="rounded-lg bg-ink-900/60 px-3 py-2">
                                  <span className="block text-text-secondary">المسار (S3)</span>
                                  <span className="block truncate font-mono text-[10px] text-text-muted" dir="ltr">{rec.storage_path}</span>
                                </div>
                              </div>
                              <p className="mt-3 rounded-lg border border-line/60 bg-secondary/40 p-2.5 text-[10.5px] leading-5 text-text-secondary">
                                التسجيلات تُقرأ من التخزين الكائني (bucket: {rec.bucket || 'sawti-recordings'}) — التشغيل داخل المنصة متاح بعد ربط الـ bucket بمفتاحات الوصول.
                              </p>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}

                  {tab === 'usage' && (
                    <div className="space-y-3">
                      {(() => {
                        const totals = data.usage.reduce((acc, u) => {
                          acc[u.usage_type] = (acc[u.usage_type] || 0) + u.quantity;
                          acc.cost += u.estimated_cost || 0;
                          return acc;
                        }, {} as Record<string, number>);
                        const rows = [
                          { label: 'دقائق STT', value: (totals.stt_minutes || 0).toFixed(2) },
                          { label: 'أحرف TTS', value: fmtNum(totals.tts_characters || 0) },
                          { label: 'توكن LLM', value: fmtNum(totals.llm_tokens || 0) },
                          { label: 'دقائق اتصال', value: (totals.telephony_minutes || 0).toFixed(1) },
                        ];
                        return (
                          <>
                            <div className="grid grid-cols-2 gap-2">
                              {rows.map((r) => (
                                <div key={r.label} className="rounded-xl border border-line/70 bg-ink-850/50 p-3 text-center">
                                  <p className="text-[10.5px] text-text-secondary">{r.label}</p>
                                  <p className="mt-0.5 font-mono text-[15px] text-text-main">{r.value}</p>
                                </div>
                              ))}
                            </div>
                            <div className="flex items-center justify-between rounded-xl border border-brand-500/20 bg-brand-500/[0.06] px-4 py-3">
                              <span className="text-[12.5px] text-brand-200">إجمالي التكلفة التقديرية</span>
                              <span className="font-mono text-brand-300">{fmtCost(totals.cost || 0)}</span>
                            </div>
                            <div className="space-y-1.5">
                              {data.usage.map((u) => (
                                <div key={u.id} className="flex items-center justify-between rounded-lg bg-ink-850/40 px-3 py-2 text-[11.5px]">
                                  <span className="font-mono text-text-secondary" dir="ltr">{u.provider}</span>
                                  <span className="text-text-muted">{u.usage_type}</span>
                                  <span className="font-mono text-text-main">{u.quantity.toFixed(1)} {u.unit}</span>
                                  <span className="font-mono text-brand-300/80">{fmtCost(u.estimated_cost)}</span>
                                </div>
                              ))}
                            </div>
                          </>
                        );
                      })()}
                    </div>
                  )}
                </div>

                <div className="border-t border-line/70 px-5 py-3 text-[10.5px] text-text-secondary">
                  معرّف الجلسة: <span className="font-mono" dir="ltr">{shortId(data.call.session_id)}</span> · المصدر:{' '}
                  {data.call.source === 'browser_test' ? 'اختبار متصفح' : data.call.source === 'website_widget' ? 'ويدجت الموقع' : 'SIP'} · النتيجة: <OutcomeBadge outcome={data.call.outcome} />
                </div>
              </>
            )}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
