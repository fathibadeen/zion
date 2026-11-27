import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle2, Circle, Clock, MinusCircle, Bot, PhoneCall, PhoneForwarded, CalendarCheck, Repeat2, MoonStar } from 'lucide-react';
import { Badge, Card } from '../ui';
import { cn } from '../../lib/utils';

/* --------------------------- سيناريو مكالمة تفاعلي --------------------------- */
const STEPS = [
  {
    icon: PhoneCall,
    title: 'الاستقبال',
    caller: 'هلا، معي استفسار عن تنظيف الأسنان',
    agent: 'هلا وغلا فيك مع عيادة النخبة، أنا سارة. تفاصيل التنظيف: 400 ريال، ويحتاج موعد مسبق بساعة كاملة.',
    note: 'يرد فوراً على الرقم المسجّل — بلا انتظار ولا طابور IVR.',
    live: true,
  },
  {
    icon: CalendarCheck,
    title: 'حجز الموعد',
    caller: 'زين، أبغى موعد بكرة الصبح',
    agent: 'تمام، سجلت طلبك غداً الصباح، وبيتواصل معك فريقنا لتأكيد الموعد. أرسل لك تأكيد رسالة؟',
    note: 'يجمع اليوم والوقت ورقم الجوال ويقيّد الطلب في سجل الشركة.',
    live: true,
  },
  {
    icon: PhoneForwarded,
    title: 'التحويل لموظف',
    caller: 'عندي مشكلة بفاتورتي، أبغى أتكلم مع موظف',
    agent: 'ولا يهمك، بتحوّلك الحين لموظف الفواتير — ثواني ويكون معك.',
    note: 'يحوّل لرقم مصرّح به عبر Asterisk، مع رسالة بديلة عند تعذر التحويل.',
    live: true,
  },
  {
    icon: Clock,
    title: 'متابعة العملاء',
    caller: '—',
    agent: 'المتابعة المجدولة للعملاء تُنفّذ عبر قوائم المهام في خطتك — حالياً تُدار يدوياً من فريقك.',
    note: 'المتابعة الآلية الخارجية (Outbound) خارج نطاق الإصدار الحالي.',
    live: false,
  },
  {
    icon: MoonStar,
    title: 'طوال اليوم',
    caller: 'المتصلة الساعة 11 ليلاً',
    agent: 'دوامنا من الأحد للخميس 9ص حتى 9م — سجلت طلبك وبيتواصل معك فريقنا بأول دوام.',
    note: 'الوكيل يعمل على مدار الساعة، ويجيب من معرفة شركتك حتى خارج الدوام.',
    live: true,
  },
];

