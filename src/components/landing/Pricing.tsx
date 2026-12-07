import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { BadgeCheck, Coins, HeartPulse, Home, MessageCircle, Receipt, ShieldCheck, ShoppingBag, Smartphone, Sparkles, Store, UtensilsCrossed, Wrench, GraduationCap, Plane, Cpu, ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { Button, Badge } from '../ui';
import { Reveal, Section, SectionHead } from './LandingSections';
import { useLandingLang } from './LandingSections';

/** نص ثنائي محلي لأقسام التسعير/القوالب/الدعم */
function L2({ ar, en }: { ar: string; en: string }) {
  const { lang } = useLandingLang();
  return lang === 'ar' ? ar : en;
}

/* التسعير بالريال شامل الضريبة + قوالب قطاعات رؤية 2030 + الدعم واتساب */

interface VatTotal { total: number; net: number; vat: number; monthly_equivalent?: number }
interface Plan {
  id: string; code: string; name: string; max_agents: number; included_minutes: number; features: string[];
  monthly: VatTotal; yearly: VatTotal & { monthly_equivalent: number }; vat_note: string;
}
interface PricingData {
  plans: Plan[];
  trial: { credit_sar: number; days: number; requires_card: boolean; note: string };
  gateway: { configured: boolean; tested: boolean; ready: boolean; label: string; methods: { code: string; name: string; ready: boolean }[] };
  support: { whatsapp: string; hours: string };
}
interface Template {
  id: string; code: string; sector: string; name_ar: string; tagline: string;
  gradient_from: string; gradient_to: string; usage_count: number;
}

const SECTOR_ICONS: Record<string, typeof HeartPulse> = {
  healthcare: HeartPulse, realestate: Home, ecommerce: ShoppingBag, restaurants: UtensilsCrossed,
  maintenance: Wrench, education: GraduationCap, tourism: Plane, retail: Store, logistics: Cpu,
};

export function PricingSection() {
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>('monthly');
  const { data } = useQuery<PricingData>({ queryKey: ['landing-pricing'], queryFn: () => api<PricingData>('/api/billing?mode=plans') });

  return (
    <Section id="pricing">
      <SectionHead
        title={<L2 ar="تسعير واضح بالريال — شامل الضريبة" en="Clear pricing in SAR — VAT included" />}
        desc={{ ar: 'كل الأسعار بالريال السعودي وتشمل ضريبة القيمة المضافة 15%. تجربة مجانية بدون بطاقة ائتمانية مع رصيد تجريبي.', en: 'All prices in Saudi Riyal including 15% VAT. Free trial without a credit card with trial credit.' }}
      />

      <Reveal>
        <div className="mx-auto mb-8 flex max-w-md items-center justify-between rounded-2xl border border-line bg-surface p-4">
          <div className="flex items-center gap-2.5">
            <Coins className="h-5 w-5 text-accent" />
            <div>
              <p className="text-[12.5px] font-bold text-text-main">{<L2 ar="تجربة مجانية بدون بطاقة" en="Free trial — no card" />}</p>
              <p className="text-[10.5px] text-text-secondary">{<L2 ar={`رصيد تجريبي ${data?.trial.credit_sar ?? 50} ر.س لمدة ${data?.trial.days ?? 14} يوماً`} en={`${data?.trial.credit_sar ?? 50} SAR credit for ${data?.trial.days ?? 14} days`} />}</p>
            </div>
          </div>
          <Link to="/signup"><Button size="sm">{<L2 ar="ابدأ التجربة" en="Start trial" />}</Button></Link>
        </div>
      </Reveal>

      <div className="mb-6 flex justify-center">
        <div className="flex rounded-xl border border-line bg-surface p-1">
          {(['monthly', 'yearly'] as const).map((c) => (
            <button key={c} onClick={() => setCycle(c)}
              className={`rounded-lg px-4 py-2 text-[12.5px] font-medium transition ${cycle === c ? 'bg-accent text-surface' : 'text-text-secondary hover:text-text-main'}`}>
              {c === 'monthly' ? 'شهري' : 'سنوي — شهران مجاناً'}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-5 md:grid-cols-3">
        {(data?.plans || []).map((p, i) => {
          const price = cycle === 'monthly' ? p.monthly : p.yearly;
          return (
            <Reveal key={p.id} delay={i * 0.06}>
              <div className={`h-full rounded-2xl border p-6 transition-all ${p.code === 'business' ? 'border-accent/60 bg-accent/5 shadow-[var(--shadow-md)]' : 'border-line bg-surface hover:border-accent/40'}`}>
                <div className="flex items-center justify-between">
                  <p className="text-[16px] font-bold text-text-main">{p.name}</p>
                  {p.code === 'business' && <Badge>الأكثر اختياراً</Badge>}
                </div>
                <p className="mt-4 text-[30px] font-bold leading-none text-text-main" dir="ltr">
                  {price.total.toFixed(2)} <span className="text-[14px] font-medium">ر.س</span>
                </p>
                <p className="mt-1.5 text-[11px] text-text-muted">
                  {cycle === 'monthly' ? 'شهرياً — شامل الضريبة' : `سنوياً — ${(price.monthly_equivalent ?? 0).toFixed(2)} ر.س/شهر`}
                </p>
                <p className="mt-0.5 text-[9.5px] text-text-muted" dir="rtl">صافي {price.net.toFixed(2)} + ضريبة {price.vat.toFixed(2)} ر.س</p>
                <ul className="mt-5 space-y-2">
                  <li className="flex items-center gap-2 text-[12px] text-text-secondary"><BadgeCheck className="h-4 w-4 text-accent" />حتى {p.max_agents} وكيل صوتي</li>
                  <li className="flex items-center gap-2 text-[12px] text-text-secondary"><BadgeCheck className="h-4 w-4 text-accent" />{p.included_minutes} دقيقة مكالمات</li>
                  {(p.features || []).slice(0, 4).map((f) => (
                    <li key={f} className="flex items-center gap-2 text-[12px] text-text-secondary"><BadgeCheck className="h-4 w-4 text-accent" />{f}</li>
                  ))}
                </ul>
                <Link to="/signup" className="mt-6 block">
                  <Button className="w-full" variant={p.code === 'business' ? 'primary' : 'outline'}>
                    ابدأ الآن
                  </Button>
                </Link>
              </div>
            </Reveal>
          );
        })}
      </div>

      {/* طرق الدفع — بصراحة عن حالة الربط */}
      <Reveal>
        <div className="mt-6 rounded-2xl border border-line bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-5 w-5 text-accent" />
              <div>
                <p className="text-[12.5px] font-bold text-text-main">طرق الدفع: مدى · Apple Pay · STC Pay</p>
                <p className="text-[10.5px] text-text-secondary">{data?.gateway.label || 'بانتظار إعداد بوابة الدفع'} — عبر بوابة ميسر</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {(data?.gateway.methods || []).map((m) => (
                <span key={m.code} className={`rounded-full border px-3 py-1 text-[10.5px] font-medium ${m.ready ? 'border-emerald-500/40 text-emerald-500' : 'border-amber-500/40 text-amber-500'}`}>
                  {m.name} · {m.ready ? 'جاهز' : 'بانتظار الربط والاختبار'}
                </span>
              ))}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-line pt-3 text-[10.5px] text-text-muted">
            <span className="flex items-center gap-1.5"><Receipt className="h-3.5 w-3.5" />فاتورة إلكترونية متوافقة مع هيئة الزكاة والضريبة (ZATCA)</span>
            <span className="flex items-center gap-1.5"><Smartphone className="h-3.5 w-3.5" />إلغاء في أي وقت</span>
          </div>
        </div>
      </Reveal>
    </Section>
  );
}

export function SectorTemplatesSection() {
  const { data } = useQuery<Template[]>({ queryKey: ['landing-templates'], queryFn: () => api<Template[]>('/api/sector-templates') });
  // بيانات قد لا تكون مصفوفة (استجابة غير JSON من استضافة ثابتة بلا /api)
  // — كان `(data || [])` يمرّر {} فيرمي slice ويُفرغ الصفحة بالكامل.
  const templates = Array.isArray(data) ? data.slice(0, 9) : [];

  return (
    <Section id="templates">
      <SectionHead
        title={<L2 ar="قوالب جاهزة لقطاعات رؤية 2030" en="Ready templates for Vision 2030 sectors" />}
        desc={{ ar: 'اختر قطاعك وطبّق القالب — يبني لك وكيل بشخصية القطاع ومعرفة الشركة والإضافات المناسبة في دقيقة.', en: 'Pick your sector and apply the template — it builds an agent with the sector persona, knowledge and extensions in a minute.' }}
      />
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {templates.map((t, i) => {
          const Icon = SECTOR_ICONS[t.code.split('-')[0]] || Sparkles;
          return (
            <Reveal key={t.id} delay={i * 0.04}>
              <Link to="/templates" className="group block h-full">
                <div className="flex h-full flex-col rounded-2xl border border-line bg-surface p-5 transition-all hover:border-accent/40 hover:shadow-[var(--shadow-md)]">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-line" style={{ background: `linear-gradient(135deg, ${t.gradient_from}22, ${t.gradient_to}22)` }}>
                    <Icon className="h-5 w-5" style={{ color: t.gradient_to }} />
                  </div>
                  <p className="mt-3.5 text-[13.5px] font-bold text-text-main">{t.name_ar}</p>
                  <p className="mt-1 flex-1 text-[11px] leading-6 text-text-secondary">{t.tagline}</p>
                  <p className="mt-3 inline-flex items-center gap-1.5 text-[11px] font-medium text-primary transition-all group-hover:gap-2.5">
                    استكشف القالب <ArrowLeft className="h-3.5 w-3.5" />
                  </p>
                </div>
              </Link>
            </Reveal>
          );
        })}
      </div>
      <Reveal>
        <div className="mt-6 text-center">
          <Link to="/templates"><Button variant="outline" icon={<Sparkles className="h-4 w-4" />}>كل القوالب ({Array.isArray(data) ? data.length : 0})</Button></Link>
        </div>
      </Reveal>
    </Section>
  );
}

export function SupportSection() {
  const { data } = useQuery<{ whatsapp: string; hours: string; sla: string; note: string }>({ queryKey: ['landing-support'], queryFn: () => api('/api/support') });
  const wa = data?.whatsapp;
  return (
    <Section id="support">
      <SectionHead
        title={<L2 ar="دعم بالعربية عبر واتساب" en="Arabic support over WhatsApp" />}
        desc={{ ar: 'فريق سعودي يرد عليك بنفس اللغة — بدون تذاكر ولا انتظار.', en: 'A Saudi team replies in your language — no tickets, no waiting.' }}
      />
      <Reveal>
        <div className="mx-auto max-w-2xl rounded-2xl border border-line bg-surface p-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-500"><MessageCircle className="h-6 w-6" /></div>
          <p className="mt-3 text-[14px] font-bold text-text-main">تحدث معنا واتساب</p>
          <p className="mt-1 text-[11.5px] text-text-secondary">{data?.hours}</p>
          <p className="mt-0.5 text-[10.5px] text-text-muted">{data?.sla}</p>
          {wa ? (
            <a href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer" className="mt-5 inline-block">
              <Button className="bg-emerald-600 text-white hover:bg-emerald-700" icon={<MessageCircle className="h-4 w-4" />}>مراسلة الدعم الآن</Button>
            </a>
          ) : (
            <p className="mt-5 rounded-xl bg-secondary/60 px-4 py-3 text-[11.5px] text-text-muted">{data?.note}</p>
          )}
        </div>
      </Reveal>
    </Section>
  );
}
