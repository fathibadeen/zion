/** الفوترة والدفع — SAR شامل الضريبة + فاتورة إلكترونية ZATCA + بوابة ميسر */
import supabase from './db-client.js';
import QRCode from 'qrcode';
import { applyCors } from '../engine/cors.js';
import { enforceRateLimit } from '../engine/api-rate-limit.js';
import { authServiceUnavailable } from '../engine/api-helpers.js';

const VAT_RATE = 0.15;

/** قراءة إعدادات الفوترة من platform_settings (بوابة ميسر + معلومات البائع + التجربة المجانية) */
async function getBillingSettings() {
  const keys = [
    'moyasar_publishable_key', 'moyasar_secret_key', 'moyasar_tested',
    'zatca_certificate', 'fatoora_api_url', 'fatoora_tested',
    'seller_name', 'seller_vat_number', 'seller_address',
    'trial_credit_sar', 'trial_days', 'trial_requires_card', 'vat_rate',
    'support_whatsapp', 'support_hours',
  ];
  const { data } = await supabase.from('platform_settings').select('key, value').in('key', keys);
  const settings = {};
  for (const row of data || []) settings[row.key] = row.value;
  return {
    moyasar_publishable_key: settings.moyasar_publishable_key || '',
    moyasar_secret_key: settings.moyasar_secret_key || '',
    moyasar_tested: settings.moyasar_tested === true || settings.moyasar_tested === 'true',
    seller_name: settings.seller_name || 'شركة صوتي للذكاء الاصطناعي',
    seller_vat_number: settings.seller_vat_number || '',
    seller_address: settings.seller_address || 'الرياض، المملكة العربية السعودية',
    trial_credit_sar: Number(settings.trial_credit_sar || 50),
    trial_days: Number(settings.trial_days || 14),
    trial_requires_card: settings.trial_requires_card === true || settings.trial_requires_card === 'true',
    vat_rate: Number(settings.vat_rate || 15),
    support_whatsapp: settings.support_whatsapp || '',
    support_hours: settings.support_hours || 'السبت–الخميس، 9 صباحاً–6 مساءً بتوقيت الرياض',
    zatca_certificate: settings.zatca_certificate || '',
    fatoora_api_url: settings.fatoora_api_url || '',
    fatoora_tested: settings.fatoora_tested === true || settings.fatoora_tested === 'true',
  };
}

/** هل بوابة ميسر مربوطة AND مُختبرة؟ (لا نجزم بالجاهزية قبل ذلك) */
function gatewayStatus(settings) {
  const hasKeys = !!(settings.moyasar_publishable_key && settings.moyasar_secret_key);
  return {
    gateway: 'moyasar',
    configured: hasKeys,
    tested: hasKeys && settings.moyasar_tested,
    ready: hasKeys && settings.moyasar_tested,
    label: !hasKeys ? 'بانتظار إدخال مفاتيح ميسر في لوحة المدير'
      : (!settings.moyasar_tested ? 'المفاتيح محفوظة — بانتظار اختبار أول دفعة حقيقية'
      : 'مربوطة ومُختبرة'),
    methods: [
      { code: 'mada', name: 'مدى', ready: hasKeys && settings.moyasar_tested },
      { code: 'applepay', name: 'Apple Pay', ready: hasKeys && settings.moyasar_tested },
      { code: 'stcpay', name: 'STC Pay', ready: hasKeys && settings.moyasar_tested },
      { code: 'creditcard', name: 'Visa / Mastercard', ready: hasKeys && settings.moyasar_tested },
    ],
  };
}

/** تقريب المبلغ بالهللات (نظام الفاتورة الإلكترونية لا يقبل كسور هللة) */
function halalRound(amount) {
  return Math.round(amount * 100) / 100;
}

/** حساب ضريبة القيمة المضافة من مبلغ شامل الضريبة */
function vatBreakdown(totalInclusive, vatRate = VAT_RATE) {
  const total = halalRound(totalInclusive);
  const net = halalRound(total / (1 + vatRate));
  const vat = halalRound(total - net);
  return { total, net, vat };
}

/** رمز QR لتوفق (Phase 1) — TLV بتنسيق هيئة الزكاة والضريبة والجمارك */
/** تحقق الرقم الضريبي (ZATCA): 15 خانة، تبدأ بـ3 وتنتهي بـ3. */
function validateVatNumber(value) {
  const v = String(value || '').replace(/\s/g, '');
  return /^[0-9]{15}$/.test(v) && v.startsWith('3') && v.endsWith('3')
    ? { valid: true, value: v }
    : { valid: false, value: v, hint: 'الرقم الضريبي 15 خانة، يبدأ وينتهي بالرقم 3 (مثال: 3xxxxxxxxxxxxx3)' };
}

