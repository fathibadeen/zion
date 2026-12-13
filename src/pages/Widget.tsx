import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, PhoneCall, Plus, RefreshCw, Copy, Check, MonitorSmartphone } from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Button, Card, CardHeader, Field, Input, Select, Switch, Skeleton } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';

interface WidgetInfo {
  widget: { enabled: boolean; public_token: string; allowed_origins: string[]; assigned_agent_id: string | null; theme: { primary: string; dark: boolean }; embed_snippet: string } | null;
  published_agents: { id: string; name: string; voice_id: string; dialect: string; greeting: string }[];
  note: string;
}

export default function Widget() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [origins, setOrigins] = useState('');
  const [welcome, setWelcome] = useState('');
  const [agentId, setAgentId] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch } = useQuery<WidgetInfo>({
    queryKey: ['widget', activeOrg?.id],
    queryFn: () => api(`/api/widget`, { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg),
  });

  const w = data?.widget;
  const snippet = w ? `<script src="/widget.js" data-token="${w.public_token}" defer></script>` : '';
  const liveUrl = w ? `${window.location.origin}/widget-live.html?token=${w.public_token}` : '';

  const setup = async () => {
    setBusy(true); setFormError(null);
    try {
      const result = await api<{ public_token: string; embed_snippet: string }>('/api/widget', {
        method: 'POST', orgId: activeOrg?.id,
        body: {
          action: 'setup',
          enabled,
          assigned_agent_id: agentId || (w?.assigned_agent_id || data?.published_agents?.[0]?.id) || null,
          allowed_origins: origins ? origins.split(',').map((o) => o.trim()).filter(Boolean) : ['*'],
          welcome_message: welcome || 'مرحباً! اضغط للاتصال بوكيلنا الصوتي.',
        },
      });
      push('تم تهيئة الويدجت — انسخ سطر التضمين إلى موقعك', 'success');
      queryClient.invalidateQueries({ queryKey: ['widget'] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر التهيئة');
    } finally { setBusy(false); }
  };

  if (isError) return <ErrorState message={(error as Error).message} onRetry={refetch} />;

  return (
    <div>
      <PageHeader
        title="Website Call Widget"
        description="ودجت مكالمة يُضمّن في موقعك — مكالمة صوتية مباشرة عبر LiveKit WebRTC بنفس الوكيل المنشور ونفس محرك الصوت."
        actions={<Badge tone={w?.enabled ? 'brand' : 'amber'}>{w ? (w.enabled ? 'مُفعّل' : 'معطّل') : 'غير مُهيّأ'}</Badge>}
      />

      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        <Card>
          <CardHeader
            title="تهيئة الويدجت"
            subtitle="اربطه بوكيل منشور وحدد النطاقات المسموحة — الرمز عام ولا يكشف أسراراً"
            icon={<MonitorSmartphone className="h-5 w-5" />}
            action={w ? <Switch checked={enabled} onChange={setEnabled} /> : undefined}
          />
          {isLoading ? (
            <div className="space-y-3 p-5">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
          ) : (
            <div className="space-y-4 px-5 py-5">
              <Field label="الوكيل المنشور" required error={formError || undefined} hint="فقط الوكلاء بحالة Published يستقبلون مكالمات الويدجت">
                <Select value={agentId || w?.assigned_agent_id || ''} onChange={(e) => setAgentId(e.target.value)}>
                  <option value="">— اختر وكيلاً —</option>
                  {(data?.published_agents || []).map((a) => (
                    <option key={a.id} value={a.id}>{a.name} — {a.voice_id}</option>
                  ))}
                </Select>
              </Field>
              {(data?.published_agents || []).length === 0 ? (
                <p className="rounded-xl border border-amber-500/25 bg-amber-500/[0.05] px-3.5 py-2.5 text-[12px] leading-6 text-amber-200">
                  لا يوجد وكيل منشور بعد — اذهب لصفحة الوكلاء واضغط «نشر» على الوكيل (وليس مجرد تفعيل) حتى يستقبل الويدجت المكالمات. النشر يتحقق من اكتمال الإعداد (الترحيب + الشخصية + الصوت).
                </p>
              ) : (data?.widget?.assigned_agent_id === null || !data?.widget) && (
                <p className="rounded-xl border border-sky-500/25 bg-sky-500/[0.05] px-3.5 py-2.5 text-[12px] leading-6 text-sky-200">
                  يوجد {(data?.published_agents || []).length} وكيل منشور — اختر واحداً أعلاه واضغط «تهيئة» ليرتبط به الويدجت تلقائياً.
                </p>
              )}
              <Field label="النطاقات المسموحة" hint="مفصولة بفواصل — أو * للسماح للجميع">
                <Input dir="ltr" value={origins || (w?.allowed_origins || ['*']).join(', ')} onChange={(e) => setOrigins(e.target.value)} placeholder="https://company.sa" />
              </Field>
              <Field label="رسالة الترحيب في الويدجت">
                <Input value={welcome || 'مرحباً! اضغط للاتصال بوكيلنا الصوتي.'} onChange={(e) => setWelcome(e.target.value)} />
              </Field>
              <Button loading={busy} icon={<RefreshCw className="h-4 w-4" />} onClick={setup}>
                {w ? 'تحديث الإعدادات' : 'تهيئة الويدجت'}
              </Button>
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title="سطر التضمين" subtitle="انسخه قبل وسم </body> في موقعك" icon={<Copy className="h-5 w-5" />} />
            <div className="px-5 py-4">
              {w ? (
                <>
                  <div className="flex items-center gap-2 rounded-xl border border-line bg-ink-950/60 p-3.5">
                    <code dir="ltr" className="flex-1 break-all font-mono text-[11.5px] text-glow-300">{snippet}</code>
                    <Button variant="ghost" size="sm" icon={copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                      onClick={() => { navigator.clipboard?.writeText(snippet); setCopied(true); setTimeout(() => setCopied(false), 2000); push('تم نسخ سطر التضمين', 'success'); }} />
                  </div>
                  <div className="mt-3 rounded-xl border border-glow-500/25 bg-glow-500/[0.06] p-3.5">
                    <p className="text-[12.5px] font-semibold text-text-main">رابط المكالمة الحيّة (قابل للمشاركة)</p>
                    <p className="mt-1 text-[11px] leading-6 text-text-secondary">افتح هذا الرابط من أي مكان — جوال أو متصفح — لتتحدث مع الوكيل مباشرة بلا تضمين في موقع.</p>
                    <div className="mt-2 flex items-center gap-2 rounded-lg border border-line bg-ink-950/60 p-2.5">
                      <code dir="ltr" className="flex-1 break-all font-mono text-[11px] text-glow-300">{liveUrl}</code>
                      <Button variant="ghost" size="sm" icon={<Copy className="h-4 w-4" />}
                        onClick={() => { navigator.clipboard?.writeText(liveUrl); push('تم نسخ رابط المكالمة الحيّة', 'success'); }} />
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => window.open(liveUrl, '_blank')}>فتح المعاينة الحيّة</Button>
                      <Button size="sm" variant="ghost" onClick={() => {
                        const share = navigator.share;
                        if (share) share.call(navigator, { title: 'زيون — مكالمة صوتية', url: liveUrl }).catch(() => {});
                        else { navigator.clipboard?.writeText(liveUrl); push('نُسخ الرابط', 'success'); }
                      }}>مشاركة</Button>
                    </div>
                  </div>
                  <div className="mt-3 space-y-1.5 text-[11.5px] text-text-secondary">
                    <p>· الميكروفون يُبث مباشرة عبر LiveKit WebRTC (بلا تعرّف كلام في المتصفح)</p>
                    <p>· الردود تُولّد من محرك زيون بالصوت المُعدّ وتُبث في الغرفة نفسها</p>
                    <p>· المكالمات تُسجّل في لوحة مكالمات شركتك كمصدر «website_widget»</p>
                  </div>
                </>
              ) : (
                <p className="py-6 text-center text-[12.5px] text-text-secondary">هيّئ الويدجت أولاً للحصول على سطر التضمين</p>
              )}
            </div>
          </Card>

          <Card className="p-5">
            <p className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-text-main"><Globe className="h-4 w-4 text-brand-400" />كيف يعمل</p>
            <div className="space-y-2 text-[12px] leading-6 text-text-muted">
              <p>1. زائر موقعك يضغط زر المكالمة → ينضم إلى غرفة LiveKit WebRTC مع الوكيل</p>
              <p>2. صوته يصل إلى الخادم ويُحوّل نصاً (Deepgram) ثم يُعالج: نية ← رد LLM ← تقسيم جمل</p>
              <p>3. الصوت يُولّد من المزود المُعدّ (Groq Orpheus) ويُبث في الغرفة نفسها</p>
              <p>4. المقاطعة مدعومة: كلام الزائر أثناء رد الوكيل يوقف الصوت ويلغي الجمل المعلقة</p>
            </div>
          </Card>
        </div>
      </div>

      {/* معاينة حية للويدجت — نفس السكربت الذي يُضمّن في مواقع العملاء */}
      <Card className="mt-4">
        <CardHeader title="معاينة حية" subtitle="هذه معاينة فعلية للويدجت بنفس سطر التضمين — جرّبها الآن" icon={<PhoneCall className="h-5 w-5" />} />
        <div className="px-5 py-5">
          {w ? (
            <div className="relative min-h-[420px] overflow-hidden rounded-2xl border border-line/70 bg-ink-950/60">
              <div className="grid-lines absolute inset-0 opacity-40" />
              <div className="relative flex min-h-[420px] items-center justify-center p-6">
                <WidgetPreviewFrame token={w.public_token} agentName={(data?.published_agents || []).find((a) => a.id === (agentId || w.assigned_agent_id))?.name} />
              </div>
            </div>
          ) : (
            <p className="py-8 text-center text-[12.5px] text-text-secondary">هيّئ الويدجت أولاً لتظهر المعاينة الحية</p>
          )}
        </div>
      </Card>
    </div>
  );
}

/* إطار معاينة يحمّل public/widget.js داخل iframe معزول بنفس طريقة موقع العميل */
function WidgetPreviewFrame({ token, agentName }: { token: string; agentName?: string }) {
  const [iframeKey, setIframeKey] = useState(0);
  return (
    <div className="w-full">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-[12px] text-text-secondary">معاينة كما ستظهر في موقعك {agentName ? `— الوكيل: ${agentName}` : ''}</p>
        <Button variant="ghost" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => setIframeKey((k) => k + 1)}>تحديث</Button>
      </div>
      <iframe
        key={iframeKey}
        title="Zion Widget Preview"
        srcDoc={`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><style>body{margin:0;background:#0A1120;font-family:system-ui;min-height:420px;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:12px}</style></head><body>موقعك هنا<script src="/widget.js" data-token="${token}" defer></script></body></html>`}
        className="h-[420px] w-full rounded-xl border border-line"
        sandbox="allow-scripts allow-same-origin"
      />
    </div>
  );
}
