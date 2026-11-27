/**
 * Extension Operations API — مساحات عمل تشغيلية مستقلة لكل إضافة مفعّلة.
 * المصدر الحقيقي: جدول extension_operations (Multi-Tenant بعزل كامل).
 * المصدر channel: phone | whatsapp | widget | manual | api (لا اختلاق).
 */

const WORKSPACE_META = {
  clinic: {
    title: 'مساحة عمليات العيادات',
    primary_action: { label: 'إضافة موعد يدوياً', action: 'create' },
    statuses: ['confirmed', 'pending', 'cancelled', 'rescheduled', 'failed'],
    status_labels: { confirmed: 'مؤكد', pending: 'بانتظار التأكيد', cancelled: 'ملغى', rescheduled: 'مُعدّل', failed: 'فشل' },
    metrics: [
      { key: 'total', label: 'إجمالي المواعيد' },
      { key: 'today', label: 'مواعيد اليوم' },
      { key: 'pending', label: 'بانتظار التأكيد' },
      { key: 'confirmed', label: 'مؤكدة' },
      { key: 'cancelled', label: 'ملغاة' },
    ],
    list_columns: ['ref', 'customer', 'phone', 'scheduled_at', 'status', 'channel', 'agent'],
    fields: [
      { key: 'customer_name', label: 'اسم المريض', type: 'text', required: true },
      { key: 'customer_phone', label: 'جوال المريض', type: 'text', required: true },
      { key: 'scheduled_at', label: 'موعد العيادة', type: 'datetime', required: true },
      { key: 'subject', label: 'الخدمة', type: 'text' },
    ],
    clinic_note: 'المواعيد الفعلية تُدار من مساحة عمل العيادات (/app/clinic) بجدول clinic_appointments — هذا العرض يقرأ سجل العمليات المرتبط.',
  },
  booking: {
    title: 'مساحة الحجوزات',
    primary_action: { label: 'إضافة حجز يدوياً', action: 'create' },
    statuses: ['new', 'confirmed', 'completed', 'canceled', 'rescheduled'],
    status_labels: { new: 'طلب جديد', confirmed: 'مؤكد', completed: 'مكتمل', canceled: 'ملغي', rescheduled: 'معاد جدولته' },
    metrics: [
      { key: 'total', label: 'إجمالي الحجوزات' },
      { key: 'today', label: 'حجوزات اليوم' },
      { key: 'new', label: 'طلبات جديدة' },
      { key: 'confirmed', label: 'مؤكدة' },
      { key: 'canceled', label: 'ملغاة' },
    ],
    list_columns: ['ref', 'customer', 'phone', 'scheduled_at', 'status', 'channel', 'agent'],
    fields: [
      { key: 'customer_name', label: 'اسم العميل', type: 'text', required: true },
      { key: 'customer_phone', label: 'جوال العميل', type: 'text', required: true },
      { key: 'scheduled_at', label: 'موعد الحجز', type: 'datetime', required: true },
      { key: 'subject', label: 'الخدمة', type: 'text' },
    ],
  },
  complaints: {
    title: 'مساحة الشكاوى',
    primary_action: { label: 'تسجيل شكوى', action: 'create' },
    statuses: ['new', 'in_progress', 'resolved', 'escalated', 'closed'],
    status_labels: { new: 'جديدة', in_progress: 'قيد المعالجة', resolved: 'محلولة', escalated: 'مصعّدة', closed: 'مغلقة' },
    metrics: [
      { key: 'total', label: 'إجمالي الشكاوى' },
      { key: 'new', label: 'جديدة' },
      { key: 'in_progress', label: 'قيد المعالجة' },
      { key: 'high', label: 'عالية الأولوية' },
      { key: 'resolved', label: 'محلولة' },
    ],
    list_columns: ['ref', 'customer', 'phone', 'subject', 'priority', 'status', 'channel'],
    fields: [
      { key: 'customer_name', label: 'اسم العميل', type: 'text', required: true },
      { key: 'customer_phone', label: 'جوال العميل', type: 'text', required: true },
      { key: 'subject', label: 'موضوع الشكوى', type: 'text', required: true },
      { key: 'priority', label: 'الأولوية', type: 'select', options: ['low', 'normal', 'high', 'urgent'] },
    ],
  },
  tickets: {
    title: 'مساحة الدعم الفني',
    primary_action: { label: 'إنشاء تذكرة', action: 'create' },
    statuses: ['open', 'in_progress', 'waiting', 'resolved', 'closed'],
    status_labels: { open: 'مفتوحة', in_progress: 'قيد المعالجة', waiting: 'بانتظار العميل', resolved: 'محلولة', closed: 'مغلقة' },
    metrics: [
      { key: 'total', label: 'إجمالي التذاكر' },
      { key: 'open', label: 'مفتوحة' },
      { key: 'in_progress', label: 'قيد المعالجة' },
      { key: 'resolved', label: 'محلولة' },
      { key: 'overdue', label: 'متأخرة' },
    ],
    list_columns: ['ref', 'customer', 'phone', 'subject', 'priority', 'status', 'channel'],
    fields: [
      { key: 'customer_name', label: 'اسم العميل', type: 'text', required: true },
      { key: 'customer_phone', label: 'جوال العميل', type: 'text', required: true },
      { key: 'subject', label: 'موضوع التذكرة', type: 'text', required: true },
      { key: 'priority', label: 'الأولوية', type: 'select', options: ['low', 'normal', 'high', 'urgent'] },
    ],
  },
  orders: {
    title: 'مساحة الطلبات',
    primary_action: null,
    statuses: ['new', 'processing', 'completed', 'canceled'],
    status_labels: { new: 'جديدة', processing: 'قيد التنفيذ', completed: 'مكتملة', canceled: 'ملغاة' },
    metrics: [
      { key: 'total', label: 'إجمالي الطلبات' },
      { key: 'new', label: 'جديدة' },
      { key: 'processing', label: 'قيد التنفيذ' },
      { key: 'completed', label: 'مكتملة' },
      { key: 'canceled', label: 'ملغاة' },
    ],
    list_columns: ['ref', 'customer', 'phone', 'subject', 'status', 'external'],
    fields: [
      { key: 'ref', label: 'رقم الطلب', type: 'text', required: true },
      { key: 'customer_name', label: 'اسم العميل', type: 'text' },
      { key: 'subject', label: 'وصف الطلب', type: 'text' },
    ],
    external_note: 'الاستعلام وتحديث الحالة يتم من النظام المصدر عند توفر التكامل — الإضافة تعرض الحالة المسجلة من قناة الاتصال.',
  },
  leads: {
    title: 'مساحة العملاء المحتملين',
    primary_action: { label: 'تسجيل عميل محتمل', action: 'create' },
    statuses: ['new', 'contacted', 'qualified', 'assigned', 'converted', 'lost'],
    status_labels: { new: 'جديد', contacted: 'تم التواصل', qualified: 'مؤهل', assigned: 'محوّل للمبيعات', converted: 'تحقق', lost: 'مفقود' },
    metrics: [
      { key: 'total', label: 'إجمالي العملاء المحتملين' },
      { key: 'new', label: 'جدد' },
      { key: 'qualified', label: 'مؤهلون' },
      { key: 'assigned', label: 'محوّلون للمبيعات' },
      { key: 'converted', label: 'تحققوا' },
    ],
    list_columns: ['ref', 'customer', 'phone', 'subject', 'status', 'channel', 'agent'],
    fields: [
      { key: 'customer_name', label: 'اسم العميل', type: 'text', required: true },
      { key: 'customer_phone', label: 'جوال العميل', type: 'text', required: true },
      { key: 'subject', label: 'الاهتمام', type: 'text' },
      { key: 'detail_source', label: 'المصدر', type: 'select', options: ['مكالمة', 'واتساب', 'موقع', 'يدوي'] },
    ],
  },
};

