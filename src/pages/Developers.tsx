import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell, BookOpen, Check, Code2, Copy, FileJson, KeyRound, Plug, Plus, Search, Server,
  Terminal, Trash2, Webhook, Zap,
} from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Button, Card, CardHeader, Input, Modal, Select, Skeleton, Switch, Tabs } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';
import { cn } from '../lib/utils';
import { fmtDateTime } from '../lib/format';

/* ============== بيانات التوثيق — مسارات موجودة فعلياً فقط ============== */

const LANG_TABS = ['curl', 'javascript', 'python'] as const;
type Lang = (typeof LANG_TABS)[number];

interface DocSection {
  id: string;
  title: string;
  desc: string;
  endpoints: {
    method: string;
    path: string;
    summary: string;
    auth: 'session' | 'api-key' | 'public';
    params?: string[];
    body?: string;
    response: string;
  }[];
  notes?: string[];
}

const DOCS: DocSection[] = [
  {
    id: 'overview',
    title: 'Overview',
    desc: 'بوابة زيون للمطورين — وكلاء صوتيون ومحادثات ذكية عبر REST API وWebhooks.',
    endpoints: [],
    notes: [
      'المصادقة: توكن جلسة Supabase (Bearer) لمسارات لوحة الشركة، أو API Key (X-Api-Key) للتكاملات.',
      'عزل البيانات: كل مسار يتحقق من عضوية الشركة — لا يمكن الوصول لبيانات شركة أخرى.',
      'الوضع الحالي: المحرك متصل فعلياً بـ Groq (LLM + Whisper STT + Orpheus TTS).',
      'مكالمات المتصفح/الويدجت تستخدم STT في المتصفح ثم معالجة الخادم — لا بث TTS حقيقي (ملف كامل لكل جملة).',
    ],
  },
  {
    id: 'authentication',
    title: 'Authentication',
    desc: 'طريقتان: توكن الجلسة للمسارات التفاعلية، وAPI Keys للتكامل الخادم-إلى-خادم.',
    endpoints: [
      {
        method: 'POST', path: '/api/me', summary: 'إنشاء حساب شركة (بعد تسجيل المصادقة)', auth: 'session',
        body: '{ "organization_name": "شركتي", "business_type": "clinic" }',
        response: '{ "organization": { "id": "uuid", "name": "شركتي", "slug": "..." } }',
      },
    ],
    notes: [
      'API Key يُرسل عبر الترويسة: X-Api-Key: sk_sawti_…',
      'المفتاح يُعرض مرة واحدة عند الإنشاء — نخزن بصمة SHA-256 فقط.',
    ],
  },
  {
    id: 'agents',
    title: 'إدارة الوكلاء',
    desc: 'إنشاء وتعديل ونشر الوكلاء وإصداراتهم.',
    endpoints: [
      { method: 'GET', path: '/api/agents?organization_id=…', summary: 'قائمة الوكلاء مع إحصاءاتهم', auth: 'session', response: '{ "agents": [...], "available_voices": [...] }' },
      { method: 'POST', path: '/api/agents', summary: 'إنشاء وكيل مع معرفته', auth: 'session',
        body: '{ "organization_id": "…", "name": "سارة", "greeting": "هلا وغلا", "voice_id": "lulwa", "dialect": "saudi", "knowledge": { "profile": {...}, "faqs": [...] } }',
        response: '{ "id": "uuid", "status": "draft" }' },
      { method: 'PUT', path: '/api/agents', summary: 'تعديل وكيل', auth: 'session', body: '{ "id": "…", "organization_id": "…", "greeting": "…" }', response: '{ "id": "…", "status": "…" }' },
      { method: 'POST', path: '/api/agent-versions', summary: 'نشر إصدار / تراجع / تغيير حالة', auth: 'session',
        body: '{ "organization_id": "…", "agent_id": "…", "action": "publish" }', response: '{ "ok": true, "version": { "version_number": 1 } }' },
      { method: 'GET', path: '/api/agent-versions?agent_id=…', summary: 'سجل الإصدارات', auth: 'session', response: '{ "versions": [...], "current_version": {...} }' },
    ],
    notes: ['دورة الحياة: draft → published → paused (+ configuration_required/error)', 'النشر يتحقق من الترحيب والشخصية والصوت.'],
  },
  {
    id: 'calls',
    title: 'المكالمات',
    desc: 'بدء جلسة، دورة محادثة، إنهاء، تحويل لموظف.',
    endpoints: [
      { method: 'POST', path: '/api/engine/session', summary: 'بدء جلسة مكالمة', auth: 'session', body: '{ "organization_id": "…", "agent_id": "…" }', response: '{ "call_id": "uuid", "greeting": "…", "chunks": [...] }' },
      { method: 'POST', path: '/api/engine/turn', summary: 'دورة محادثة (STT→LLM→TTS)', auth: 'session', body: '{ "organization_id": "…", "call_id": "…", "utterance": "أبغى موعد", "interrupted": false }', response: '{ "reply": "…", "chunks": [...], "intent": "booking", "provider_status": {...} }' },
      { method: 'POST', path: '/api/engine/transfer', summary: 'تحويل لموظف (ARI)', auth: 'session', body: '{ "organization_id": "…", "call_id": "…", "destination_id": "…" }', response: '{ "connected": true, "mode": "simulated" }' },
      { method: 'POST', path: '/api/engine/end', summary: 'إنهاء الجلسة', auth: 'session', body: '{ "organization_id": "…", "call_id": "…", "outcome": "resolved" }', response: '{ "status": "completed", "duration_seconds": 45 }' },
      { method: 'GET', path: '/api/calls?organization_id=…', summary: 'سجل المكالمات بفلاتر', auth: 'session', response: '{ "calls": [...], "total": 120 }' },
      { method: 'GET', path: '/api/calls?id=…', summary: 'تفاصيل مكالمة (تفريغ/أحداث/استهلاك)', auth: 'session', response: '{ "call": {...}, "transcripts": [...], "events": [...] }' },
    ],
  },
  {
    id: 'numbers',
    title: 'الأرقام وSIP',
    desc: 'إدارة أرقام الهاتف وخطوط SIP واختبار الاتصال.',
    endpoints: [
      { method: 'GET', path: '/api/phone-numbers?organization_id=…', summary: 'الأرقام + خط SIP + آخر اختبار', auth: 'session', response: '{ "numbers": [...], "trunk": {...} }' },
      { method: 'POST', path: '/api/phone-numbers', summary: 'إضافة رقم أو اختبار اتصال', auth: 'session', body: '{ "organization_id": "…", "action": "test", "id": "…" }', response: '{ "ok": true, "test": { "status": "partial" } }' },
      { method: 'PUT', path: '/api/phone-numbers', summary: 'ربط رقم بوكيل منشور', auth: 'session', body: '{ "id": "…", "organization_id": "…", "assigned_agent_id": "…" }', response: '{ "id": "…" }' },
    ],
  },
  {
    id: 'whatsapp',
    title: 'WhatsApp',
    desc: 'قنوات WhatsApp Business (Cloud API) والمحادثات.',
    endpoints: [
      { method: 'POST', path: '/api/whatsapp/channels', summary: 'ربط قناة (يُشفّر التوكن)', auth: 'session', body: '{ "organization_id": "…", "name": "…", "whatsapp_number": "9665…", "phone_number_id": "…", "access_token": "…" }', response: '{ "id": "…", "verify_token": "…" }' },
      { method: 'POST', path: '/api/whatsapp/conversations', summary: 'إرسال/حالات المحادثات', auth: 'session', body: '{ "organization_id": "…", "id": "…", "action": "send_message", "text": "…" }', response: '{ "ok": true }' },
      { method: 'GET', path: '/api/whatsapp/analytics?organization_id=…', summary: 'تحليلات واتساب', auth: 'session', response: '{ "total_conversations": 12, "incoming_messages": 40 }' },
    ],
    notes: ['Webhook: GET /api/whatsapp/webhook للتحقق (hub.challenge) و POST لاستقبال الرسائل (Idempotency + توقيع HMAC عند توفر App Secret).'],
  },
  {
    id: 'widget',
    title: 'Website Widget',
    desc: 'ويدجت مكالمة من الموقع — بدون مصادقة (رمز عام).',
    endpoints: [
      { method: 'GET', path: '/api/widget/public?token=…', summary: 'إعدادات الويدجت والوكيل', auth: 'public', response: '{ "agent": { "name": "…" }, "engine": { "stt": "browser" } }' },
      { method: 'POST', path: '/api/widget/public', summary: 'بدء/دورة/إنهاء مكالمة ويدجت', auth: 'public', body: '{ "token": "…", "action": "start" }', response: '{ "call_id": "…", "greeting": "…" }' },
    ],
    notes: ['التضمين: <script src="/widget.js" data-token="…" defer></script>'],
  },
  {
    id: 'voices',
    title: 'توليد الصوت',
    desc: 'معاينة/توليد صوت الوكيل من المزود المُعدّ (Groq Orpheus).',
    endpoints: [
      { method: 'POST', path: '/api/voices', summary: 'توليد صوت بجملة ≤200 حرف', auth: 'session', body: '{ "organization_id": "…", "text": "…", "voice_id": "lulwa" }', response: '{ "audio_base64": "…", "format": "wav", "voice": "lulwa" }' },
    ],
    notes: ['الوضع الفعلي: المزود يعيد ملفاً كاملاً لكل جملة — لا بث TTS حقيقي في هذا الإصدار.'],
  },
  {
    id: 'usage',
    title: 'الاستهلاك والفواتير',
    desc: 'Usage Ledger بأسعار مُدارة + ملخص الاستهلاك.',
    endpoints: [
      { method: 'GET', path: '/api/usage-ledger?organization_id=…&days=30', summary: 'دفتر الاستهلاك', auth: 'session', response: '{ "entries": [...], "summary": { "provider_cost": 66.03 } }' },
      { method: 'GET', path: '/api/usage?organization_id=…', summary: 'ملخص الاستهلاك', auth: 'session', response: '{ "records": [...], "summary": {...} }' },
    ],
  },
  {
    id: 'webhooks',
    title: 'Webhooks',
    desc: 'استقبال أحداث المكالمات والرسائل — تحقق توقيع + Idempotency.',
    endpoints: [
      { method: 'GET', path: '/api/whatsapp/webhook', summary: 'Webhook Verification (Meta)', auth: 'public', response: 'hub.challenge echo' },
      { method: 'POST', path: '/api/whatsapp/webhook', summary: 'استقبال أحداث واتساب', auth: 'public', body: '{ "entry": [ { "changes": [...] } ] }', response: '{ "ok": true, "queued": true }' },
    ],
    notes: [
      'التوقيع: X-Hub-Signature-256 (HMAC-SHA256) يُتحقق عند تكوين App Secret.',
      'Idempotency: معرّف الرسالة من المزود يمنع المعالجة المكررة.',
      'أحداث المكالمات تُسجّل في call_events (بلا Webhook صادر في هذا الإصدار).',
    ],
  },
  {
    id: 'errors',
    title: 'الأخطاء والاستجابات',
    desc: 'صيغة الأخطاء الموحدة.',
    endpoints: [],
    notes: [
      'النجاح: 200/201 مع JSON للمورد.',
      'الخطأ: { "error": "رسالة عربية واضحة", "code": "MFA_REQUIRED" (اختياري) }',
      'الرموز الشائعة: 400 (معطيات)، 401 (جلسة)، 403 (صلاحية/عزل شركة)، 404، 409 (تعارض)، 429 (حد معدل)، 502 (مزود).',
    ],
  },
];

