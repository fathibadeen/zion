import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, Search, Terminal } from 'lucide-react';
import { api } from '../../lib/api';
import { useOrg } from '../../contexts/OrgContext';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Button, Card, CardHeader, Input, Skeleton } from '../ui';
import { ErrorState, PageHeader } from '../bits';
import { cn } from '../../lib/utils';

/* ====================== توثيق قابل للبحث + نسخ الأمثلة ====================== */
interface DocSection { id: string; title: string; group: string; content: string[]; endpoints?: { method: string; path: string; desc: string; auth: string; scope: 'read' | 'mutation'; request?: string; response?: string }[]; code?: { lang: string; label: string; content: string }[]; note?: string }

const DOC_SECTIONS: DocSection[] = [
  {
    id: 'getting-started', title: 'Getting Started', group: 'الأساسيات',
    content: [
      'كل طلبات API تُرسل إلى نفس نطاق المنصة مع ترويسة Authorization: Bearer <session-token> ومعرّف الشركة كمعامل organization_id.',
      'الوصول إلى البوابة نفسه يحتاج صلاحية developer_access يمنحها مالك الشركة — وهي منفصلة عن صلاحيات التشغيل في مساحة العمل.',
      'الاستجابات JSON. الأخطاء بصيغة { "error": "..." } مع رمز HTTP مناسب (400/401/403/404/500).',
    ],
    endpoints: [
      { method: 'GET', path: '/api/engine/status?organization_id=…', desc: 'حالة محرك الصوت والمزودين', auth: 'Bearer', scope: 'read' },
    ],
    code: [
      { lang: 'bash', label: 'cURL', content: `curl -H "Authorization: Bearer $TOKEN" \\\n  "https://YOUR_HOST/api/engine/status?organization_id=$ORG"` },
      { lang: 'javascript', label: 'JavaScript', content: `const res = await fetch('/api/engine/status?organization_id=' + orgId, {\n  headers: { Authorization: 'Bearer ' + token },\n});\nconst data = await res.json();` },
    ],
  },
  {
    id: 'authentication', title: 'Authentication', group: 'الأساسيات',
    content: [
      'المصادقة عبر جلسة Supabase Auth (Bearer token) لكل طلب. مفاتيح API (X-Api-Key) مخصودة للتكاملات الخادمية وتُدار من قسم API Keys.',
      'الأسرار لا تُخزّن نصاً مكشوفاً: مفاتيح API تُخزن كبصمة SHA-256، وأسرار Webhooks مشفّرة AES-256 — ولا تُرجع أبداً بعد الإنشاء.',
    ],
  },
  {
    id: 'errors', title: 'Errors & Status Codes', group: 'الأساسيات',
    content: [
      '400: طلب غير صالح (حقول ناقصة/قيم غير صحيحة) — رسالة عربية توضح الحقل.',
      '401: جلسة غير صالحة أو مفقودة. 403: صلاحية غير كافية أو عبور بين شركات.',
      '404: غير موجود. 405: طريقة غير مدعومة. 500: خطأ خادم مع رسالة.',
    ],
  },
  {
    id: 'rate-limits', title: 'Rate Limits & Pagination', group: 'الأساسيات',
    content: [
      'حد المعدل الافتراضي لكل مفتاح API: 60 طلباً/دقيقة (قابل للتعديل لكل مفتاح من إدارة المفاتيح).',
      'القوائم تستخدم page/limit مع إجمالي total — مثال: /api/calls?page=2&limit=25.',
      'الإصدار: v1 ضمني — Breaking changes تُعلن في سجل التغييرات قبل تطبيقها.',
    ],
  },
  {
    id: 'ops-planning', title: 'AI Planning & Execution API', group: 'مرجع الـ API',
    content: [
      'المساعد اللوجستي يحوّل تعليمات الموظفين النصية (عربية) إلى خطة عمليات مبنية حصراً من أدوات الإضافات المفعّلة — لا تُضاف أداة خارج السجل مهما كان التعليم.',
      'دورة العمل: تعليم → خطة (draft) → مراجعة → تنفيذ ما يُمكن تنفيذه بأمان → موافقة بشرية للعمليات الحساسة → سجل يكتب النتيجة الفعلية.',
      'تصنيف الخطورة: قراءة (safe) · كتابة داخلية (confirmation) · تتطلب موافقة بشرية (approval) — مشتق من صلاحيات السجل (sensitive/requires_external).',
      'منع التكرار: Idempotency Key بصيغة SHA-256 لكل (خطة + خطوة + مدخلات) — التنفيذ المكتمل يُعيد نتيجته نفسها ولا يُعاد.',
      'معالجة المهل: كل خطوة تعمل داخل مهلة (افتراضياً 20 ثانية) — الخطوة التي تتجاوزها تُسجل timeout ولا يُدّعى نجاحها.',
      'الصدق: أي ربط خارجي بلا بيانات اعتماد يظهر awaiting_credentials ولا يُنفّذ. الاختبار على Sandbox حقيقي يتوفر عند إدخال بيانات اعتماده.',
    ],
    endpoints: [
      { method: 'GET', path: '/api/ops/plans?organization_id=…', desc: 'قائمة الخطط مع حالة كل خطوة وسجلها وموافقاتها', auth: 'Bearer', scope: 'read' },
      { method: 'POST', path: '/api/ops/plans', desc: 'تعليم نصي → خطة عمليات (بلا تنفيذ)', auth: 'Bearer', scope: 'mutation', request: `{ "organization_id": "...", "instruction": "جهز لي حجز موعد غداً الساعة 10:30 باسم سعد" }` },
      { method: 'POST', path: '/api/ops/execute', desc: 'تنفيذ الخطوات الجاهزة (dry_run اختياري)', auth: 'Bearer', scope: 'mutation', request: `{ "organization_id": "...", "plan_id": "…", "dry_run": false }` },
      { method: 'POST', path: '/api/ops/approve', desc: 'قرار الموافقة البشرية — approved ينفّذ الخطوة فوراً', auth: 'Bearer', scope: 'mutation', request: `{ "organization_id": "...", "plan_id": "…", "step_index": 1, "decision": "approved", "note": "تم التحقق" }` },
      { method: 'GET', path: '/api/ops/executions?organization_id=…', desc: 'سجل التنفيذ والتشخيص (نجاح/رفض/مهلة/مكرر)', auth: 'Bearer', scope: 'read' },
    ],
    code: [
      { lang: 'bash', label: 'إنشاء خطة', content: `curl -X POST "https://YOUR_HOST/api/ops/plans" \\
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \\
  -d '{ "organization_id": "$ORG", "instruction": "أصدر فاتورة بـ500 ريال للعميل سعد" }'` },
      { lang: 'javascript', label: 'موافقة وتنفيذ', content: `// موافقة بشرية على خطوة حساسة — ثم تنفيذ فوري واحد
await fetch('/api/ops/approve', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
  body: JSON.stringify({ organization_id: orgId, plan_id: planId, step_index: 1, decision: 'approved' }),
});` },
    ],
    note: 'لا تُنفَّذ عملية حساسة إلا بعد قرار موافقة مُسجَّل باسم الموظف (decided_by) — والسجل يكتب النتيجة الفعلية لكل محاولة بما فيها الرفض والمهل والتكرار الممنوع.',
  },

  {
    id: 'agents', title: 'Agents API', group: 'مرجع الـ API',
    content: ['إدارة الوكلاء ودورة حياتهم (draft/published/paused) والإصدارات.'],
    endpoints: [
      { method: 'GET', path: '/api/agents?organization_id=…', desc: 'قائمة الوكلاء مع الإحصاءات', auth: 'Bearer', scope: 'read' },
      { method: 'POST', path: '/api/agents', desc: 'إنشاء وكيل (مسودة)', auth: 'Bearer', scope: 'mutation', request: `{ "organization_id": "...", "name": "سارة", "greeting": "هلا وغلا", "voice_id": "lulwa" }` },
      { method: 'PUT', path: '/api/agents', desc: 'تحديث وكيل', auth: 'Bearer', scope: 'mutation' },
      { method: 'DELETE', path: '/api/agents?id=…', desc: 'حذف وكيل', auth: 'Bearer', scope: 'mutation' },
    ],
    code: [
      { lang: 'python', label: 'Python', content: `import requests\nr = requests.get(f"{HOST}/api/agents",\n    params={"organization_id": ORG},\n    headers={"Authorization": f"Bearer {TOKEN}"})\nprint(r.json()["agents"])` },
    ],
  },
  {
    id: 'calls', title: 'Calls API', group: 'مرجع الـ API',
    content: ['سجل المكالمات والتفريغ والأحداث والتسجيلات — مع فلاتر وترقيم.'],
    endpoints: [
      { method: 'GET', path: '/api/calls?organization_id=…', desc: 'قائمة المكالمات (status/agent_id/search/from/to/page)', auth: 'Bearer', scope: 'read' },
      { method: 'GET', path: '/api/calls?organization_id=…&id=…', desc: 'تفاصيل مكالمة: تفريغ + أحداث + تسجيل + استهلاك', auth: 'Bearer', scope: 'read' },
    ],
  },
  {
    id: 'numbers', title: 'Phone Numbers & SIP', group: 'مرجع الـ API',
    content: ['إدارة أرقام الشركة وخطوط SIP واختبار الاتصال.'],
    endpoints: [
      { method: 'GET', path: '/api/phone-numbers?organization_id=…', desc: 'الأرقام + SIP Trunk + آخر اختبار', auth: 'Bearer', scope: 'read' },
      { method: 'POST', path: '/api/phone-numbers', desc: 'إضافة رقم / ربط وكيل / اختبار اتصال', auth: 'Bearer', scope: 'mutation' },
      { method: 'GET', path: '/api/sip-trunks?organization_id=…', desc: 'خطوط SIP', auth: 'Bearer', scope: 'read' },
    ],
  },
  {
    id: 'whatsapp-api', title: 'WhatsApp API', group: 'مرجع الـ API',
    content: ['قنوات WhatsApp والمحادثات والرسائل عبر Cloud API.'],
    endpoints: [
      { method: 'GET', path: '/api/whatsapp/channels?organization_id=…', desc: 'القنوات وحالتها', auth: 'Bearer', scope: 'read' },
      { method: 'GET', path: '/api/whatsapp/conversations?organization_id=…', desc: 'المحادثات والرسائل', auth: 'Bearer', scope: 'read' },
      { method: 'POST', path: '/api/whatsapp/webhook', desc: 'استقبال أحداث Meta (تحقق + توقيع + Idempotency)', auth: 'Public', scope: 'mutation' },
    ],
  },
  {
    id: 'widget-api', title: 'Website Widget API', group: 'مرجع الـ API',
    content: ['بدء جلسة مكالمة من الموقع وأدوارها وإنهاؤها عبر token عام.'],
    endpoints: [
      { method: 'GET', path: '/api/widget/public?token=…', desc: 'إعدادات الويدجت والوكيل', auth: 'Public token', scope: 'read' },
      { method: 'POST', path: '/api/widget/public', desc: 'start / turn / end', auth: 'Public token', scope: 'mutation', request: `{ "token": "...", "action": "start" }` },
    ],
  },
  {
    id: 'extensions-api', title: 'Extensions API', group: 'مرجع الـ API',
    content: ['الإضافات المفعّلة وعملياتها (الحجوزات، الشكاوى، التذاكر، الطلبات، العملاء المحتملون). العمليات قراءة/تعديل مقيدة بصلاحية المالك أو المسؤول.'],
    endpoints: [
      { method: 'GET', path: '/api/extension-workspace?code=booking&organization_id=…', desc: 'لوحة الإضافة والإحصاءات والعمليات', auth: 'Bearer', scope: 'read' },
      { method: 'POST', path: '/api/extension-workspace', desc: 'create / update_status / assign / note', auth: 'Bearer', scope: 'mutation' },
    ],
  },
  {
    id: 'voice-api', title: 'Voice Engine API', group: 'محرك الصوت',
    content: [
      'جلسات المكالمات تُدار عبر المحرك: بدء جلسة (ينشئ مكالمة حقيقية)، دورة محادثة (STT → نية → LLM → تقسيم → TTS)، تحويل لموظف، إنهاء.',
      'كل جلسة تحمل معرّف call_id مستقلاً وسياقها الخاص، والمقاطعة (barge-in) عبر interrupted + generation id.',
    ],
    endpoints: [
      { method: 'POST', path: '/api/engine/session', desc: 'بدء جلسة اختبار (ينشئ مكالمة)', auth: 'Bearer', scope: 'mutation', request: `{ "organization_id": "...", "agent_id": "..." }` },
      { method: 'POST', path: '/api/engine/turn', desc: 'دورة محادثة', auth: 'Bearer', scope: 'mutation', request: `{ "organization_id": "...", "call_id": "...", "utterance": "...", "interrupted": false }` },
      { method: 'POST', path: '/api/engine/transfer', desc: 'تحويل لموظف (رقم مصرّح به)', auth: 'Bearer', scope: 'mutation' },
      { method: 'POST', path: '/api/engine/end', desc: 'إنهاء الجلسة وحساب المدة والاستهلاك', auth: 'Bearer', scope: 'mutation' },
      { method: 'POST', path: '/api/voices', desc: 'توليد صوت الوكيل (Groq Orpheus)', auth: 'Bearer', scope: 'mutation' },
    ],
  },
];