const CHANNEL_LABELS = {
  phone: 'مكالمة هاتفية',
  whatsapp: 'WhatsApp',
  widget: 'Website Widget',
  manual: 'إجراء يدوي',
  api: 'API خارجي',
};

export function getWorkspaceMeta(code) {
  return WORKSPACE_META[code] || null;
}

export function getChannelLabel(channel) {
  return CHANNEL_LABELS[channel] || channel || '—';
}

export function buildMetrics(rows, code) {
  const meta = WORKSPACE_META[code];
  if (!meta) return [];
  const out = {};
  for (const m of meta.metrics) out[m.key] = 0;
  for (const r of rows || []) {
    if (r.status && out[r.status] != null) out[r.status] += 1;
    out.total = (out.total || 0) + 1;
  }
  // مقاييس مشتقة صادقة
  if (code === 'booking') {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today); tomorrow.setDate(tomorrow.getDate() + 1);
    out.today = (rows || []).filter((r) => r.scheduled_at && new Date(r.scheduled_at) >= today && new Date(r.scheduled_at) < tomorrow).length;
  }
  if (code === 'complaints') out.high = (rows || []).filter((r) => r.priority === 'high' || r.priority === 'urgent').length;
  if (code === 'tickets') {
    const now = Date.now();
    out.overdue = (rows || []).filter((r) => (r.status === 'open' || r.status === 'in_progress') && r.created_at && now - new Date(r.created_at).getTime() > 24 * 3600 * 1000).length;
  }
  return meta.metrics.map((m) => ({ ...m, value: out[m.key] || 0 }));
}

export default { getWorkspaceMeta, getChannelLabel, buildMetrics, WORKSPACE_META, CHANNEL_LABELS };