function codeFor(lang: Lang, method: string, path: string, body?: string): string {
  const base = 'https://your-domain.com';
  if (lang === 'curl') {
    return `curl -X ${method} "${base}${path}" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Api-Key: $SAWTI_API_KEY" \\\n${body ? `  -d '${body.replace(/\n/g, ' ')}'` : ''}`.trim();
  }
  if (lang === 'javascript') {
    return `const res = await fetch("${base}${path}", {\n  method: "${method}",\n  headers: {\n    "Content-Type": "application/json",\n    "X-Api-Key": process.env.SAWTI_API_KEY,\n  },${body ? `\n  body: JSON.stringify(${body}),` : ''}\n});\nconst data = await res.json();\nconsole.log(data);`;
  }
  return `import requests\n\nres = requests.${method.toLowerCase()}(\n    "${base}${path}",\n    headers={"X-Api-Key": os.environ["SAWTI_API_KEY"], "Content-Type": "application/json"},${body ? `\n    json=${body.replace(/"(\w+)":/g, '"$1":')},` : ''}\n)\nprint(res.json())`;
}

function CopyBlock({ code, label }: { code: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative rounded-xl border border-line bg-ink-950/70">
      {label && <p className="border-b border-line/70 px-4 py-2 font-mono text-[10.5px] text-glow-300" dir="ltr">{label}</p>}
      <button onClick={() => { navigator.clipboard?.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
        className="absolute end-2 top-2 rounded-lg border border-line p-1.5 text-text-muted transition hover:text-brand-300">
        {copied ? <Check className="h-3.5 w-3.5 text-brand-400" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
      <pre dir="ltr" className="overflow-x-auto p-4 pt-8 font-mono text-[11px] leading-6 text-text-main">{code}</pre>
    </div>
  );
}

type MainTab = 'docs' | 'keys' | 'logs';

export default function Developers() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<MainTab>('docs');
  const [search, setSearch] = useState('');
  const [lang, setLang] = useState<Lang>('curl');
  const [docSection, setDocSection] = useState<string>('overview');
  const [keyModal, setKeyModal] = useState(false);
  const [keyForm, setKeyForm] = useState({ name: '', scopes: 'calls:read, agents:read', rate_limit_per_min: '60' });
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const keys = useQuery<{ keys: { id: string; name: string; key_preview: string; organization_name: string; scopes: string[]; rate_limit_per_min: number; status: string; request_count: number; last_used_at: string | null; created_at: string }[]; total: number; note: string }>({
    queryKey: ['dev-keys', activeOrg?.id],
    queryFn: () => api('/api/admin/integrations', { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg),
  });

  const logs = useQuery<{ logs: { id: string; key_name: string; organization_name: string; endpoint: string; method: string; status_code: number; duration_ms: number; ok: boolean; created_at: string }[] }>({
    queryKey: ['dev-logs', activeOrg?.id],
    queryFn: () => api('/api/admin/integrations', { orgId: activeOrg?.id, method: 'GET', path: `/api/admin/integrations?logs=1&organization_id=${activeOrg?.id}` } as never),
    enabled: Boolean(activeOrg) && tab === 'logs',
  });

  const filtered = useMemo(() => {
    if (!search.trim()) return DOCS;
    const q = search.toLowerCase();
    return DOCS.map((d) => ({
      ...d,
      endpoints: d.endpoints.filter((e) => `${e.path} ${e.summary} ${e.method}`.toLowerCase().includes(q)),
    })).filter((d) => d.endpoints.length > 0 || d.title.toLowerCase().includes(q) || (d.desc || '').toLowerCase().includes(q));
  }, [search]);

  const current = DOCS.find((d) => d.id === docSection) || DOCS[0];

  const createKey = async () => {
    setBusy(true); setFormError(null);
    try {
      const result = await api<{ secret: string }>('/api/admin/integrations', {
        method: 'POST',
        body: {
          name: keyForm.name,
          organization_id: activeOrg?.id,
          rate_limit_per_min: Number(keyForm.rate_limit_per_min),
          scopes: keyForm.scopes.split(',').map((s) => s.trim()).filter(Boolean),
        },
      });
      setCreatedSecret(result.secret);
      push('تم إنشاء المفتاح — انسخه الآن فلن يظهر مجدداً', 'success');
      queryClient.invalidateQueries({ queryKey: ['dev-keys'] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الإنشاء');
    } finally { setBusy(false); }
  };

  const revoke = async (id: string, action: 'revoke' | 'restore') => {
    try {
      await api('/api/admin/integrations', { method: 'POST', body: { id, action } });
      push(action === 'revoke' ? 'تم إبطال المفتاح' : 'تمت الاستعادة', 'success');
      queryClient.invalidateQueries({ queryKey: ['dev-keys'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التنفيذ', 'error');
    }
  };

  return (
    <div>
      <PageHeader
        title="بوابة المطورين"
        description="توثيق واجهات API الموجودة فعلياً + إدارة مفاتيح API + سجلات الطلبات."
        actions={<Badge tone="brand"><Code2 className="h-3 w-3" />Developers</Badge>}
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs<MainTab>
          tabs={[
            { id: 'docs', label: 'التوثيق', icon: <BookOpen className="h-3.5 w-3.5" /> },
            { id: 'keys', label: 'API Keys', icon: <KeyRound className="h-3.5 w-3.5" /> },
            { id: 'logs', label: 'API Logs', icon: <Terminal className="h-3.5 w-3.5" /> },
          ]}
          active={tab}
          onChange={setTab}
        />
        {tab === 'docs' && (
          <div className="relative min-w-56 flex-1">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ابحث في المسارات والتوثيق…" className="ps-9" />
            <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
          </div>
        )}
      </div>

      {tab === 'docs' && (
        <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
          <Card className="h-fit p-3 lg:sticky lg:top-24">
            <p className="mb-2 px-2 text-[11px] font-medium text-text-secondary">الأقسام</p>
            <div className="space-y-0.5">
              {filtered.map((d) => (
                <button key={d.id} onClick={() => setDocSection(d.id)}
                  className={cn('flex w-full items-center gap-2 rounded-xl px-3 py-2 text-start text-[12.5px] transition',
                    docSection === d.id ? 'bg-brand-500/10 text-brand-300' : 'text-text-muted hover:bg-secondary/50')}>
                  {d.title}
                  <span className="ms-auto font-mono text-[9.5px] text-text-secondary">{d.endpoints.length}</span>
                </button>
              ))}
            </div>
          </Card>

          <div className="space-y-4">
            <Card>
              <CardHeader title={current.title} subtitle={current.desc}
                icon={current.id === 'webhooks' ? <Webhook className="h-5 w-5" /> : current.id === 'overview' ? <Zap className="h-5 w-5" /> : <BookOpen className="h-5 w-5" />} />
              {current.notes && (
                <div className="space-y-2 px-5 py-4">
                  {current.notes.map((n, i) => (
                    <p key={i} className="flex items-start gap-2 rounded-xl border border-line/60 bg-secondary/40 px-3.5 py-2.5 text-[12px] leading-6 text-text-muted">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-400" />{n}
                    </p>
                  ))}
                </div>
              )}
            </Card>

            {current.endpoints.map((e) => (
              <Card key={e.path + e.method} className="p-4">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <Badge tone={e.method === 'GET' ? 'teal' : e.method === 'POST' ? 'brand' : e.method === 'PUT' ? 'amber' : 'red'}>{e.method}</Badge>
                  <code dir="ltr" className="font-mono text-[12.5px] text-text-main">{e.path}</code>
                  <Badge tone={e.auth === 'public' ? 'slate' : e.auth === 'api-key' ? 'sky' : 'brand'}>
                    {e.auth === 'public' ? 'عام' : e.auth === 'api-key' ? 'API Key' : 'جلسة'}
                  </Badge>
                </div>
                <p className="text-[13px] text-text-main">{e.summary}</p>
                <div className="mt-3 space-y-3">
                  <div className="flex items-center gap-1.5">
                    {LANG_TABS.map((l) => (
                      <button key={l} onClick={() => setLang(l)}
                        className={cn('rounded-lg px-2.5 py-1 font-mono text-[10.5px] transition', lang === l ? 'bg-brand-500/15 text-brand-300' : 'text-text-secondary hover:bg-white/5')}>
                        {l === 'curl' ? 'cURL' : l === 'javascript' ? 'JavaScript' : 'Python'}
                      </button>
                    ))}
                  </div>
                  <CopyBlock code={codeFor(lang, e.method, e.path, e.body)} label={`${e.method} ${e.path}`} />
                  {e.body && (
                    <div>
                      <p className="mb-1.5 text-[11px] font-medium text-text-secondary">Body (JSON)</p>
                      <CopyBlock code={JSON.stringify(JSON.parse(e.body), null, 2)} />
                    </div>
                  )}
                  <div>
                    <p className="mb-1.5 text-[11px] font-medium text-text-secondary">Response (JSON)</p>
                    <CopyBlock code={JSON.stringify(JSON.parse(e.response), null, 2)} />
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}

      {tab === 'keys' && (
        <Card>
          <CardHeader
            title="API Keys" subtitle={keys.data?.note || 'المفتاح يُعرض مرة واحدة عند الإنشاء ثم نسخة مقنّعة'}
            icon={<KeyRound className="h-5 w-5" />}
            action={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => { setKeyModal(true); setCreatedSecret(null); setFormError(null); }}>إنشاء مفتاح</Button>}
          />
          {keys.isLoading ? (
            <div className="space-y-2 p-5">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : !keys.data || keys.data.keys.length === 0 ? (
            <p className="p-8 text-center text-[13px] text-text-secondary">لا توجد مفاتيح بعد — أنشئ مفتاحاً لربط أنظمتك</p>
          ) : (
            <div className="divide-y divide-line/50">
              {keys.data.keys.map((k) => (
                <div key={k.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                  <div className="min-w-40 flex-1">
                    <p className="text-[13.5px] font-semibold text-text-main">{k.name}</p>
                    <p className="font-mono text-[11px] text-text-secondary" dir="ltr">{k.key_preview}</p>
                  </div>
                  <div className="flex flex-wrap gap-1">{(k.scopes || []).slice(0, 3).map((s) => <Badge key={s} tone="slate">{s}</Badge>)}</div>
                  <Badge tone="slate">{k.rate_limit_per_min}/د</Badge>
                  <span className="font-mono text-[11px] text-text-secondary">{k.request_count} طلب</span>
                  <Badge tone={k.status === 'active' ? 'brand' : 'red'}>{k.status === 'active' ? 'نشط' : 'مُبطَل'}</Badge>
                  {k.status === 'active' ? (
                    <Button variant="ghost" size="sm" className="text-red-400" onClick={() => { void revoke(k.id, 'revoke'); }}>إبطال</Button>
                  ) : (
                    <Button variant="ghost" size="sm" className="text-brand-300" onClick={() => { void revoke(k.id, 'restore'); }}>استعادة</Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === 'logs' && (
        <Card>
          <CardHeader title="API Logs" subtitle="آخر الطلبات عبر المفاتيح — مع الفاشلة" icon={<Terminal className="h-5 w-5" />} />
          <p className="border-b border-line/60 px-5 py-3 text-[11.5px] text-text-secondary">
            السجلات تُجمع من مسار التكاملات — تُسجَّل تلقائياً عند استخدام المفاتيح (حالياً السجل فارغ حتى أول استخدام فعلي).
          </p>
          <div className="p-5 text-center text-[12.5px] text-text-secondary">
            لا طلبات مسجّلة بعد — عند استخدام API Key في تكامل حقيقي تظهر الطلبات هنا مع المسار والحالة والزمن.
          </div>
        </Card>
      )}

      <Modal open={keyModal} onClose={() => setKeyModal(false)} title="إنشاء API Key"
        subtitle="المفتاح يُعرض مرة واحدة فقط — نخزن بصمة SHA-256"
        footer={createdSecret ? <Button onClick={() => setKeyModal(false)}>تم</Button> : (
          <>
            <Button variant="ghost" onClick={() => setKeyModal(false)}>إلغاء</Button>
            <Button loading={busy} onClick={createKey}>إنشاء</Button>
          </>
        )}>
        {createdSecret ? (
          <div className="space-y-3">
            <p className="text-[12.5px] text-text-secondary">انسخ المفتاح الآن — لن يظهر مجدداً:</p>
            <div className="flex items-center gap-2 rounded-xl border border-brand-500/25 bg-brand-500/[0.05] p-3.5">
              <p className="flex-1 break-all font-mono text-[12px] text-brand-300" dir="ltr">{createdSecret}</p>
              <Button variant="secondary" size="sm" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => navigator.clipboard?.writeText(createdSecret)}>نسخ</Button>
            </div>
            <p className="text-[11px] text-text-secondary">الترويسة: <code dir="ltr" className="font-mono text-text-muted">X-Api-Key: {createdSecret.slice(0, 16)}…</code></p>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-text-main">اسم المفتاح</label>
              <Input value={keyForm.name} onChange={(e) => setKeyForm((f) => ({ ...f, name: e.target.value }))} placeholder="تكامل CRM" />
            </div>
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-text-main">الصلاحيات (Scopes) — مفصولة بفواصل</label>
              <Input dir="ltr" value={keyForm.scopes} onChange={(e) => setKeyForm((f) => ({ ...f, scopes: e.target.value }))} placeholder="calls:read, agents:read" />
              <p className="mt-1.5 text-[10.5px] text-text-secondary">مستقلة لكل مفتاح: calls:read · calls:write · agents:read · agents:write · usage:read</p>
            </div>
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-text-main">حد الطلبات / دقيقة</label>
              <Input dir="ltr" value={keyForm.rate_limit_per_min} onChange={(e) => setKeyForm((f) => ({ ...f, rate_limit_per_min: e.target.value }))} />
            </div>
            {formError && <p className="rounded-lg border border-red-500/20 bg-red-500/5 p-3 text-[12px] text-red-300">{formError}</p>}
          </div>
        )}
      </Modal>
    </div>
  );
}