export function AgentScenario() {
  const [active, setActive] = useState(0);
  const [autoPlay, setAutoPlay] = useState(true);
  const step = STEPS[active];

  useEffect(() => {
    if (!autoPlay) return;
    const t = setInterval(() => setActive((i) => (i + 1) % STEPS.length), 4200);
    return () => clearInterval(t);
  }, [autoPlay]);

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-8 w-8 items-center justify-center rounded-xl border border-brand-500/30 bg-brand-500/10 text-brand-300">
            <Bot className="h-4 w-4" />
            <span className="pulse-dot absolute -top-1 -end-1 h-2.5 w-2.5 rounded-full bg-brand-400 ring-2 ring-ink-850" />
          </span>
          <div>
            <p className="text-[13.5px] font-semibold text-white">سيناريو مكالمة مع وكيل AI</p>
            <p className="text-[10.5px] text-slate-500">اضغط أي خطوة لاستعراضها — من استقبال المكالمة حتى التحويل</p>
          </div>
        </div>
        <Badge tone={autoPlay ? 'brand' : 'slate'}>{autoPlay ? 'تشغيل تلقائي' : 'يدوي'}</Badge>
      </div>

      <div className="grid gap-0 md:grid-cols-[190px_1fr]">
        <div className="flex gap-1 overflow-x-auto border-e border-white/[0.06] p-3 md:flex-col md:overflow-visible">
          {STEPS.map((s, i) => (
            <button
              key={s.title}
              onClick={() => { setActive(i); setAutoPlay(false); }}
              className={cn(
                'flex shrink-0 items-center gap-2 rounded-xl px-3 py-2 text-start text-[12px] transition',
                active === i ? 'bg-brand-500/10 text-brand-300' : 'text-slate-400 hover:bg-white/[0.03]'
              )}
            >
              <s.icon className="h-4 w-4 shrink-0" />
              {s.title}
              {!s.live && <MinusCircle className="ms-auto h-3 w-3 text-amber-400/70" />}
            </button>
          ))}
        </div>

        <div className="space-y-3 p-5">
          <motion.div key={`caller-${active}`} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} className="flex justify-end">
            <div className="max-w-[80%] rounded-2xl border border-white/[0.07] bg-ink-800/80 px-4 py-2.5">
              <p className="mb-0.5 text-[10px] text-slate-500">المتصل</p>
              <p className="text-[13px] leading-6 text-slate-200">{step.caller}</p>
            </div>
          </motion.div>
          <motion.div key={`agent-${active}`} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.15 }} className="flex justify-start">
            <div className="max-w-[85%] rounded-2xl border border-brand-500/20 bg-brand-500/[0.06] px-4 py-2.5">
              <p className="mb-0.5 text-[10px] text-brand-300">الوكيل — بصوت سعودي طبيعي</p>
              <p className="text-[13px] leading-6 text-slate-100">{step.agent}</p>
              <div className="mt-2 flex items-center gap-[3px]" dir="ltr">
                {Array.from({ length: 22 }).map((_, i) => (
                  <span key={i} className="wave-bar w-[3px] rounded-full bg-gradient-to-t from-brand-600 to-glow-400" style={{ height: 6 + ((i * 5) % 18), animationDelay: `${(i % 7) * 0.1}s` }} />
                ))}
              </div>
            </div>
          </motion.div>
          <div className={cn('flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[11.5px] leading-5', step.live ? 'border-white/[0.06] bg-white/[0.02] text-slate-400' : 'border-amber-500/25 bg-amber-500/[0.05] text-amber-200')}>
            {step.live ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-400" /> : <MinusCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            <span>
              {step.note}
              {!step.live && <span className="mt-0.5 block text-[10.5px] text-amber-300/80">غير منفّذ في هذا الإصدار — معروض بوضوح بلا إيحاء بتوفره</span>}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 border-t border-white/[0.05] px-5 py-2.5">
        {STEPS.map((s, i) => (
          <button key={s.title} onClick={() => { setActive(i); setAutoPlay(false); }} className={cn('h-1.5 rounded-full transition-all', active === i ? 'w-7 bg-brand-500' : 'w-2.5 bg-white/15')} aria-label={s.title} />
        ))}
      </div>
    </Card>
  );
}

/* --------------------- لقطات واجهة (بنفس مكوّنات المنصة) --------------------- */