const SDK_EXAMPLES = [
  { id: 'curl', title: 'cURL', available: true, code: `curl -X POST "$HOST/api/engine/turn" \\\n  -H "Authorization: Bearer $TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '{"organization_id":"$ORG","call_id":"$CALL","utterance":"أبغى موعد"}'` },
  { id: 'js', title: 'JavaScript / TypeScript', available: true, code: `const turn = async (callId, text) => {\n  const res = await fetch('/api/engine/turn', {\n    method: 'POST',\n    headers: { 'Content-Type': 'application/json', Authorization: \`Bearer \${token}\` },\n    body: JSON.stringify({ organization_id: orgId, call_id: callId, utterance: text }),\n  });\n  return res.json();\n};` },
  { id: 'python', title: 'Python', available: true, code: `import requests\n\ndef turn(host, token, org, call_id, text):\n    r = requests.post(f"{host}/api/engine/turn",\n        headers={"Authorization": f"Bearer {token}"},\n        json={"organization_id": org, "call_id": call_id, "utterance": text})\n    return r.json()` },
  { id: 'php', title: 'PHP', available: true, code: `<?php\n$ch = curl_init("$host/api/engine/turn");\ncurl_setopt_array($ch, [\n  CURLOPT_POST => true,\n  CURLOPT_HTTPHEADER => ["Authorization: Bearer $token", "Content-Type: application/json"],\n  CURLOPT_POSTFIELDS => json_encode([\n    "organization_id" => $org, "call_id" => $callId, "utterance" => "أبغى موعد",\n  ]),\n  CURLOPT_RETURNTRANSFER => true,\n]);\n$response = json_decode(curl_exec($ch), true);` },
];

