import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { AlertTriangle, CheckCircle2, CreditCard, Landmark, Loader2, MessageCircle, Receipt, Save, ShieldCheck, Smartphone } from 'lucide-react';
import { api } from '../../lib/api';
import { useAdmin, useAdminMutation } from '../hooks';
import { AButton, ACard, ACardHeader, AInput, ASelect, ASwitch, ABadge } from '../ui';

/* لوحة المدير — بوابة ميسر + معلومات البائع + التجربة المجانية + المدفوعات */

interface BillingSettings {
  zatca_certificate_set?: boolean;
  zatca_certificate_masked?: string;
  fatoora_api_url?: string;
  fatoora_tested?: boolean;
  moyasar_publishable_key: string;
  moyasar_secret_key_masked: string;
  moyasar_secret_key_set: boolean;
  moyasar_tested: boolean;
  seller_name: string;
  seller_vat_number: string;
  seller_address: string;
  trial_credit_sar: number;
  trial_days: number;
  trial_requires_card: boolean;
  vat_rate: number;
  support_whatsapp: string;
  support_hours: string;
}
interface Payment {
  id: string;
  gateway: string;
  method: string;
  amount: number;
  currency: string;
  status: string;
  error_message: string | null;
  created_at: string;
  invoice_number: string | null;
  organization_name: string;
}

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  mada: 'مدى', applepay: 'Apple Pay', stcpay: 'STC Pay', creditcard: 'Visa/Mastercard',
};
const PAYMENT_STATUS_TONES: Record<string, string> = {
  awaiting_setup: 'amber', awaiting_testing: 'sky', pending: 'slate',
  initiated: 'emerald', paid: 'emerald', failed: 'rose', canceled: 'slate',
};