export function DashboardCapture() {
  return (
    <Card className="overflow-hidden border-white/[0.08] p-0">
      <div className="flex items-center gap-1.5 border-b border-white/[0.06] px-4 py-2.5">
        <span className="h-2.5 w-2.5 rounded-full bg-red-400/70" />
        <span className="h-2.5 w-2.5 rounded-full bg-amber-400/70" />
        <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/70" />
        <span className="ms-2 font-mono text-[10px] text-slate-500" dir="ltr">sawti.app/dashboard</span>
      </div>
      <div className="space-y-3 p-4">
        <div className="grid grid-cols-4 gap-2">
          {[
            { l: 'مكالمات اليوم', v: '21', t: 'brand' },
            { l: 'نشطة الآن', v: '4', t: 'teal' },
            { l: 'متوسط المدة', v: '2:53', t: '' },
            { l: 'تكلفة AI', v: '16.53', t: 'amber' },
          ].map((k) => (
            <div key={k.l} className={cn('rounded-xl border p-2.5', k.t === 'brand' ? 'border-brand-500/20 bg-brand-500/[0.05]' : k.t === 'teal' ? 'border-glow-500/20 bg-glow-500/[0.04]' : k.t === 'amber' ? 'border-amber-500/20 bg-amber-500/[0.04]' : 'border-white/[0.06] bg-white/[0.02]')}>
              <p className="text-[9px] text-slate-500">{k.l}</p>
              <p className="mt-0.5 font-mono text-[15px] font-semibold text-white">{k.v}</p>
            </div>
          ))}
        </div>
        <div className="rounded-xl border border-white/[0.06] p-3">
          <p className="mb-2 text-[10px] text-slate-500">المكالمات خلال 14 يوماً</p>
          <div className="flex items-end gap-[3px]" dir="ltr">
            {[30, 42, 38, 55, 48, 62, 58, 71, 65, 80, 74, 88, 82, 95].map((h, i) => (
              <motion.span key={i} initial={{ height: 2 }} whileInView={{ height: h * 1.05 }} viewport={{ once: true }} transition={{ delay: i * 0.04, duration: 0.5 }}
                className="w-full rounded-t-[4px] bg-gradient-to-t from-brand-600/70 to-brand-400/90" />
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          {[
            { n: '9665••••4321', s: 'مكتملة', o: 'حل ذاتي', d: '3:12' },
            { n: '9665••••1180', s: 'محوّلة', o: 'تحويل لموظف', d: '1:47' },
            { n: '9665••••7745', s: 'مكتملة', o: 'حل ذاتي', d: '2:31' },
          ].map((c) => (
            <div key={c.n} className="flex items-center gap-3 rounded-lg bg-ink-900/60 px-3 py-2">
              <PhoneCall className="h-3.5 w-3.5 text-slate-500" />
              <span className="font-mono text-[10.5px] text-slate-300" dir="ltr">{c.n}</span>
              <Badge tone={c.s === 'مكتملة' ? 'brand' : 'sky'}>{c.s}</Badge>
              <span className="font-mono text-[10px] text-slate-500">{c.d}</span>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

export function InboxCapture() {
  const msgs = [
    { dir: 'in', text: 'السلام عليكم، أبغى موعد بكرة الصبح' },
    { dir: 'out', sender: 'ai', text: 'وعليكم السلام، تمام! سجلت طلبك غداً الصباح وبيتواصل معك فريقنا للتأكيد.' },
    { dir: 'in', text: 'شكراً جزيراً' },
    { dir: 'out', sender: 'ai', text: 'العفو! نخدمك بأي وقت.' },
  ];
  return (
    <Card className="overflow-hidden border-white/[0.08] p-0">
      <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-glow-500/15 text-glow-300 text-[10px] font-bold">أس</span>
          <div>
            <p className="text-[11px] font-semibold text-white">أبو خالد</p>
            <p className="font-mono text-[9px] text-slate-500" dir="ltr">9665••••4567</p>
          </div>
        </div>
        <Badge tone="brand">AI Active</Badge>
      </div>
      <div className="space-y-2 p-4">
        {msgs.map((m, i) => (
          <motion.div key={i} initial={{ opacity: 0, y: 8 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ delay: i * 0.12 }}
            className={cn('flex', m.dir === 'out' ? 'justify-start' : 'justify-end')}>
            <div className={cn('max-w-[78%] rounded-2xl px-3 py-2 text-[11.5px] leading-5',
              m.dir === 'out' ? 'border border-brand-500/20 bg-brand-500/[0.06] text-slate-100' : 'border border-white/[0.07] bg-ink-800/80 text-slate-200')}>
              {m.text}
              {m.dir === 'out' && <span className="mt-1 flex items-center gap-0.5 text-[9px] text-brand-400"><CheckCircle2 className="h-2.5 w-2.5" /><CheckCircle2 className="-ms-1.5 h-2.5 w-2.5" /></span>}
            </div>
          </motion.div>
        ))}
      </div>
    </Card>
  );
}

export function UsageCapture() {
  const rows = [
    { t: 'stt_minutes', q: '142.5', c: '0.36' },
    { t: 'llm_tokens', q: '309K', c: '0.70' },
    { t: 'tts_characters', q: '51K', c: '7.64' },
    { t: 'whatsapp_messages', q: '184', c: '5.52' },
  ];
  return (
    <Card className="overflow-hidden border-white/[0.08] p-0">
      <div className="border-b border-white/[0.06] px-4 py-2.5">
        <p className="text-[11px] font-semibold text-white">Usage Ledger — استهلاك حقيقي بالريال</p>
        <p className="text-[9px] text-slate-500">أسعار مُدارة من لوحة الإدارة — لا أرقام افتراضية</p>
      </div>
      <div className="space-y-1.5 p-4">
        {rows.map((r) => (
          <div key={r.t} className="flex items-center justify-between rounded-lg bg-ink-900/60 px-3 py-2 text-[10.5px]">
            <span className="font-mono text-slate-500" dir="ltr">{r.t}</span>
            <span className="font-mono text-slate-300">{r.q}</span>
            <span className="font-mono text-amber-300">{r.c} ر.س</span>
          </div>
        ))}
        <div className="flex items-center justify-between rounded-lg border border-brand-500/20 bg-brand-500/[0.06] px-3 py-2 text-[10.5px]">
          <span className="text-brand-200">الإجمالي (مزود + رسوم)</span>
          <span className="font-mono text-brand-300">89.20 ر.س</span>
        </div>
      </div>
    </Card>
  );
}

export { Repeat2, Circle };