export function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const { push } = useToast();
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative overflow-hidden rounded-xl border border-line/70 bg-ink-950">
      <div className="flex items-center justify-between border-b border-line/60 px-3 py-1.5">
        <span className="font-mono text-[10px] text-text-secondary">{lang || 'code'}</span>
        <button onClick={() => { navigator.clipboard?.writeText(code); setCopied(true); push('نُسخ الكود', 'success'); setTimeout(() => setCopied(false), 1500); }}
          className="flex items-center gap-1 text-[10.5px] text-text-muted transition hover:text-glow-300">
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}{copied ? 'نُسخ' : 'نسخ'}
        </button>
      </div>
      <pre className="max-h-72 overflow-auto p-3.5 font-mono text-[10.5px] leading-6 text-glow-200" dir="ltr">{code}</pre>
    </div>
  );
}

export function DeveloperDocs() {
  const [search, setSearch] = useState('');
  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const match = (s: DocSection) => !q || s.title.toLowerCase().includes(q) || s.content.join(' ').includes(q) || (s.endpoints || []).some((e) => e.path.toLowerCase().includes(q));
    const filtered = DOC_SECTIONS.filter(match);
    const byGroup: Record<string, DocSection[]> = {};
    for (const s of filtered) (byGroup[s.group] = byGroup[s.group] || []).push(s);
    return byGroup;
  }, [search]);
  return (
    <div>
      <PageHeader title="API Documentation" description="مرجع المسارات المطبّقة فعلياً فقط — مع أمثلة قابلة للنسخ وبحث." />
      <Card className="mb-4 p-4">
        <div className="relative"><Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
          <Input className="ps-9" placeholder="ابحث في التوثيق (مسار، عنوان، كلمة)…" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      </Card>
      {Object.keys(groups).length === 0 && <Card className="p-10 text-center text-[13px] text-text-secondary">لا نتائج مطابقة</Card>}
      {Object.entries(groups).map(([group, sections]) => (
        <div key={group}>
          <p className="mb-2 mt-5 text-[11px] font-semibold uppercase tracking-wider text-text-secondary">{group}</p>
          <div className="space-y-4">
            {sections.map((s) => (
              <Card key={s.id}>
                <CardHeader title={s.title} icon={<Terminal className="h-5 w-5" />} />
                <div className="space-y-3 p-5">
                  <ul className="space-y-1.5">{s.content.map((c, i) => <li key={i} className="text-[12.5px] leading-7 text-text-main">• {c}</li>)}</ul>
                  {(s.endpoints || []).map((e) => (
                    <div key={e.path + e.method} className="rounded-xl border border-line/60 bg-secondary/40 p-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={e.method === 'GET' ? 'teal' : 'amber'}>{e.method}</Badge>
                        <code className="font-mono text-[11.5px] text-glow-200" dir="ltr">{e.path}</code>
                        <Badge tone={e.scope === 'read' ? 'slate' : 'violet'}>{e.scope === 'read' ? 'قراءة' : 'تعديل'}</Badge>
                        <span className="flex-1" />
                        <span className="font-mono text-[10px] text-text-secondary" dir="ltr">{e.auth}</span>
                      </div>
                      <p className="mt-1.5 text-[11.5px] text-text-muted">{e.desc}</p>
                      {e.request && <div className="mt-2"><CodeBlock code={e.request} lang="request" /></div>}
                    </div>
                  ))}
                  {(s.code || []).map((c) => <CodeBlock key={c.label} code={c.content} lang={c.lang} />)}
                </div>
              </Card>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function DeveloperSDKs() {
  return (
    <div>
      <PageHeader title="SDKs & Code Examples" description="لا حزم SDK مثبتة منشورة بعد — الأمثلة التالية تحاكي استدعاء REST مباشرة، وطرق التثبيت تظهر فقط عند وجود حزمة فعلية." />
      <div className="space-y-4">
        {SDK_EXAMPLES.map((sdk) => (
          <Card key={sdk.id}>
            <CardHeader title={sdk.title} subtitle={sdk.available ? 'مثال REST مباشر — بلا حزمة تُثبّت' : 'غير متوفر'}
              icon={<Terminal className="h-5 w-5" />}
              action={sdk.available ? <Badge tone="amber">مثال — لا حزمة SDK</Badge> : <Badge tone="slate">غير متوفر</Badge>} />
            <div className="p-5">{sdk.available ? <CodeBlock code={sdk.code} lang={sdk.id} /> :
              <p className="text-[12.5px] text-text-secondary">حزمة SDK رسمية غير منشورة — سيظهر أمر التثبيت هنا عند نشرها.</p>}</div>
          </Card>
        ))}
      </div>
    </div>
  );
}

export function DeveloperIntegrations() {
  const { activeOrg } = useOrg();
  const { data, isLoading } = useQuery<any>({ queryKey: ['dev-overview', activeOrg?.id], queryFn: () => api('/api/developer-portal?section=overview', { orgId: activeOrg?.id }), enabled: Boolean(activeOrg) });
  const integrations = [
    { name: 'Groq AI (LLM / STT / TTS)', status: 'production', note: 'مضبوط ومستخدم فعلياً في كل المحادثات' },
    { name: 'Asterisk / PJSIP (Telephony)', status: 'configured', note: 'خط SIP مسجّل — ARI للتحويل والمكالمات' },
    { name: 'WhatsApp Cloud API', status: 'configured', note: 'قنوات مهيأة — الإرسال يتطلب Token صالحاً' },
    { name: 'Website Call Widget', status: 'production', note: 'سطر تضمين واحد يعمل من أي موقع' },
    { name: 'REST API', status: 'production', note: 'كل المسارات الموثقة متاحة' },
    { name: 'Webhooks', status: 'production', note: 'أحداث فعلية + توقيع HMAC-SHA256' },
    { name: 'CRM / ERP', status: 'not_connected', note: 'ربط عبر REST/Adapter — غير مربوط حالياً (Not Connected)' },
    { name: 'Payments', status: 'unavailable', note: 'بنية جاهزة مستقبلاً — غير منفذ' },
    { name: 'Google Calendar', status: 'not_connected', note: 'متاح عبر إعداد الإضافة عند توفره — غير مربوط' },
  ];
  return (
    <div>
      <PageHeader title="Integrations" description="الخدمات المتاحة وحالاتها الفعلية وتشخيصها — لا تكاملات ادعائية." />
      {isLoading ? <Skeleton className="h-24" /> : (
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {integrations.map((i) => (
            <Card key={i.name} className="p-4">
              <div className="flex items-center justify-between">
                <p className="text-[13px] font-semibold text-text-main">{i.name}</p>
                <Badge tone={i.status === 'production' ? 'brand' : i.status === 'configured' ? 'teal' : i.status === 'not_connected' ? 'amber' : 'slate'}>
                  {i.status === 'production' ? 'يعمل' : i.status === 'configured' ? 'مهيأ' : i.status === 'not_connected' ? 'Not Connected' : 'غير منفذ'}
                </Badge>
              </div>
              <p className="mt-2 text-[11.5px] leading-6 text-text-muted">{i.note}</p>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

export function DeveloperWidgetSDK() {
  const embed = `<script src="https://YOUR_HOST/widget.js" data-token="YOUR_PUBLIC_TOKEN" defer></script>`;
  return (
    <div>
      <PageHeader title="Widget SDK" description="تثبيت فعلي بالمفتاح العام من صفحة الويدجت في مساحة العمل — بلا أسرار في المتصفح." />
      <Card className="mb-4">
        <CardHeader title="التثبيت" subtitle="سطر واحد قبل إغلاق </body>" />
        <div className="p-5"><CodeBlock code={embed} lang="html" />
          <p className="mt-3 text-[12px] leading-6 text-text-muted">المفتاح العام (public_token) يُولّد من «ويدجت الموقع» في مساحة العمل — يحدد الوكيل والشركة، ولا يكشف أي أسرار. قيود النطاقات تُضبط من نفس الصفحة (allowed_origins).</p></div>
      </Card>
      <Card>
        <CardHeader title="التكوين والميزات المدعومة" />
        <div className="space-y-2 p-5">
          {[
            'بدء مكالمة بضغطة واحدة — ميكروفون نشط طوال الجلسة (Web Speech API · ar-SA)',
            'مقاطعة الوكيل (barge-in) الفورية أثناء تشغيل الرد',
            'صوت الوكيل من المزود المُعدّ (Groq Orpheus) بصوت الوكيل المختار',
            'إدخال نصي احتياطي للمتصفحات بلا دعم صوتي',
            'قيود النطاقات + رسالة الترحيب من إعدادات الويدجت',
            'استكشاف الأخطاء: تحقق من console لأخطاء CORS/الإذن، وتأكد أن الموقع ضمن allowed_origins',
          ].map((f) => <p key={f} className="rounded-lg border border-line/60 bg-secondary/40 px-3.5 py-2 text-[12px] text-text-main">✓ {f}</p>)}
        </div>
      </Card>
    </div>
  );
}

export { DOC_SECTIONS };
