import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  AlertTriangle, BadgeCheck, CircleDollarSign, Coins, CreditCard, Download, FileText,
  Loader2, Printer, QrCode, Receipt, ShieldAlert, ShieldCheck, Smartphone, Wallet,
} from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { Badge, Button, Skeleton } from '../components/ui';
import { ErrorState, KpiCard, PageHeader } from '../components/bits';

/* الفوترة — ريال شامل الضريبة + فاتورة ZATCA + بوابة ميسر (مدى/آبل باي/STC Pay) */

interface VatTotal { total: number; net: number; vat: number; monthly_equivalent?: number }
interface Plan {
  id: string; code: string; name: string; price_monthly: number; price_yearly: number;
  max_agents: number; included_minutes: number; features: string[];
  monthly: VatTotal & { formatted: string };
  yearly: VatTotal & { formatted: string; monthly_equivalent: number };
  vat_rate_percent: number;
}
interface Gateway {
  configured: boolean; tested: boolean; ready: boolean; label: string;
  methods: { code: string; name: string; ready: boolean }[];
}
interface BillingOverview {
  subscription: { status: string; billing_cycle: string; trial_ends_at: string | null } | null;
  invoices: { id: string; number: string; amount: number; status: string; issued_at: string; plan_name: string | null }[];
  payments: { id: string; method: string; amount: number; status: string; created_at: string; error_message: string | null }[];
  trial: { days: number; credit_sar: number; credit_vat_note: string; spent_sar: number; remaining_sar: number; requires_card: boolean; trial_ends_at: string | null };
  gateway: Gateway;
  vat_rate_percent: number;
}
interface ZatcaMandatoryField { key: string; label: string; value: string; present: boolean; note?: string | null }
interface Phase2 {
  uuid: string;
  ubl_version: string;
  xml: string;
  xml_bytes: number;
  invoice_hash: string;
  previous_invoice_hash: string | null;
  hash_chain_linked: boolean;
  readiness: {
    uuid_implemented: boolean; ubl_xml_implemented: boolean; hash_chain_implemented: boolean;
    cryptographic_stamp: string; fatoora_api: string; overall: string;
  };
  honest_note: string;
}
interface ZatcaInvoice {
  invoice_type: string; invoice_type_code: string; is_simplified: boolean;
  zatca: {
    phase: string; phase_en: string; compliant: boolean; compliance_percent: number;
    missing_fields: string[]; mandatory_fields: ZatcaMandatoryField[];
    phase_2_pending: { implemented: boolean; items: string[]; note: string };
  };
  seller: { name: string; vat_number: string; vat_valid: boolean; address: string };
  buyer: { name: string; vat_number: string | null; vat_valid: boolean | null };
  invoice: {
    number: string; internal_id: string; issued_at: string; issued_at_hijri: string | null;
    due_at: string | null; status: string; currency: string; plan_name: string | null;
    period_start: string | null; period_end: string | null;
  };
  totals: { net_amount: number; vat_rate_percent: number; vat_amount: number; total_inclusive: number };
  qr: { value: string; data_url: string };
  notes: string[];
}

const STATUS_LABELS: Record<string, string> = {
  paid: 'مدفوعة', open: 'مفتوحة', void: 'ملغاة', trialing: 'تجربة مجانية', active: 'نشط',
  awaiting_setup: 'بانتظار إعداد البوابة', awaiting_testing: 'بانتظار الاختبار',
  pending: 'قيد الإنشاء', initiated: 'بدأت', failed: 'فشلت', canceled: 'ملغاة',
};
const STATUS_TONES: Record<string, string> = {
  paid: 'text-emerald-400 bg-emerald-400/10', open: 'text-amber-400 bg-amber-400/10',
  awaiting_setup: 'text-amber-400 bg-amber-400/10', awaiting_testing: 'text-sky-400 bg-sky-400/10',
  failed: 'text-red-400 bg-red-400/10', trialing: 'text-accent bg-accent/10',
};