export default function AdminBillingGateway() {
  const [form, setForm] = useState<Partial<BillingSettings>>({});
  const [secretKey, setSecretKey] = useState('');
  const [zatcaCert, setZatcaCert] = useState('');

  const { data, isLoading } = useAdmin<{ settings: BillingSettings; gateway: { configured: boolean; tested: boolean; label: string }; payments: Payment[] }>('/api/admin/billing');

  useEffect(() => {
    if (data?.settings) {
      const { moyasar_secret_key_masked: _m, ...rest } = data.settings;
      setForm(rest);
    }
  }, [data]);

  const mutation = useAdminMutation();

  const save = async (extra: Record<string, unknown> = {}) => {
    try {
      await mutation.mutateAsync({
        path: '/api/admin/billing',
        method: 'PUT',
        body: {
          moyasar_publishable_key: form.moyasar_publishable_key,
          seller_name: form.seller_name,
          seller_vat_number: form.seller_vat_number,
          seller_address: form.seller_address,
          trial_credit_sar: form.trial_credit_sar,
          trial_days: form.trial_days,
          trial_requires_card: form.trial_requires_card,
          vat_rate: form.vat_rate,
          support_whatsapp: form.support_whatsapp,
          support_hours: form.support_hours,
          ...(secretKey ? { moyasar_secret_key: secretKey } : {}),
          ...extra,
        },
      });
      setSecretKey('');
      window.alert('تم حفظ إعدادات الفوترة');
    } catch (e) {
      window.alert((e as Error).message || 'تعذر الحفظ');
    }
  };

  if (isLoading) {
    return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-emerald-600" /></div>;
  }

  const s = data?.settings;
  const gw = data?.gateway;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">بوابة الدفع والفوترة</h1>
          <p className="mt-1 text-[12.5px] text-slate-500">مفاتيح بوابة ميسر، معلومات البائع الضريبية، إعدادات التجربة المجانية، وسجل المدفوعات.</p>
        </div>
        <ABadge tone={gw?.tested ? 'emerald' : 'amber'}>{gw?.label}</ABadge>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <ACard>
          <ACardHeader title="بوابة ميسر (Moyasar)" subtitle="مفاتيح الدفع تُخزن هنا — والاختبار شرط للجاهزية" icon={<CreditCard className="h-4 w-4" />} />
          <div className="space-y-3 p-5 pt-0">
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-slate-600">Publishable Key (pk_live_…)</label>
              <AInput value={form.moyasar_publishable_key || ''} onChange={(e) => setForm({ ...form, moyasar_publishable_key: e.target.value })} dir="ltr" placeholder="pk_live_xxxxxxxx" />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-slate-600">
                Secret Key {s?.moyasar_secret_key_set ? <span className="text-slate-400">(محفوظ: {s.moyasar_secret_key_masked})</span> : <span className="text-amber-600">(غير محفوظ)</span>}
              </label>
              <AInput value={secretKey} onChange={(e) => setSecretKey(e.target.value)} dir="ltr" type="password" placeholder="sk_live_xxxxxxxx" />
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[11px] leading-6 text-amber-800">
              حفظ مفتاح جديد يعيد حالة البوابة إلى «بانتظار الاختبار». لا نعلن جاهزية مدى أو Apple Pay أو STC Pay
              قبل ربط المفاتيح <b>واختبار أول دفعة حقيقية</b> — استخدم زر «تأكيد نجاح اختبار الدفع» بعد السداد التجريبي.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <AButton onClick={() => save()} loading={mutation.isPending} icon={<Save className="h-3.5 w-3.5" />}>حفظ المفاتيح</AButton>
              <AButton variant="outline" onClick={() => save({ mark_tested: true })} disabled={!gw?.configured} icon={<CheckCircle2 className="h-3.5 w-3.5" />}>
                تأكيد نجاح اختبار الدفع
              </AButton>
              <AButton variant="ghost" onClick={() => save({ mark_tested: false })} icon={<ShieldCheck className="h-3.5 w-3.5" />}>إعادة للانتظار</AButton>
            </div>
          </div>
        </ACard>

        <ACard>
          <ACardHeader title="معلومات البائع والفاتورة الإلكترونية" subtitle="تظهر في كل فاتورة ضريبية مبسطة (ZATCA)" icon={<Landmark className="h-4 w-4" />} />
          <div className="space-y-3 p-5 pt-0">
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-slate-600">اسم البائع القانوني</label>
              <AInput value={form.seller_name || ''} onChange={(e) => setForm({ ...form, seller_name: e.target.value })} />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-slate-600">الرقم الضريبي (VAT)</label>
              <AInput value={form.seller_vat_number || ''} onChange={(e) => setForm({ ...form, seller_vat_number: e.target.value })} dir="ltr" placeholder="3xxxxxxxxxxxxx3" />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-slate-600">العنوان</label>
              <AInput value={form.seller_address || ''} onChange={(e) => setForm({ ...form, seller_address: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-slate-600">نسبة الضريبة %</label>
                <AInput type="number" value={String(form.vat_rate ?? 15)} onChange={(e) => setForm({ ...form, vat_rate: Number(e.target.value) })} />
              </div>
              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-slate-600">الرصيد التجريبي (ر.س)</label>
                <AInput type="number" value={String(form.trial_credit_sar ?? 50)} onChange={(e) => setForm({ ...form, trial_credit_sar: Number(e.target.value) })} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-slate-600">مدة التجربة (أيام)</label>
                <AInput type="number" value={String(form.trial_days ?? 14)} onChange={(e) => setForm({ ...form, trial_days: Number(e.target.value) })} />
              </div>
              <div className="flex items-end pb-2">
                <ASwitch checked={!!form.trial_requires_card} onChange={(v) => setForm({ ...form, trial_requires_card: v })} label="طلب بطاقة ائتمانية للتجربة (معطّل افتراضياً)" />
              </div>
            </div>
          </div>
        </ACard>

        <ACard>
          <ACardHeader title="الدعم عبر واتساب" subtitle="قناة الدعم بالعربية المعروضة للعملاء" icon={<MessageCircle className="h-4 w-4" />} />
          <div className="space-y-3 p-5 pt-0">
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-slate-600">رقم واتساب الدعم (بصيغة دولية بلا +)</label>
              <AInput value={form.support_whatsapp || ''} onChange={(e) => setForm({ ...form, support_whatsapp: e.target.value })} dir="ltr" placeholder="9665xxxxxxxx" />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-slate-600">ساعات الدعم</label>
              <AInput value={form.support_hours || ''} onChange={(e) => setForm({ ...form, support_hours: e.target.value })} />
            </div>
            <AButton variant="outline" onClick={() => save()} loading={mutation.isPending} icon={<Save className="h-3.5 w-3.5" />}>حفظ إعدادات الدعم</AButton>
          </div>
        </ACard>

        <ACard>
          <ACardHeader title="جاهزية المرحلة الأولى — فاتورة" subtitle="البيانات الإلزامية للمرحلة الأولى (التوليد) — والمرحلة الثانية معلقة بصدق" icon={<Receipt className="h-4 w-4" />} />
          <div className="space-y-3 p-5 pt-0">
            <div className="grid grid-cols-2 gap-3 text-[11.5px]">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
                <p className="text-slate-500">اسم البائع القانوني</p>
                <p className="mt-0.5 font-semibold text-slate-800">{s?.seller_name || '— غير محدد'}</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
                <p className="text-slate-500">الرقم الضريبي للبائع</p>
                <p className="mt-0.5 font-semibold text-slate-800" dir="ltr">
                  {s?.seller_vat_number || '— غير محدد'}
                  {s?.seller_vat_number && <ABadge tone={/^[0-9]{15}$/.test(s.seller_vat_number) && s.seller_vat_number.startsWith('3') && s.seller_vat_number.endsWith('3') ? 'emerald' : 'amber'} className="ms-2">
                    {/^[0-9]{15}$/.test(s.seller_vat_number) && s.seller_vat_number.startsWith('3') && s.seller_vat_number.endsWith('3') ? 'صيغة نظامية' : 'صيغة غير نظامية'}
                  </ABadge>}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
                <p className="text-slate-500">نسبة الضريبة</p>
                <p className="mt-0.5 font-semibold text-slate-800">{s?.vat_rate ?? 15}%</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
                <p className="text-slate-500">ترقيم تسلسلي</p>
                <p className="mt-0.5 font-semibold text-slate-800">INV-YYYY-NNNNN · عدّاد سنوي</p>
              </div>
            </div>
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <p className="text-[11.5px] font-semibold text-slate-800">المرحلة الثانية — أساسات الربط (منفذة ومختبَرة محلياً)</p>
              <div className="mt-2 grid grid-cols-1 gap-1 text-[10.5px] text-slate-600">
                <p className="flex items-center justify-between"><span className="flex items-center gap-1.5"><CheckCircle2 className="h-3 w-3 text-emerald-600" />UUID لكل فاتورة</span><span className="text-emerald-700">منفذ</span></p>
                <p className="flex items-center justify-between"><span className="flex items-center gap-1.5"><CheckCircle2 className="h-3 w-3 text-emerald-600" />XML وفق UBL 2.1</span><span className="text-emerald-700">منفذ</span></p>
                <p className="flex items-center justify-between"><span className="flex items-center gap-1.5"><CheckCircle2 className="h-3 w-3 text-emerald-600" />سلسلة هاش الفواتير (PIH — SHA-256)</span><span className="text-emerald-700">منفذ</span></p>
                <p className="flex items-center justify-between"><span className="flex items-center gap-1.5"><AlertTriangle className="h-3 w-3 text-amber-600" />الختم التشفيري</span><span className="text-amber-700">{data?.settings?.zatca_certificate_set ? 'الشهادة محفوظة — بانتظار اختبار الختم' : 'بانتظار شهادة بوابة فاتورة'}</span></p>
                <p className="flex items-center justify-between"><span className="flex items-center gap-1.5"><AlertTriangle className="h-3 w-3 text-amber-600" />الإرسال لبوابة فاتورة</span><span className="text-amber-700">{data?.settings?.fatoora_api_url ? 'مربوطة — بانتظار اختبار الإرسال' : 'بانتظار المفاتيح'}</span></p>
              </div>
              <div className="mt-3 space-y-2">
                <div>
                  <label className="mb-1 block text-[10.5px] font-medium text-slate-600">
                    شهادة الختم (PEM) {data?.settings?.zatca_certificate_set ? <span className="text-slate-400">(محفوظة: {data.settings.zatca_certificate_masked})</span> : null}
                  </label>
                  <AInput value={zatcaCert} onChange={(e) => setZatcaCert(e.target.value)} dir="ltr" placeholder="-----BEGIN CERTIFICATE-----" />
                </div>
                <div>
                  <label className="mb-1 block text-[10.5px] font-medium text-slate-600">عنوان واجهة فاتورة (Fatoora API)</label>
                  <AInput value={form.fatoora_api_url || ''} onChange={(e) => setForm({ ...form, fatoora_api_url: e.target.value })} dir="ltr" placeholder="https://gw-fatura.zatca.gov.sa/api/v1" />
                </div>
                <div className="flex flex-wrap gap-2">
                  <AButton variant="outline" size="sm" onClick={() => save({ ...(zatcaCert ? { zatca_certificate: zatcaCert } : {}), ...(form.fatoora_api_url ? { fatoora_api_url: form.fatoora_api_url } : {}) })} loading={mutation.isPending} icon={<Save className="h-3.5 w-3.5" />}>حفظ إعدادات الربط</AButton>
                  <AButton variant="ghost" size="sm" disabled={!data?.settings?.zatca_certificate_set} onClick={() => save({ fatoora_tested: true })} icon={<CheckCircle2 className="h-3.5 w-3.5" />}>تأكيد نجاح اختبار الربط</AButton>
                </div>
              </div>
              <p className="mt-2.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[9.5px] leading-5 text-amber-800">
                لا نجزم بجاهزية الختم أو الإرسال قبل رفع شهادة الهيئة واختبار الربط فعلياً مع بوابة فاتورة.
              </p>
            </div>
          </div>
        </ACard>

        <ACard className="lg:col-span-2">
          <ACardHeader title="سجل المدفوعات" subtitle="كل محاولة دفع عبر ميسر — بما فيها المحاولات غير المكتملة" icon={<Smartphone className="h-4 w-4" />} />
          <div className="overflow-x-auto p-5 pt-0">
            <table className="w-full text-right text-[12px]">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 font-medium">الشركة</th>
                  <th className="py-2 font-medium">الفاتورة</th>
                  <th className="py-2 font-medium">الطريقة</th>
                  <th className="py-2 font-medium">المبلغ</th>
                  <th className="py-2 font-medium">الحالة</th>
                  <th className="py-2 font-medium">التاريخ</th>
                </tr>
              </thead>
              <tbody>
                {(data?.payments || []).map((p) => (
                  <tr key={p.id} className="border-b border-slate-100">
                    <td className="py-2.5 font-medium text-slate-800">{p.organization_name}</td>
                    <td className="py-2.5 text-slate-600" dir="ltr">{p.invoice_number || '—'}</td>
                    <td className="py-2.5 text-slate-600">{PAYMENT_METHOD_LABELS[p.method] || p.method}</td>
                    <td className="py-2.5 font-semibold text-slate-800" dir="ltr">{p.amount.toFixed(2)} {p.currency}</td>
                    <td className="py-2.5"><ABadge tone={(PAYMENT_STATUS_TONES[p.status] as 'amber') || 'slate'}>{p.status}</ABadge></td>
                    <td className="py-2.5 text-slate-500">{new Date(p.created_at).toLocaleDateString('ar-SA')}</td>
                  </tr>
                ))}
                {!(data?.payments || []).length && (
                  <tr><td colSpan={6} className="py-8 text-center text-slate-400">لا مدفوعات بعد</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </ACard>
      </div>
    </div>
  );
}