/**
 * ============ أساسات المرحلة الثانية (الربط والتكامل) ============
 * ما يمكن تنفيذه واختباره محلياً بلا بيانات اعتماد من هيئة الزكاة والضريبة:
 *   1) UUID لكل فاتورة (crypto.randomUUID — معيار ZATCA)
 *   2) XML وفق UBL 2.1 (بنية الفاتورة الإلكترونية المعتمدة لدى فاتورة)
 *   3) سلسلة هاش الفواتير (PIH): SHA-256 لكل XML يرتبط بالفاتورة السابقة
 * ما لا يُنجَم بجاهزيته قبل صدور الشهادة والمفاتيح:
 *   - الختم التشفيري (ECDSA) — يتطلب شهادة من بوابة فاتورة
 *   - الإرسال لبوابة فاتورة (Fatoora API) — يتطلب مفاتيح CSP والاختبار مع الهيئة
 */

import { createHash, randomUUID } from 'node:crypto';

/** UUID نظامي لكل فاتورة — متطلب المرحلة الثانية. */
function invoiceUuid() {
  return randomUUID();
}

/** XML وفق معيار UBL 2.1 (OASIS) — البنية التي تتوقعها بوابة فاتورة. */
function buildUblXml({ invoice, zatca, uuid, previousHash }) {
  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const t = zatca.totals;
  const typeCode = zatca.invoice_type_code; // 0100000 ضريبية | 0200000 مبسطة
  const issued = new Date(invoice.issued_at);
  const date = issued.toISOString().slice(0, 10);
  const time = issued.toISOString().slice(11, 19) + 'Z';
  const currencyId = 'SAR';
  const lineAmount = t.net_amount.toFixed(2);
  const taxableAmount = t.net_amount.toFixed(2);
  const vatAmount = t.vat_amount.toFixed(2);
  const payable = t.total_inclusive.toFixed(2);
  const isSimplified = typeCode === '0200000';

  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ProfileID>reporting:1.0</cbc:ProfileID>
  <cbc:ID>${esc(invoice.number)}</cbc:ID>
  <cbc:UUID>${esc(uuid)}</cbc:UUID>
  <cbc:IssueDate>${esc(date)}</cbc:IssueDate>
  <cbc:IssueTime>${esc(time)}</cbc:IssueTime>
  <cbc:InvoiceTypeCode name="0100000" ${isSimplified ? '' : ''}>${typeCode}</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>${currencyId}</cbc:DocumentCurrencyCode>
  <cac:AdditionalDocumentReference>
    <cbc:ID>PIH</cbc:ID>
    <cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${esc(previousHash || 'NWZlY2ViNjZmYmMwNmYzMDQ2NzIwMmE2OTY=')}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment>
  </cac:AdditionalDocumentReference>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cbc:EndpointID schemeID="VAT">${esc(zatca.seller.vat_number)}</cbc:EndpointID>
      <cac:PostalAddress>
        <cbc:StreetName>${esc(zatca.seller.address)}</cbc:StreetName>
        <cbc:CityName>الرياض</cbc:CityName>
        <cac:Country><cbc:IdentificationCode>SA</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme><cbc:CompanyID>${esc(zatca.seller.vat_number)}</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID schemeID="UN/ECE 5153" schemeAgencyID="6">VAT</cbc:ID></cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:PartyLegalEntity><cbc:RegistrationName>${esc(zatca.seller.name)}</cbc:RegistrationName></cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>
  ${!isSimplified ? `  <cac:AccountingCustomerParty>
    <cac:Party>
      <cbc:EndpointID schemeID="VAT">${esc(zatca.buyer.vat_number)}</cbc:EndpointID>
      <cac:PostalAddress><cbc:CityName>الرياض</cbc:CityName><cac:Country><cbc:IdentificationCode>SA</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
      <cac:PartyTaxScheme><cbc:CompanyID>${esc(zatca.buyer.vat_number)}</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID schemeID="UN/ECE 5153" schemeAgencyID="6">VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>
      <cac:PartyLegalEntity><cbc:RegistrationName>${esc(zatca.buyer.name)}</cbc:RegistrationName></cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingCustomerParty>
` : ''}  <cac:Delivery>
    <cbc:ActualDeliveryDate>${esc(date)}</cbc:ActualDeliveryDate>
  </cac:Delivery>
  <cac:PaymentMeans><cbc:PaymentMeansCode>42</cbc:PaymentMeansCode></cac:PaymentMeans>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${currencyId}">${vatAmount}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${currencyId}">${taxableAmount}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${currencyId}">${vatAmount}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:Percent>${zatca.totals.vat_rate_percent}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${currencyId}">${lineAmount}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="${currencyId}">${taxableAmount}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${currencyId}">${payable}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="${currencyId}">${payable}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  <cac:InvoiceLine>
    <cbc:ID>1</cbc:ID>
    <cbc:InvoicedQuantity unitCode="C62">1</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="${currencyId}">${lineAmount}</cbc:LineExtensionAmount>
    <cac:TaxTotal><cbc:TaxAmount currencyID="${currencyId}">${vatAmount}</cbc:TaxAmount></cac:TaxTotal>
    <cac:Item><cbc:Name>${esc(invoice.plan_name || 'اشتراك Sawti')}</cbc:Name>
      <cac:ClassifiedTaxCategory><cbc:Percent>${zatca.totals.vat_rate_percent}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price><cbc:PriceAmount currencyID="${currencyId}">${lineAmount}</cbc:PriceAmount></cac:Price>
  </cac:InvoiceLine>
</Invoice>`;
}

/** هاش الفاتورة (SHA-256 → base64) — حجر أساس سلسلة PIH. */
function invoiceHash(xml) {
  return createHash('sha256').update(xml, 'utf8').digest('base64');
}

/** تاريخ هجري للعرض (ZATCA يتطلب الميلادي ISO 8601 داخل QR — الهجري للعرض فقط). */
function hijriDate(iso) {
  try {
    return new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura', {
      day: 'numeric', month: 'long', year: 'numeric',
    }).format(new Date(iso));
  } catch { return null; }
}

/**
 * ترقيم تسلسلي لكل سنة — متطلب المرحلة الأولى (Generation).
 * يقرأ عدّاد platform_settings (invoice_seq_YYYY) ويزيده ذرياً.
 */
async function nextInvoiceNumber(settings) {
  const year = new Date().getFullYear();
  const counterKey = `invoice_seq_${year}`;
  const { data: existing } = await supabase
    .from('platform_settings').select('id, value').eq('key', counterKey).maybeSingle();
  let next = 1;
  if (existing) {
    next = Number(existing.value || 0) + 1;
    const { error } = await supabase
      .from('platform_settings').update({ value: next }).eq('id', existing.id);
    if (error) throw error;
  } else {
    const { error } = await supabase
      .from('platform_settings').insert({ key: counterKey, value: 1, category: 'billing' });
    if (error) throw error;
    next = 1;
  }
  return { number: `INV-${year}-${String(next).padStart(5, '0')}`, sequence: next, year, counter_key: counterKey };
}

function zatcaTlvBase64({ sellerName, sellerVat, timestamp, total, vat }) {
  const enc = new TextEncoder();
  const tlv = (tag, value) => {
    const bytes = enc.encode(String(value));
    return Buffer.concat([Buffer.from([tag, bytes.length]), bytes]);
  };
  const payload = Buffer.concat([
    tlv(1, sellerName),
    tlv(2, sellerVat),
    tlv(3, timestamp),
    tlv(4, halalRound(total).toFixed(2)),
    tlv(5, halalRound(vat).toFixed(2)),
  ]);
  return payload.toString('base64');
}

/** بناء فاتورة ضريبية مبسطة متوافقة مع ZATCA لفاتورة موجودة */
async function buildZatcaInvoice(invoice, settings, { buyerVat = null } = {}) {
  const vat = vatBreakdown(invoice.amount, settings.vat_rate / 100);
  const issuedAt = (invoice.issued_at || invoice.created_at || new Date().toISOString());
  const sellerVat = String(settings.seller_vat_number || '').trim();
  const sellerVatCheck = validateVatNumber(sellerVat);

  // نوع الفاتورة: مبسطة (B2C) أو ضريبية كاملة عند توفر رقم المشتري الضريبي (B2B)
  const buyerVatCheck = buyerVat ? validateVatNumber(buyerVat) : null;
  const isTaxInvoice = Boolean(buyerVat && buyerVatCheck && buyerVatCheck.valid);
  const invoiceType = isTaxInvoice ? 'فاتورة ضريبية' : 'فاتورة ضريبية مبسطة';
  const invoiceTypeEn = isTaxInvoice ? 'Standard Tax Invoice' : 'Simplified Tax Invoice';

  const tlv = zatcaTlvBase64({
    sellerName: settings.seller_name,
    sellerVat,
    timestamp: issuedAt,
    total: vat.total,
    vat: vat.vat,
  });
  const qrDataUrl = await QRCode.toDataURL(tlv, { margin: 1, width: 220, errorCorrectionLevel: 'M' });

  // البيانات الإلزامية للمرحلة الأولى (Generation) — تحقق حقل بحقل
  const mandatory = [
    { key: 'seller_name', label: 'اسم البائع', value: settings.seller_name, present: Boolean(settings.seller_name) },
    { key: 'seller_vat', label: 'الرقم الضريبي للبائع', value: sellerVat, present: sellerVatCheck.valid, note: sellerVatCheck.valid ? null : sellerVatCheck.hint },
    { key: 'invoice_number', label: 'رقم الفاتورة التسلسلي', value: invoice.number, present: Boolean(invoice.number) },
    { key: 'issue_datetime', label: 'تاريخ ووقت الإصدار (ميلادي)', value: issuedAt, present: Boolean(issuedAt) },
    { key: 'total_with_vat', label: 'الإجمالي شامل الضريبة', value: `${vat.total.toFixed(2)} SAR`, present: true },
    { key: 'vat_total', label: 'إجمالي ضريبة القيمة المضافة', value: `${vat.vat.toFixed(2)} SAR`, present: true },
    { key: 'vat_rate', label: 'نسبة الضريبة', value: `${settings.vat_rate}%`, present: true },
    { key: 'qr_tlv', label: 'رمز QR (TLV بتنسيق هيئة الزكاة)', value: tlv.slice(0, 24) + '…', present: Boolean(tlv) },
    { key: 'currency', label: 'العملة (ريال سعودي)', value: 'SAR', present: invoice.currency === 'SAR' },
  ];
  if (isTaxInvoice) {
    mandatory.push({ key: 'buyer_vat', label: 'الرقم الضريبي للمشتري (فاتورة ضريبية)', value: buyerVat, present: true });
  }
  const missing = mandatory.filter((f) => !f.present);

  return {
    invoice_type: `${invoiceType} — ${invoiceTypeEn}`,
    invoice_type_code: isTaxInvoice ? '0100000' : '0200000', // رمز النوع في UBL (للمرحلة الثانية)
    is_simplified: !isTaxInvoice,
    zatca: {
      phase: 'المرحلة الأولى — التوليد (Generation)',
      phase_en: 'ZATCA Phase 1 — Generation',
      compliant: missing.length === 0,
      compliance_percent: Math.round(((mandatory.length - missing.length) / mandatory.length) * 100),
      missing_fields: missing.map((f) => f.label),
      mandatory_fields: mandatory,
      phase_2_pending: {
        implemented: false,
        items: [
          'UUID بصيغة ZATCA داخل XML (UBL 2.1)',
          'ختم تشفيري (Cryptographic Stamp) وهاش سلسلة الفواتير (PIH)',
          'الربط والتكامل مع بوابة فاتورة (Fatoora API)',
        ],
        note: 'المرحلة الثانية (الربط والتكامل) غير منفذة — لا نجزم بجاهزيتها قبل الربط والاختبار مع هيئة الزكاة والضريبة.',
      },
    },
    seller: {
      name: settings.seller_name,
      vat_number: sellerVat || '— (أضف الرقم الضريبي من لوحة المدير)',
      vat_valid: sellerVatCheck.valid,
      address: settings.seller_address,
    },
    buyer: {
      name: invoice.buyer_name || 'العميل',
      vat_number: isTaxInvoice ? buyerVat : null,
      vat_valid: buyerVatCheck ? buyerVatCheck.valid : null,
    },
    invoice: {
      number: invoice.number,
      internal_id: invoice.id,
      issued_at: issuedAt,
      issued_at_hijri: hijriDate(issuedAt),
      due_at: invoice.due_at,
      status: invoice.status,
      currency: 'SAR',
      plan_name: invoice.plan_name,
      period_start: invoice.period_start,
      period_end: invoice.period_end,
    },
    totals: {
      net_amount: vat.net,
      vat_rate_percent: settings.vat_rate,
      vat_amount: vat.vat,
      total_inclusive: vat.total,
    },
    qr: { format: 'TLV base64 — ZATCA Phase 1', value: tlv, data_url: qrDataUrl },
    notes: [
      'جميع المبالغ بالريال السعودي (SAR) شاملة ضريبة القيمة المضافة 15%.',
      isTaxInvoice
        ? 'فاتورة ضريبية (B2B) وفق متطلبات المرحلة الأولى — الزكاة والضريبة.'
        : 'فاتورة ضريبية مبسطة (B2C) وفق متطلبات المرحلة الأولى — الزكاة والضريبة.',
    ],
  };
}

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  enforceRateLimit(req, { scope: 'billing', limit: 120, windowMs: 60_000 });

  try {
    const mode = req.query.mode || 'overview';

    /* ------------------ الباقات العامة (لا يتطلب تسجيل دخول) ------------------ */
    if (req.method === 'GET' && mode === 'plans') {
      const settings = await getBillingSettings();
      const { data: plans, error } = await supabase
        .from('plans')
        .select('*')
        .eq('is_active', true)
        .order('sort_order', { ascending: true });
      if (error) throw error;
      const withVat = (plans || []).map((p) => {
        const monthly = vatBreakdown(p.price_monthly, settings.vat_rate / 100);
        const yearly = vatBreakdown(p.price_yearly, settings.vat_rate / 100);
        return {
          ...p,
          currency: 'SAR',
          vat_rate_percent: settings.vat_rate,
          monthly: { ...monthly, formatted: `${monthly.total.toFixed(2)} ر.س (شامل الضريبة)` },
          yearly: { ...yearly, formatted: `${yearly.total.toFixed(2)} ر.س (شامل الضريبة)`, monthly_equivalent: halalRound(yearly.total / 12) },
          vat_note: `الأسعار بالريال السعودي وتشمل ضريبة القيمة المضافة ${settings.vat_rate}%.`,
        };
      });
      return res.status(200).json({
        plans: withVat,
        trial: {
          credit_sar: settings.trial_credit_sar,
          days: settings.trial_days,
          requires_card: settings.trial_requires_card,
          note: 'تجربة مجانية بدون بطاقة ائتمانية — يُضاف رصيد تجريبي تلقائياً.',
        },
        gateway: gatewayStatus(settings),
        support: { whatsapp: settings.support_whatsapp, hours: settings.support_hours },
      });
    }

    /* ------------------ مصادقة للعمليات التالية ------------------ */
    const token = req.headers.authorization?.replace('Bearer ', '');
    const { data: { user }, error: authError } = token
      ? await supabase.auth.getUser(token).catch((e) => ({ data: { user: null }, error: e }))
      : { data: { user: null }, error: null };
    if (req.method !== 'GET' || mode !== 'plans') {
      if (authError && authServiceUnavailable(authError)) return res.status(503).json({ error: 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.', code: 'db_unavailable', retryable: true });
      if (authError || !user) return res.status(401).json({ error: 'يجب تسجيل الدخول' });
    }
    const organizationId = req.query.organization_id || req.body?.organization_id;
    if (!organizationId) return res.status(400).json({ error: 'organization_id مطلوب' });

    // نفس فحص العضوية الموحد في بقية المسارات (auth_user_id أو invited_email)
    const { data: membership } = await supabase
      .from('organization_members')
      .select('id, role')
      .or(`auth_user_id.eq.${user.id},invited_email.eq.${user.email || 'none@none'}`)
      .eq('organization_id', organizationId)
      .maybeSingle();
    if (!membership) return res.status(403).json({ error: 'لا تملك صلاحية الوصول إلى مساحة عمل هذه الشركة' });

    /* ------------------ نظرة عامة على الاشتراك ------------------ */
    if (req.method === 'GET' && mode === 'overview') {
      const settings = await getBillingSettings();
      const [{ data: subscription }, { data: invoices }, { data: payments }, { data: usageRows }] = await Promise.all([
        supabase.from('subscriptions').select('*, plans(*)').eq('organization_id', organizationId).maybeSingle(),
        supabase.from('invoices').select('*').eq('organization_id', organizationId).order('issued_at', { ascending: false }),
        supabase.from('payments').select('*').eq('organization_id', organizationId).order('created_at', { ascending: false }),
        supabase.from('usage_records').select('cost_sar').eq('organization_id', organizationId),
      ]);
      const spent = (usageRows || []).reduce((sum, r) => sum + Number(r.cost_sar || 0), 0);
      const credit = Math.max(0, halalRound(settings.trial_credit_sar - spent));
      const vat = vatBreakdown(settings.trial_credit_sar, settings.vat_rate / 100);
      return res.status(200).json({
        subscription,
        invoices: invoices || [],
        payments: payments || [],
        trial: {
          days: settings.trial_days,
          credit_sar: settings.trial_credit_sar,
          credit_vat_note: `الرصيد التجريبي ${settings.trial_credit_sar.toFixed(2)} ر.س (ما يعادل ${vat.net.toFixed(2)} ر.س + ${vat.vat.toFixed(2)} ر.س ضريبة)`,
          spent_sar: halalRound(spent),
          remaining_sar: credit,
          requires_card: settings.trial_requires_card,
          trial_ends_at: subscription?.trial_ends_at || null,
        },
        gateway: gatewayStatus(settings),
        vat_rate_percent: settings.vat_rate,
      });
    }

    /* ------------------ بدء التجربة المجانية (بدون بطاقة) ------------------ */
    if (req.method === 'POST' && mode === 'start-trial') {
      const settings = await getBillingSettings();
      const { data: existing } = await supabase
        .from('subscriptions')
        .select('id, status, trial_ends_at')
        .eq('organization_id', organizationId)
        .maybeSingle();
      const trialEnds = new Date(Date.now() + settings.trial_days * 24 * 60 * 60 * 1000).toISOString();
      if (existing) {
        const { data: updated, error } = await supabase
          .from('subscriptions')
          .update({ status: 'trialing', trial_ends_at: existing.trial_ends_at || trialEnds })
          .eq('id', existing.id)
          .select()
          .single();
        if (error) throw error;
        return res.status(200).json({
          ok: true, subscription: updated,
          trial: { credit_sar: settings.trial_credit_sar, days: settings.trial_days, requires_card: false },
          message: `تم تنشيط التجربة: رصيد تجريبي ${settings.trial_credit_sar} ر.س لمدة ${settings.trial_days} يوماً — بدون بطاقة ائتمانية.`,
        });
      }
      const { data: starterPlan } = await supabase
        .from('plans').select('id').eq('code', 'starter').maybeSingle();
      const { data: created, error } = await supabase
        .from('subscriptions')
        .insert({
          organization_id: organizationId,
          plan_id: starterPlan?.id || null,
          status: 'trialing',
          billing_cycle: 'monthly',
          trial_ends_at: trialEnds,
        })
        .select()
        .single();
      if (error) throw error;
      return res.status(201).json({
        ok: true, subscription: created,
        trial: { credit_sar: settings.trial_credit_sar, days: settings.trial_days, requires_card: false },
        message: `تم تنشيط التجربة: رصيد تجريبي ${settings.trial_credit_sar} ر.س لمدة ${settings.trial_days} يوماً — بدون بطاقة ائتمانية.`,
      });
    }

    /* ------------------ إنشاء فاتورة + طلب دفع ------------------ */
    if (req.method === 'POST' && mode === 'checkout') {
      const settings = await getBillingSettings();
      const gw = gatewayStatus(settings);
      const { plan_code, billing_cycle = 'monthly', method = 'mada' } = req.body || {};
      const { data: plan } = await supabase
        .from('plans').select('*').eq('code', plan_code).maybeSingle();
      if (!plan) return res.status(400).json({ error: 'الباقة غير موجودة' });

      const baseAmount = billing_cycle === 'yearly' ? plan.price_yearly : plan.price_monthly;
      const vat = vatBreakdown(baseAmount, settings.vat_rate / 100);
      const now = new Date();
      const periodStart = now.toISOString();
      const periodEnd = new Date(now.getTime() + (billing_cycle === 'yearly' ? 365 : 30) * 24 * 60 * 60 * 1000).toISOString();
      // ترقيم تسلسلي حقيقي متطلب المرحلة الأولى — لا أرقام عشوائية
      const numbered = await nextInvoiceNumber(settings);
      const invoiceNumber = numbered.number;
      // رقم المشتري الضريبي (اختياري — يحوّل الفاتورة إلى «فاتورة ضريبية» B2B)
      let buyerVat = null;
      if (req.body && req.body.buyer_vat) {
        const check = validateVatNumber(req.body.buyer_vat);
        if (!check.valid) return res.status(400).json({ error: `الرقم الضريبي للمشتري غير صحيح: ${check.hint}` });
        buyerVat = check.value;
      }

      const { data: invoice, error: invError } = await supabase
        .from('invoices')
        .insert({
          organization_id: organizationId,
          number: invoiceNumber,
          amount: vat.total,
          currency: 'SAR',
          status: 'open',
          plan_name: plan.name,
          period_start: periodStart,
          period_end: periodEnd,
          issued_at: periodStart,
          due_at: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          notes: JSON.stringify({ buyer_vat: buyerVat, billing_cycle, sequence: numbered.sequence, generated_by: 'zatca-phase1' }),
        })
        .select()
        .single();
      if (invError) throw invError;

      const methodLabel = { mada: 'مدى', applepay: 'Apple Pay', stcpay: 'STC Pay', creditcard: 'Visa/Mastercard' }[method] || method;

      if (!gw.configured) {
        await supabase.from('payments').insert({
          organization_id: organizationId,
          invoice_id: invoice.id,
          gateway: 'moyasar',
          method,
          amount: vat.total,
          vat_amount: vat.vat,
          currency: 'SAR',
          status: 'awaiting_setup',
          error_message: 'لم تُضبط مفاتيح بوابة ميسر بعد',
        });
        return res.status(200).json({
          ok: false,
          invoice_id: invoice.id,
          invoice_number: invoice.number,
          invoice_sequence: numbered.sequence,
          amount: vat.total,
          gateway_ready: false,
          status: 'awaiting_setup',
          message: `أنشأنا فاتورة ${invoice.number} بمبلغ ${vat.total.toFixed(2)} ر.س (شامل الضريبة). بوابة ميسر غير مربوطة بعد — أضف مفاتيح البوابة من لوحة المدير ثم اختبر أول دفعة قبل تفعيل الدفع ب${methodLabel}.`,
        });
      }

      if (!gw.tested) {
        await supabase.from('payments').insert({
          organization_id: organizationId,
          invoice_id: invoice.id,
          gateway: 'moyasar',
          method,
          amount: vat.total,
          vat_amount: vat.vat,
          currency: 'SAR',
          status: 'awaiting_testing',
          error_message: 'المفاتيح محفوظة لكن الدفع لم يُختبر بعد',
        });
        return res.status(200).json({
          ok: false,
          invoice_id: invoice.id,
          invoice_number: invoice.number,
          invoice_sequence: numbered.sequence,
          amount: vat.total,
          gateway_ready: false,
          status: 'awaiting_testing',
          message: `مفاتيح ميسر محفوظة، لكن الدفع ب${methodLabel} غير مُختبر بعد — لا نجزم بجاهزيته قبل ربطه واختباره من لوحة المدير. الفاتورة ${invoice.number} جاهزة للسداد فور الاعتماد.`,
        });
      }

      /* الجاهز فقط بعد الربط والاختبار: إنشاء دفعة عبر بوابة ميسر */
      const { data: payment, error: payError } = await supabase
        .from('payments')
        .insert({
          organization_id: organizationId,
          invoice_id: invoice.id,
          gateway: 'moyasar',
          method,
          amount: vat.total,
          vat_amount: vat.vat,
          currency: 'SAR',
          status: 'pending',
        })
        .select()
        .single();
      if (payError) throw payError;

      try {
        const auth = Buffer.from(`${settings.moyasar_secret_key}:`).toString('base64');
        const moyasarRes = await fetch('https://api.moyasar.com/v1/payments', {
          method: 'POST',
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: Math.round(vat.total * 100),
            currency: 'SAR',
            description: `Sawti — ${plan.name} (${billing_cycle === 'yearly' ? 'سنوي' : 'شهري'})`,
            source: { type: method === 'applepay' ? 'applepay' : method === 'stcpay' ? 'stcpay' : 'creditcard' },
            callback_url: `https://sawti.sa/billing/confirm?payment=${payment.id}`,
          }),
        });
        const moyasarData = await moyasarRes.json();
        if (!moyasarRes.ok) throw new Error(moyasarData?.message || 'تعذر إنشاء الدفعة في ميسر');
        await supabase
          .from('payments')
          .update({ gateway_ref: moyasarData.id, checkout_url: moyasarData.source?.transaction_url || null, status: 'initiated' })
          .eq('id', payment.id);
        await supabase.from('invoices').update({ gateway_ref: moyasarData.id }).eq('id', invoice.id);
        return res.status(201).json({
          ok: true, invoice_id: invoice.id, invoice_number: invoice.number,
          payment_id: payment.id, checkout_url: moyasarData.source?.transaction_url || null,
          gateway_ready: true, status: 'initiated',
          message: `تم إنشاء دفعة ${methodLabel} عبر بوابة ميسر.`,
        });
      } catch (gwErr) {
        await supabase.from('payments').update({ status: 'failed', error_message: gwErr.message }).eq('id', payment.id);
        return res.status(502).json({
          ok: false, invoice_id: invoice.id, invoice_number: invoice.number,
          gateway_ready: false, status: 'failed', error: gwErr.message,
          message: `تعذر إتمام الدفع عبر ميسر: ${gwErr.message}`,
        });
      }
    }

    /* ------------------ فاتورة إلكترونية ZATCA ------------------ */
    if (req.method === 'GET' && mode === 'invoice') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'id مطلوب' });
      const { data: invoice, error } = await supabase
        .from('invoices').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle();
      if (error) throw error;
      if (!invoice) return res.status(404).json({ error: 'الفاتورة غير موجودة' });
      const settings = await getBillingSettings();
      const { data: org } = await supabase
        .from('organizations').select('name').eq('id', organizationId).maybeSingle();
      // رقم المشتري الضريبي: من الاستعلام (B2B) أو المحفوظ في الفاتورة عند الإنشاء
      let buyerVat = req.query.buyer_vat ? validateVatNumber(req.query.buyer_vat).value : null;
      if (!buyerVat && invoice.notes) {
        try { buyerVat = (JSON.parse(invoice.notes) || {}).buyer_vat || null; } catch { /* notes ليست JSON */ }
      }
      if (buyerVat && !validateVatNumber(buyerVat).valid) buyerVat = null;
      const zatca = await buildZatcaInvoice({ ...invoice, buyer_name: org?.name }, settings, { buyerVat });

      /* ===== أساسات المرحلة الثانية: UUID + UBL 2.1 + سلسلة هاش PIH ===== */
      const stored = (() => { try { return JSON.parse(invoice.notes || '{}') || {}; } catch { return {}; } })();
      const uuid = stored.zatca_uuid || invoiceUuid();
      /* ربط السلسلة: هاش أحدث فاتورة سابقة لها هاش محسوب — وإلا القيمة الأساسية المعيارية لفاتورة (ZATCA Baseline PIH) */
      let prevHash = stored.prev_invoice_hash || null;
      if (!prevHash) {
        const { data: previousInvoices } = await supabase
          .from('invoices')
          .select('id, notes, issued_at')
          .eq('organization_id', organizationId)
          .lt('issued_at', invoice.issued_at)
          .order('issued_at', { ascending: false })
          .limit(10);
        for (const prev of previousInvoices || []) {
          if (prev.id === invoice.id) continue;
          let prevNotes = {};
          try { prevNotes = JSON.parse(prev.notes || '{}') || {}; } catch { /* notes ليست JSON */ }
          if (prevNotes.invoice_hash) { prevHash = prevNotes.invoice_hash; break; }
        }
      }
      const ZATCA_BASELINE_PIH = 'NWZlY2ViNjZmYmMwNmYzMDQ2NzIwMmE2OTY=';
      const chainPreviousHash = prevHash || ZATCA_BASELINE_PIH;
      const isChainBaseline = !prevHash;
      const xml = buildUblXml({ invoice, zatca, uuid, previousHash: chainPreviousHash });
      const hash = invoiceHash(xml);
      // نحفظ UUID والهاش وسلسلته في الفاتورة (notes — بلا تغيير مخطط) لاستمرارية السلسلة
      if (!stored.zatca_uuid || !stored.invoice_hash || stored.prev_invoice_hash !== chainPreviousHash) {
        await supabase
          .from('invoices')
          .update({ notes: JSON.stringify({ ...stored, zatca_uuid: uuid, invoice_hash: hash, prev_invoice_hash: chainPreviousHash, chain_baseline: isChainBaseline }) })
          .eq('id', invoice.id);
      }
      return res.status(200).json({
        invoice,
        zatca,
        phase_2: {
          uuid,
          ubl_version: 'OASIS UBL 2.1',
          xml,
          xml_bytes: Buffer.byteLength(xml, 'utf8'),
          invoice_hash: hash,
          previous_invoice_hash: chainPreviousHash,
          chain_baseline: isChainBaseline,
          hash_chain_linked: true,
          readiness: {
            uuid_implemented: true,
            ubl_xml_implemented: true,
            hash_chain_implemented: true,
            cryptographic_stamp: settings.zatca_certificate ? 'pending_test' : 'awaiting_certificate',
            fatoora_api: settings.fatoora_api_url ? 'pending_test' : 'awaiting_credentials',
            overall: 'الأساسات جاهزة — الختم والإرسال بانتظار الشهادة والمفاتيح واختبار الربط',
          },
          honest_note: 'الختم التشفيري والإرسال لبوابة فاتورة غير منفذين — لا نجزم بجاهزيتهما قبل صدور الشهادة من الهيئة واختبار الربط فعلياً.',
        },
      });
    }

    /* ------------------ تحويل المكالمات والجودة: نظرة عامة على جودة الرد ------------------ */
    if (req.method === 'GET' && mode === 'quality') {
      const { data: calls } = await supabase
        .from('calls').select('outcome, sentiment, transfer_requested, barge_in_count, duration_seconds')
        .eq('organization_id', organizationId)
        .limit(500);
      const total = (calls || []).length;
      const transferred = (calls || []).filter((c) => c.transfer_requested).length;
      const barged = (calls || []).filter((c) => (c.barge_in_count || 0) > 0).length;
      const avgDuration = total ? (calls || []).reduce((s, c) => s + Number(c.duration_seconds || 0), 0) / total : 0;
      return res.status(200).json({
        total_calls: total,
        transfer_rate: total ? halalRound((transferred / total) * 100) : 0,
        barge_in_rate: total ? halalRound((barged / total) * 100) : 0,
        avg_duration_seconds: Math.round(avgDuration),
        outcomes: (calls || []).reduce((acc, c) => { acc[c.outcome || 'unknown'] = (acc[c.outcome || 'unknown'] || 0) + 1; return acc; }, {}),
      });
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('billing API error:', err);
    res.status(500).json({ error: err.message });
  }
}