export default function Billing() {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id || null;
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [message, setMessage] = useState<string | null>(null);
  const [zatcaOpen, setZatcaOpen] = useState<string | null>(null);
  const [buyerVat, setBuyerVat] = useState('');

  const { data: overview, isLoading: loadingOverview, error: overviewError } = useQuery<BillingOverview>({
    queryKey: ['billing-overview', orgId],
    queryFn: () => api<BillingOverview>('/api/billing?mode=overview', { orgId }),
    enabled: !!orgId,
  });

  const { data: plansData } = useQuery<{ plans: Plan[]; trial: { credit_sar: number; days: number; note: string }; gateway: Gateway }>({
    queryKey: ['billing-plans'],
    queryFn: () => api('/api/billing?mode=plans'),
  });

  const { data: zatca, isLoading: loadingZatca } = useQuery<{ invoice: Record<string, unknown>; zatca: ZatcaInvoice; phase_2?: Phase2 }>({
    queryKey: ['billing-invoice', zatcaOpen],
    queryFn: () => api(`/api/billing?mode=invoice&id=${zatcaOpen}`, { orgId }),
    enabled: !!zatcaOpen && !!orgId,
  });

  const checkout = useMutation({
    mutationFn: (input: { plan_code: string; method: string }) =>
      api<{ message: string; checkout_url?: string; status: string }>('/api/billing?mode=checkout', {
        method: 'POST', body: input, orgId,
      }),
    onSuccess: (r) => {
      setMessage(r.message);
      if (r.checkout_url) window.location.href = r.checkout_url;
    },
    onError: (e: Error) => setMessage(e.message),
  });

  /** تنزيل الفاتورة كملف HTML مطابق للعرض — متطلب المرحلة الأولى: نسخة قابلة للحفظ والطباعة. */
  const downloadInvoice = (z: ZatcaInvoice) => {
    if (!z) return;
    const html = `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${z.invoice.number}</title>
<style>body{font-family:system-ui,'Segoe UI',Tahoma;padding:32px;color:#0f172a}
.card{max-width:520px;margin:auto;border:1px solid #e2e8f0;border-radius:16px;padding:24px}
h1{font-size:17px;margin:0 0 2px}small{color:#64748b}
table{width:100%;border-collapse:collapse;margin-top:16px;font-size:13px}td{padding:6px 0;border-bottom:1px solid #f1f5f9}
.tot td{font-size:13px}.g td:last-child{text-align:left;direction:ltr}
.qr{margin-top:18px;text-align:center}img{width:180px}ol{margin:14px 0 0;padding-inline-start:20px;font-size:12px;color:#475569}</style></head><body>
<div class="card"><h1>${z.invoice_type}</h1><small>${z.zatca.phase} — ${z.zatca.phase_en}</small>
<table class="t"><tr><td>البائع</td><td>${z.seller.name}</td></tr><tr><td>الرقم الضريبي</td><td>${z.seller.vat_number}</td></tr>
<tr><td>المشتري</td><td>${z.buyer.name}${z.buyer.vat_number ? ` · ${z.buyer.vat_number}` : ''}</td></tr>
<tr><td>رقم الفاتورة</td><td>${z.invoice.number}</td></tr><tr><td>التاريخ</td><td>${z.invoice.issued_at}${z.invoice.issued_at_hijri ? ` (${z.invoice.issued_at_hijri})` : ''}</td></tr>
<tr><td>الباقة</td><td>${z.invoice.plan_name || '—'}</td></tr></table>
<table class="tot g"><tr><td>المبلغ قبل الضريبة</td><td>${z.totals.net_amount.toFixed(2)}</td></tr>
<tr><td>ضريبة القيمة المضافة (${z.totals.vat_rate_percent}%)</td><td>${z.totals.vat_amount.toFixed(2)}</td></tr>
<tr><td><b>الإجمالي (ر.س)</b></td><td><b>${z.totals.total_inclusive.toFixed(2)}</b></td></tr></table>
<div class="qr">${z.qr.data_url ? `<img src="${z.qr.data_url}" alt="QR">` : ''}<div style="font-size:10px;color:#64748b">رمز QR بتقنية TLV — هيئة الزكاة والضريبة</div></div>
<ol>${z.notes.map((n) => `<li>${n}</li>`).join('')}</ol></div></body></html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${z.invoice.number}.html`;
    a.click(); URL.revokeObjectURL(url);
  };

  /** تنزيل الفاتورة بصيغة UBL 2.1 — الأساس المطلوب للمرحلة الثانية (الربط والتكامل). */
  const downloadUbl = (p2: Phase2, number: string) => {
    const blob = new Blob([p2.xml], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${number}.xml`;
    a.click(); URL.revokeObjectURL(url);
  };

  if (loadingOverview) {
    return (
      <div className="space-y-4">
        <PageHeader title="الفوترة والدفع" description="ريال سعودي شامل الضريبة" />
        <div className="grid gap-4 md:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div>
      </div>
    );
  }

  if (overviewError) return <ErrorState message="تعذر تحميل بيانات الفوترة" />;

  const trial = overview?.trial;
  const gateway = overview?.gateway;
  const plans = plansData?.plans || [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="الفوترة والدفع"
        description={`كل المبالغ بالريال السعودي (SAR) وتشمل ضريبة القيمة المضافة ${overview?.vat_rate_percent ?? 15}%.`}
      />

      {/* رصيد التجربة المجانية */}
      <div className="grid gap-4 md:grid-cols-3">
        <KpiCard title="الرصيد التجريبي المتبقي" value={`${trial?.remaining_sar?.toFixed(2) ?? '—'} ر.س`} sub={trial?.credit_vat_note} icon={<Coins className="h-4 w-4" />} tone="brand" />
        <KpiCard title="مصروف من الرصيد" value={`${trial?.spent_sar?.toFixed(2) ?? '—'} ر.س`} sub="استهلاكك الفعلي على المكالمات والصوت" icon={<CircleDollarSign className="h-4 w-4" />} tone="teal" />
        <KpiCard
          title="حالة الاشتراك"
          value={STATUS_LABELS[overview?.subscription?.status || ''] || overview?.subscription?.status || '—'}
          sub={overview?.subscription?.trial_ends_at ? `تنتهي التجربة: ${new Date(overview.subscription.trial_ends_at).toLocaleDateString('ar-SA')}` : 'بدون بطاقة ائتمانية'}
          icon={<BadgeCheck className="h-4 w-4" />} tone="brand"
        />
      </div>

      {message && (
        <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }}
          className="rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-[12.5px] text-text-secondary">
          {message}
        </motion.div>
      )}

      {/* بوابة الدفع — بصراحة كاملة عن حالة الربط */}
      <div className="rounded-2xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent"><CreditCard className="h-5 w-5" /></div>
            <div>
              <p className="text-[14px] font-bold text-text-main">بوابة الدفع: ميسر (Moyasar)</p>
              <p className="text-[11.5px] text-text-secondary">{gateway?.label}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {(gateway?.methods || []).map((m) => (
              <span key={m.code} className={`rounded-full border px-3 py-1 text-[11px] font-medium ${m.ready ? 'border-emerald-500/30 text-emerald-400' : 'border-amber-500/30 text-amber-400'}`}>
                {m.name} · {m.ready ? 'جاهز' : 'بانتظار الربط والاختبار'}
              </span>
            ))}
          </div>
        </div>
        {!gateway?.ready && (
          <p className="mt-3 rounded-lg bg-secondary/50 px-3 py-2 text-[11.5px] leading-6 text-text-muted">
            لا نجزم بجاهزية الدفع بمدى أو Apple Pay أو STC Pay قبل ربط بوابة ميسر واختبار أول دفعة حقيقية من لوحة المدير.
            التجربة المجانية متاحة الآن بدون بطاقة — رصيد تجريبي {trial?.credit_sar} ر.س.
          </p>
        )}
      </div>

      {/* الباقات */}
      <div>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-bold text-text-main">الباقات</h2>
          <div className="flex rounded-xl border border-line bg-surface p-1">
            {(['monthly', 'yearly'] as const).map((c) => (
              <button key={c} onClick={() => setCycle(c)}
                className={`rounded-lg px-3.5 py-1.5 text-[11.5px] font-medium transition ${cycle === c ? 'bg-accent text-surface' : 'text-text-secondary hover:text-text-main'}`}>
                {c === 'monthly' ? 'شهري' : 'سنوي (شهران مجاناً)'}
              </button>
            ))}
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {plans.map((p, i) => {
            const price = cycle === 'monthly' ? p.monthly : p.yearly;
            return (
              <motion.div key={p.id} initial={{ opacity: 0, y: 12 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ delay: i * 0.06 }}
                className={`rounded-2xl border p-5 ${p.code === 'business' ? 'border-accent/50 bg-accent/5' : 'border-line bg-surface'}`}>
                <div className="flex items-center justify-between">
                  <p className="text-[15px] font-bold text-text-main">{p.name}</p>
                  {p.code === 'business' && <Badge>الأكثر اختياراً</Badge>}
                </div>
                <p className="mt-3 text-[26px] font-bold text-text-main" dir="ltr">{price.total.toFixed(2)} <span className="text-[13px] font-medium">ر.س</span></p>
                <p className="text-[10.5px] text-text-muted">{cycle === 'monthly' ? 'شهرياً — شامل الضريبة' : `سنوياً — ${(price.monthly_equivalent ?? 0).toFixed(2)} ر.س/شهر شامل الضريبة`}</p>
                <p className="mt-1 text-[9.5px] text-text-muted" dir="rtl">صافي {price.net.toFixed(2)} + ضريبة {price.vat.toFixed(2)} ر.س</p>
                <ul className="mt-4 space-y-1.5">
                  <li className="flex items-center gap-1.5 text-[11.5px] text-text-secondary"><BadgeCheck className="h-3.5 w-3.5 text-accent" />حتى {p.max_agents} وكيل صوتي</li>
                  <li className="flex items-center gap-1.5 text-[11.5px] text-text-secondary"><BadgeCheck className="h-3.5 w-3.5 text-accent" />{p.included_minutes} دقيقة مكالمات</li>
                  {(p.features || []).slice(0, 3).map((f) => (
                    <li key={f} className="flex items-center gap-1.5 text-[11.5px] text-text-secondary"><BadgeCheck className="h-3.5 w-3.5 text-accent" />{f}</li>
                  ))}
                </ul>
                <Button size="sm" className="mt-5 w-full" disabled={checkout.isPending}
                  onClick={() => checkout.mutate({ plan_code: p.code, method: 'mada', ...(buyerVat.length === 15 ? { buyer_vat: buyerVat } : {}) })}
                  icon={checkout.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wallet className="h-3.5 w-3.5" />}>
                  اشترك الآن
                </Button>
              </motion.div>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[10.5px] text-text-muted">
          <ShieldCheck className="h-3.5 w-3.5 text-accent" />
          طرق الدفع بعد الاعتماد: مدى، Apple Pay، STC Pay، Visa/Mastercard — عبر بوابة ميسر
          <Smartphone className="ms-2 h-3.5 w-3.5" /><span>Apple Pay</span>
          <Receipt className="ms-2 h-3.5 w-3.5" /><span>فاتورة إلكترونية متوافقة مع هيئة الزكاة والضريبة</span>
        </div>
      </div>

      {/* الفواتير */}
      <div className="rounded-2xl border border-line bg-surface">
        <div className="border-b border-line px-5 py-4">
          <p className="text-[14px] font-bold text-text-main">الفواتير الإلكترونية</p>
          <p className="text-[11px] text-text-secondary">فاتورة ضريبية مبسطة متوافقة مع ZATCA — مع رمز QR وتفصيل الضريبة</p>
        </div>
        <div className="divide-y divide-line/60">
          {(overview?.invoices || []).map((inv) => (
            <div key={inv.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div>
                <p className="text-[13px] font-semibold text-text-main" dir="ltr">{inv.number}</p>
                <p className="text-[10.5px] text-text-muted">{new Date(inv.issued_at).toLocaleDateString('ar-SA')} · {inv.plan_name}</p>
              </div>
              <div className="flex items-center gap-3">
                <p className="text-[13px] font-bold text-text-main" dir="ltr">{inv.amount.toFixed(2)} ر.س</p>
                <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-medium ${STATUS_TONES[inv.status] || 'bg-secondary text-text-secondary'}`}>
                  {STATUS_LABELS[inv.status] || inv.status}
                </span>
                <Button size="sm" variant="outline" onClick={() => setZatcaOpen(inv.id)} icon={<QrCode className="h-3.5 w-3.5" />}>الفاتورة</Button>
              </div>
            </div>
          ))}
          {!(overview?.invoices || []).length && (
            <p className="px-5 py-8 text-center text-[12px] text-text-muted">لا فواتير بعد — فعّل التجربة المجانية أو اشترك في باقة.</p>
          )}
        </div>
      </div>

      {/* المدفوعات */}
      <div className="rounded-2xl border border-line bg-surface">
        <div className="border-b border-line px-5 py-4">
          <p className="text-[14px] font-bold text-text-main">سجل المدفوعات</p>
          <p className="text-[11px] text-text-secondary">كل محاولة دفع موثقة — بما فيها محاولات البوابة غير المكتملة</p>
        </div>
        <div className="divide-y divide-line/60">
          {(overview?.payments || []).map((p) => (
            <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div>
                <p className="text-[12.5px] font-semibold text-text-main">{p.method} · {p.amount.toFixed(2)} ر.س</p>
                <p className="text-[10.5px] text-text-muted">{new Date(p.created_at).toLocaleString('ar-SA')}{p.error_message ? ` — ${p.error_message}` : ''}</p>
              </div>
              <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-medium ${STATUS_TONES[p.status] || 'bg-secondary text-text-secondary'}`}>
                {STATUS_LABELS[p.status] || p.status}
              </span>
            </div>
          ))}
          {!(overview?.payments || []).length && (
            <p className="px-5 py-8 text-center text-[12px] text-text-muted">لا مدفوعات بعد.</p>
          )}
        </div>
      </div>

      {/* نافذة الفاتورة الإلكترونية */}
      {zatcaOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setZatcaOpen(null)}>
          <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-md overflow-auto rounded-2xl border border-line bg-surface p-6" dir="rtl">
            {loadingZatca || !zatca ? (
              <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
            ) : (
              <>
                <div className="flex items-center gap-2 rounded-xl border border-line bg-secondary/40 px-3 py-2 print:hidden">
                  <input
                    value={buyerVat}
                    onChange={(e) => setBuyerVat(e.target.value.replace(/[^0-9]/g, '').slice(0, 15))}
                    placeholder="الرقم الضريبي للمشتري (اختياري — لفاتورة ضريبية B2B)"
                    dir="ltr"
                    className="flex-1 bg-transparent text-[11.5px] text-text-main outline-none placeholder:text-text-muted"
                  />
                  {buyerVat.length > 0 && (
                    <span className={`text-[9.5px] font-medium ${buyerVat.length === 15 && buyerVat.startsWith('3') && buyerVat.endsWith('3') ? 'text-emerald-500' : 'text-amber-500'}`}>
                      {buyerVat.length === 15 && buyerVat.startsWith('3') && buyerVat.endsWith('3') ? 'صحيح' : '15 خانة تبدأ وتنتهي بـ3'}
                    </span>
                  )}
                </div>
                <div className="mt-3 flex items-start justify-between">
                  <div>
                    <p className="text-[14px] font-bold text-text-main">{zatca.zatca.invoice_type.split('—')[0].trim()}</p>
                    <p className="text-[9.5px] text-text-muted" dir="ltr">{zatca.zatca.zatca.phase_en} · ZATCA</p>
                  </div>
                  <FileText className="h-5 w-5 text-accent" />
                </div>

                {/* مطابقة المرحلة الأولى — حقل بحقل */}
                <div className={`mt-3 rounded-xl border px-3.5 py-2.5 ${zatca.zatca.zatca.compliant ? 'border-emerald-500/30 bg-emerald-500/8' : 'border-amber-500/30 bg-amber-500/8'}`}>
                  <div className="flex items-center justify-between">
                    <p className={`text-[11.5px] font-bold ${zatca.zatca.zatca.compliant ? 'text-emerald-500' : 'text-amber-500'}`}>
                      {zatca.zatca.zatca.compliant ? 'مطابقة كاملة للمرحلة الأولى' : 'حقول ناقصة للمرحلة الأولى'}
                    </p>
                    <span className="text-[11px] font-bold text-text-main">{zatca.zatca.zatca.compliance_percent}%</span>
                  </div>
                  <div className="mt-2 grid grid-cols-1 gap-1">
                    {zatca.zatca.zatca.mandatory_fields.map((f) => (
                      <div key={f.key} className="flex items-center justify-between gap-2 text-[10.5px]">
                        <span className="flex items-center gap-1.5">
                          {f.present
                            ? <BadgeCheck className="h-3 w-3 text-emerald-500" />
                            : <AlertTriangle className="h-3 w-3 text-amber-500" />}
                          <span className={f.present ? 'text-text-secondary' : 'text-amber-500'}>{f.label}</span>
                        </span>
                        <span className="truncate text-text-muted" dir="auto">{f.value || '—'}</span>
                      </div>
                    ))}
                  </div>
                  {!zatca.zatca.seller.vat_valid && (
                    <p className="mt-2 rounded-lg bg-secondary/60 px-2.5 py-1.5 text-[10px] leading-5 text-text-muted">
                      الرقم الضريبي للبائع غير محدد بالصيغة النظامية (15 خانة تبدأ وتنتهي بـ3) — أضفه من لوحة المدير حتى يصبح رمز QR نافذاً للخصم.
                    </p>
                  )}
                </div>

                <div className="mt-3 space-y-2 text-[12px] text-text-secondary">
                  <p><span className="text-text-muted">البائع:</span> {zatca.zatca.seller.name}</p>
                  <p className="flex items-center gap-1.5">
                    <span className="text-text-muted">الرقم الضريبي:</span>
                    <span dir="ltr">{zatca.zatca.seller.vat_number}</span>
                    {zatca.zatca.seller.vat_valid && <BadgeCheck className="h-3.5 w-3.5 text-emerald-500" />}
                  </p>
                  {zatca.zatca.buyer.vat_number && (
                    <p><span className="text-text-muted">الرقم الضريبي للمشتري:</span> <span dir="ltr">{zatca.zatca.buyer.vat_number}</span></p>
                  )}
                  <p><span className="text-text-muted">رقم الفاتورة:</span> <span dir="ltr">{zatca.zatca.invoice.number}</span></p>
                  <p><span className="text-text-muted">التاريخ:</span> {new Date(zatca.zatca.invoice.issued_at).toLocaleString('ar-SA')}</p>
                  {zatca.zatca.invoice.issued_at_hijri && (
                    <p className="text-[10.5px] text-text-muted">هجرياً: {zatca.zatca.invoice.issued_at_hijri}</p>
                  )}
                </div>
                <div className="mt-4 space-y-1.5 border-t border-line pt-3 text-[12px]">
                  <div className="flex justify-between"><span className="text-text-muted">المبلغ قبل الضريبة</span><span dir="ltr">{zatca.zatca.totals.net_amount.toFixed(2)}</span></div>
                  <div className="flex justify-between"><span className="text-text-muted">ضريبة القيمة المضافة ({zatca.zatca.totals.vat_rate_percent}%)</span><span dir="ltr">{zatca.zatca.totals.vat_amount.toFixed(2)}</span></div>
                  <div className="flex justify-between border-t border-line pt-1.5 text-[14px] font-bold text-text-main"><span>الإجمالي (ر.س)</span><span dir="ltr">{zatca.zatca.totals.total_inclusive.toFixed(2)}</span></div>
                </div>
                <div className="mt-5 flex flex-col items-center gap-2">
                  {zatca.zatca.qr.data_url && <img src={zatca.zatca.qr.data_url} alt="QR ZATCA" className="h-40 w-40 rounded-lg border border-line bg-white p-1" />}
                  <p className="text-[9px] text-text-muted">رمز QR بتقنية TLV — متطلبات المرحلة الأولى لفاتورة</p>
                </div>
                <div className="mt-5 flex flex-wrap gap-2 print:hidden">
                  <Button size="sm" className="flex-1" onClick={() => window.print()} icon={<Printer className="h-3.5 w-3.5" />}>طباعة</Button>
                  <Button size="sm" variant="outline" className="flex-1" onClick={() => downloadInvoice(zatca.zatca)} icon={<Download className="h-3.5 w-3.5" />}>تنزيل الفاتورة</Button>
                  <Button size="sm" variant="outline" className="flex-1" onClick={() => setZatcaOpen(null)}>إغلاق</Button>
                </div>

                {/* المرحلة الثانية — الأساسات منفذة، الختم والإرسال بصدق معلقان */}
                {zatca.phase_2 && (
                <div className="mt-4 rounded-xl border border-line bg-secondary/40 px-3.5 py-3 print:hidden">
                  <p className="flex items-center justify-between text-[10.5px] font-semibold text-text-secondary">
                    <span className="flex items-center gap-1.5"><ShieldAlert className="h-3.5 w-3.5 text-accent" />المرحلة الثانية — أساسات الربط</span>
                    <button onClick={() => downloadUbl(zatca.phase_2!, zatca.zatca.invoice.number)} className="flex items-center gap-1 text-[9.5px] font-medium text-primary hover:underline">
                      <Download className="h-3 w-3" />تنزيل UBL XML
                    </button>
                  </p>
                  <div className="mt-2 grid grid-cols-1 gap-1 text-[9.5px] leading-5">
                    <p className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5"><BadgeCheck className="h-3 w-3 text-emerald-500" />UUID لكل فاتورة</span>
                      <span className="text-text-muted" dir="ltr">{zatca.phase_2.uuid.slice(0, 18)}…</span>
                    </p>
                    <p className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5"><BadgeCheck className="h-3 w-3 text-emerald-500" />XML وفق UBL 2.1</span>
                      <span className="text-text-muted" dir="ltr">{zatca.phase_2.xml_bytes} bytes</span>
                    </p>
                    <p className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5"><BadgeCheck className="h-3 w-3 text-emerald-500" />هاش الفاتورة (SHA-256)</span>
                      <span className="text-text-muted" dir="ltr">{zatca.phase_2.invoice_hash.slice(0, 16)}…</span>
                    </p>
                    <p className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5"><BadgeCheck className="h-3 w-3 text-emerald-500" />سلسلة الفواتير (PIH)</span>
                      <span className="text-text-muted" dir="ltr">{zatca.phase_2.previous_invoice_hash ? 'مرتبطة' : 'أول فاتورة'}</span>
                    </p>
                    <p className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5"><AlertTriangle className="h-3 w-3 text-amber-500" />الختم التشفيري</span>
                      <span className="text-amber-500">{zatca.phase_2.readiness.cryptographic_stamp === 'awaiting_certificate' ? 'بانتظار شهادة الهيئة' : 'بانتظار اختبار الختم'}</span>
                    </p>
                    <p className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5"><AlertTriangle className="h-3 w-3 text-amber-500" />الإرسال لبوابة فاتورة</span>
                      <span className="text-amber-500">{zatca.phase_2.readiness.fatoora_api === 'awaiting_credentials' ? 'بانتظار المفاتيح' : 'بانتظار اختبار الربط'}</span>
                    </p>
                  </div>
                  <p className="mt-2 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[9px] leading-5 text-amber-500/90">{zatca.phase_2.honest_note}</p>
                </div>
                )}
              </>
            )}
          </motion.div>
        </div>
      )}
    </div>
  );
}
