/**
 * Extensions Engine — سجل مستقل تماماً عن Voice Engine (لا يُعدَّل محرك الصوت).
 * البنية: Registry + Config + Tool Calling + API Adapters + Webhooks +
 *          Permissions + Execution Logs + Error Handling + Multi-Tenant.
 *
 * المبدأ الصادق: الإضافة تُنفّذ ما تدعمه البنية الحالية فعلاً؛ أي ربط خارجي
 * (Google Calendar / CRM / ERP ...) يظهر بحالة Not Connected ولا يُدّعى عمله.
 * الحجز يُحفظ فعلياً في extension_operations — ولا يُعاد نجاح إلا بعد نجاح الحفظ.
 */

import { randomUUID } from 'crypto';
import {
  computeAvailableSlots as clinicSlots, createAppointment, rescheduleAppointment,
  cancelAppointment, findPatientAppointments, getClinic,
} from '../clinic/core.js';
import { isCancelled } from '../clinic/reminders.js';
import {
  getLogisticsSettings, getShipmentForCaller, decidePolicy, idemKeyFor, shipmentStatusInfo,
} from '../logistics/core.js';

const REGISTRY = [
  {
    code: 'booking',
    name: 'المواعيد والحجوزات',
    category: 'operations',
    icon: 'CalendarCheck',
    supports_phone: true, supports_whatsapp: true, supports_widget: true,
    requires_external: false,
    description: 'عرض المواعيد المتاحة، الحجز والتعديل والإلغاء والتأكيد والتذكير — التخزين داخلي (extension_operations)، وربط Google Calendar أو نظام خارجي عند توفره يظهر بحالة Not Connected.',
    fields: [
      { key: 'business_hours', label: 'ساعات العمل', type: 'text', required: true, help: 'مثال: 09:00-21:00' },
      { key: 'slot_minutes', label: 'مدة الموعد (دقيقة)', type: 'number', required: true, default: 30 },
      { key: 'reminder_hours', label: 'التذكير قبل (ساعة)', type: 'number', default: 2 },
      { key: 'branches', label: 'الفروع', type: 'text', help: 'مثال: فرع العليا, فرع الملز' },
      { key: 'doctors', label: 'الأطباء (اسم: تخصص: فرع)', type: 'text', help: 'مثال: د. أحمد:باطنة:العليا, د. نورة:جلدية:الملز' },
      { key: 'cancellation_policy', label: 'سياسة الإلغاء', type: 'text', help: 'مثال: الإلغاء قبل 3 ساعات بدون رسوم' },
    ],
    permissions: [
      { key: 'view_slots', label: 'عرض المتاح', sensitive: false, required: true },
      { key: 'create_booking', label: 'حجز موعد', sensitive: false, required: true },
      { key: 'reschedule_booking', label: 'تعديل موعد', sensitive: false },
      { key: 'cancel_booking', label: 'إلغاء موعد', sensitive: true, confirmation: 'تأكيد الإلغاء مع العميل إلزامي' },
      { key: 'sync_external', label: 'مزامنة تقويم خارجي', sensitive: true, requires_external: true, external_provider: 'Google Calendar / iCal feed' },
      { key: 'appointment_search', label: 'بحث موعد', sensitive: false, required: true },
      { key: 'confirm_appointment', label: 'تأكيد موعد', sensitive: false, required: true },
      { key: 'reschedule_appointment', label: 'تعديل موعد', sensitive: false, required: true },
      { key: 'cancel_appointment', label: 'إلغاء موعد', sensitive: true, confirmation: 'تأكيد المريض الصريح إلزامي قبل الإلغاء' },
    ],
    tools: [
      { name: 'list_available_slots', description: 'عرض المواعيد المتاحة لليوم/الأسبوع (محسوبة فعلياً من ساعات العمل مستثنياً المحجوز)', inputs: ['date'], optional_inputs: ['branch', 'doctor'] },
      { name: 'book_appointment', description: 'حجز موعد وتأكيده (يُحفظ فعلياً بعد تأكيد العميل)', inputs: ['date', 'time', 'customer_name', 'customer_phone'], optional_inputs: ['branch', 'doctor', 'specialty', 'service', 'idempotency_key'] },
      { name: 'appointment_search', description: 'البحث عن موعد قائم برقم المرجع أو برقم جوال المريض (يكفي أحدهما)', inputs: [], optional_inputs: ['booking_ref', 'customer_phone'] },
      { name: 'reschedule_appointment', description: 'تعديل موعد قائم إلى وقت جديد (يتطلب تحقق المريض بجواله المسجل + تأكيده)', inputs: ['booking_ref', 'new_date', 'new_time', 'customer_phone'] },
      { name: 'cancel_appointment', description: 'إلغاء موعد (يتطلب تحقق المريض بجواله المسجل + تأكيداً صريحاً)', inputs: ['booking_ref', 'reason', 'customer_phone'] },
      { name: 'confirm_appointment', description: 'تأكيد موعد من قبل المريض (يحوّل الحالة من pending إلى confirmed)', inputs: ['booking_ref'], optional_inputs: ['customer_phone'] },
    ],
  },
  {
    code: 'clinic',
    name: 'عمليات العيادات المهيكلة',
    category: 'operations',
    icon: 'Stethoscope',
    supports_phone: true, supports_whatsapp: true, supports_widget: true,
    requires_external: false,
    description: 'عمليات العيادة من الجداول المهيكلة (clinics/branches/doctors/services/patients/appointments): معلومات العيادة والفروع والأطباء والخدمات والأسعار، وبحث/حجز/تعديل/إلغاء المواعيد مع تحقق هوية المريض ومنع الحجز المزدوج على الخادم، وسجل أحداث دورة حياة كل موعد. مصدر الحقيقة للمواعيد: جدول clinic_appointments.',
    fields: [],
    permissions: [
      { key: 'answer_questions', label: 'الإجابة عن أسئلة العيادة' },
      { key: 'show_services', label: 'عرض الخدمات' },
      { key: 'show_prices', label: 'عرض الأسعار' },
      { key: 'search_appointments', label: 'بحث المواعيد' },
      { key: 'create_appointment', label: 'إنشاء موعد' },
      { key: 'reschedule_appointment', label: 'تعديل موعد' },
      { key: 'cancel_appointment', label: 'إلغاء موعد' },
      { key: 'accept_complaints', label: 'استقبال الشكاوى' },
      { key: 'human_handoff', label: 'التحويل لموظف' },
    ],
    tools: [
      { name: 'clinic.get_profile', description: 'الملف التعريفي للعيادة', inputs: [] },
      { name: 'clinic.get_hours', description: 'أوقات العمل من ساعات الفروع', inputs: [] },
      { name: 'clinic.get_branches', description: 'الفروع والعناوين', inputs: [] },
      { name: 'clinic.list_services', description: 'الخدمات والأقسام', inputs: [] },
      { name: 'clinic.get_prices', description: 'الأسعار من جدول الخدمات', inputs: [] },
      { name: 'clinic.list_doctors', description: 'الأطباء والتخصصات من قاعدة البيانات', inputs: [] },
      { name: 'clinic.get_doctor_details', description: 'تفاصيل طبيب بالاسم', inputs: ['name'] },
      { name: 'clinic.list_specialties', description: 'التخصصات المتاحة فعلياً', inputs: [] },
      { name: 'appointment.get_available_slots', description: 'أوقات متاحة محسوبة من الدوام ناقص المحجوز (الفرع الأول نشطاً إن لم يُحدد)', inputs: ['date'], severity: 'low' },
      { name: 'appointment.search', description: 'مواعيد مريض بعد تحقق الهوية (بجواله المسجل)', inputs: ['phone'], severity: 'medium' },
      { name: 'appointment.create', description: 'إنشاء موعد (confirmed/pending حسب الصلاحية) مع منع تصادم على الخادم — الفرع/الطبيب/الخدمة اختيارية وتُحل داخلياً', inputs: ['date', 'time', 'patient_name', 'patient_phone'], optional_inputs: ['branch_id', 'doctor_id', 'service_id'], severity: 'high', requires_approval: 'booking_policy' },
      { name: 'appointment.reschedule', description: 'تعديل موعد بعد تحقق الهوية (الجوال المسجل إلزامي) وتوفر الوقت', inputs: ['appointment_id', 'new_date', 'new_time', 'patient_phone'], severity: 'high' },
      { name: 'appointment.cancel', description: 'إلغاء موعد بعد تحقق الهوية (الجوال المسجل إلزامي) والسياسة', inputs: ['appointment_id', 'patient_phone'], severity: 'high' },
      { name: 'patient.search', description: 'بحث مريض داخلي (بجواله)', inputs: ['phone'], severity: 'medium' },
      { name: 'complaint.create', description: 'تسجيل شكوى مريض', inputs: ['summary', 'phone'], severity: 'medium' },
      { name: 'complaint.get_status', description: 'حالة شكوى', inputs: ['ref'], severity: 'low' },
      { name: 'handoff.create', description: 'تحويل لموظف مع ملخص وسبب', inputs: ['reason', 'summary'], severity: 'medium' },
      { name: 'handoff.get_status', description: 'حالة تحويل', inputs: ['ref'], severity: 'low' },
    ],
  },
  {
    code: 'logistics',
    name: 'عمليات الشحن واللوجستيات',
    category: 'operations',
    icon: 'Truck',
    supports_phone: true, supports_whatsapp: true, supports_widget: true,
    requires_external: true,
    external_provider: 'نظام الشحن المرتبط (Sheets/API/Webhooks)',
    description: 'استعلام وتتبع الشحنات، إنشاء شحنة جديدة، تعديل وإلغاء بحسب السياسة المرنة وحالة الشحنة — عبر مصدر البيانات المرتبط في التكاملات (لا بيانات وهمية). القرار (تلقائي/موافقة/ممنوع) قابل للضبط من إعدادات مساحة اللوجستيات.',
    fields: [],
    permissions: [
      { key: 'shipment_search', label: 'الاستعلام عن الشحنات' },
      { key: 'shipment_create', label: 'إنشاء شحنة جديدة' },
      { key: 'shipment_update', label: 'تعديل بيانات شحنة' },
      { key: 'shipment_cancel', label: 'إلغاء شحنة' },
      { key: 'shipment_reschedule', label: 'طلب تغيير موعد التوصيل' },
      { key: 'shipment_note', label: 'تسجيل ملاحظة على الشحنة' },
      { key: 'human_handoff', label: 'التحويل لموظف' },
    ],
    tools: [
      { name: 'shipment.search', description: 'البحث عن شحنة برقمها مع تحقق هوية المتصل', inputs: ['reference'], severity: 'medium' },
      { name: 'shipment.get_details', description: 'تفاصيل الشحنة وحالتها وموعد التسليم ورابط التتبع — من المصدر فقط', inputs: ['reference'], severity: 'medium' },
      { name: 'shipment.create', description: 'إنشاء شحنة جديدة عبر المصدر بعد جمع الحقول وتأكيد العميل', inputs: ['customer_name', 'customer_phone', 'origin', 'destination'], optional_inputs: ['sender_name', 'sender_phone', 'type', 'weight', 'pieces', 'cod_amount', 'notes'], severity: 'high' },
      { name: 'shipment.update', description: 'تعديل حقل مسموح في شحنة بحسب السياسة وحالة الشحنة', inputs: ['reference', 'field', 'new_value'], severity: 'high' },
      { name: 'shipment.cancel', description: 'إلغاء شحنة بعد التحقق والسياسة وتأكيد العميل', inputs: ['reference'], severity: 'high' },
      { name: 'shipment.reschedule', description: 'طلب تغيير موعد التوصيل عند دعم المصدر', inputs: ['reference', 'new_date'], severity: 'high' },
      { name: 'shipment.note', description: 'تسجيل ملاحظة أو شكوى مرتبطة بشحنة', inputs: ['reference'], severity: 'low' },
      { name: 'handoff.create', description: 'تحويل المحادثة لموظف مع سبب وملخص', inputs: ['reason'], severity: 'medium' },
    ],
  },
  {
    code: 'complaints',
    name: 'الشكاوى',
    category: 'support',
    icon: 'MessageSquareWarning',
    supports_phone: true, supports_whatsapp: true, supports_widget: true,
    requires_external: false,
    description: 'تسجيل الشكوى وتصنيفها وتحديد أولويتها وإصدار رقم مرجعي وتحويلها ومتابعتها وتحديثات الحالة — كاملة داخلياً.',
    fields: [
      { key: 'categories', label: 'التصنيفات (مفصولة بفاصلة)', type: 'text', required: true, default: 'خدمة, تأخير, فواتير, جودة, أخرى' },
      { key: 'escalation_threshold', label: 'حد التحويل للأولوية العاجلة', type: 'text', default: 'high' },
    ],
    permissions: [
      { key: 'create_complaint', label: 'تسجيل شكوى', sensitive: false, required: true },
      { key: 'categorize', label: 'تصنيف وتحديد أولوية', sensitive: false },
      { key: 'escalate', label: 'التحويل للجهة المختصة', sensitive: false, required: true },
      { key: 'update_complaint', label: 'تحديث حالة الشكوى', sensitive: false },
    ],
    tools: [
      { name: 'file_complaint', description: 'تسجيل شكوى برقم مرجعي (يُحفظ فعلياً)', inputs: ['category', 'priority', 'description', 'customer_phone'] },
      { name: 'update_complaint', description: 'تحديث حالة/إضافة متابعة', inputs: ['ref', 'status', 'note'] },
    ],
  },
  {
    code: 'tickets',
    name: 'تذاكر الدعم',
    category: 'support',
    icon: 'Ticket',
    supports_phone: true, supports_whatsapp: true, supports_widget: true,
    requires_external: false,
    description: 'إنشاء تذكرة وتصنيفها وتحديد أولويتها ومتابعتها والتصعيد البشري — تُخزن داخلياً وتظهر في سجل العمليات.',
    fields: [
      { key: 'default_priority', label: 'الأولوية الافتراضية', type: 'select', options: ['low', 'normal', 'high'], default: 'normal' },
      { key: 'sla_hours', label: 'هدف الاستجابة (ساعة)', type: 'number', default: 24 },
    ],
    permissions: [
      { key: 'create_ticket', label: 'إنشاء تذكرة', sensitive: false, required: true },
      { key: 'escalate_human', label: 'تصعيد لموظف بشري', sensitive: false, required: true },
      { key: 'close_ticket', label: 'إغلاق تذكرة', sensitive: true, confirmation: 'إغلاق التذكرة يتطلب تأكيد العميل' },
    ],
    tools: [
      { name: 'create_ticket', description: 'إنشاء تذكرة دعم مصنفة (تُحفظ فعلياً)', inputs: ['subject', 'type', 'priority'] },
      { name: 'escalate_to_human', description: 'تحويل التذكرة لموظف', inputs: ['ticket_ref', 'reason'] },
    ],
  },
  {
    code: 'orders',
    name: 'الطلبات',
    category: 'commerce',
    icon: 'ShoppingBag',
    supports_phone: true, supports_whatsapp: true, supports_widget: false,
    requires_external: true,
    external_provider: 'نظام طلبات خارجي (REST API)',
    description: 'استعلام وإنشاء وتعديل وإلغاء الطلبات — يعمل عبر REST API خارجي فقط: عند عدم ربطه تظهر الإضافة بحالة Not Connected ولا يُدّعى عملها.',
    fields: [
      { key: 'api_base_url', label: 'API Base URL', type: 'url', required: true },
      { key: 'api_key', label: 'API Key', type: 'secret', required: true },
    ],
    permissions: [
      { key: 'query_order', label: 'استعلام طلب', sensitive: false, required: true },
      { key: 'create_order', label: 'إنشاء طلب', sensitive: true, requires_external: true },
      { key: 'modify_order', label: 'تعديل/إلغاء طلب', sensitive: true, confirmation: 'بحسب صلاحيات النظام الخارجي', requires_external: true },
    ],
    tools: [
      { name: 'query_order', description: 'استعلام حالة طلب بمعرّفه', inputs: ['order_ref'] },
    ],
  },
  {
    code: 'leads',
    name: 'العملاء المحتملون',
    category: 'sales',
    icon: 'UserPlus',
    supports_phone: true, supports_whatsapp: true, supports_widget: true,
    requires_external: false,
    description: 'تسجيل بيانات العميل المحتمل والاهتمام والمصدر وتحويله للمبيعات — الربط مع CRM خارجي متاح عبر إعداد API بحالة Not Connected حتى الربط.',
    fields: [
      { key: 'sources', label: 'المصادر (مفصولة بفاصلة)', type: 'text', default: 'مكالمة, واتساب, موقع' },
      { key: 'crm_api_url', label: 'CRM API URL (اختياري)', type: 'url' },
      { key: 'crm_api_key', label: 'CRM API Key (اختياري)', type: 'secret' },
    ],
    permissions: [
      { key: 'capture_lead', label: 'تسجيل عميل محتمل', sensitive: false, required: true },
      { key: 'assign_sales', label: 'تحويل للمبيعات', sensitive: false, required: true },
      { key: 'push_to_crm', label: 'إرسال إلى CRM', sensitive: true, requires_external: true, external_provider: 'CRM (REST API)' },
    ],
    tools: [
      { name: 'capture_lead', description: 'تسجيل عميل محتمل (يُحفظ فعلياً)', inputs: ['name', 'phone', 'interest', 'source'] },
    ],
  },
  {
    code: 'payments',
    name: 'الدفع والفواتير (فاتورة)',
    category: 'finance',
    icon: 'Receipt',
    supports_phone: false, supports_whatsapp: true, supports_widget: true,
    requires_external: false,
    description: 'إصدار فواتير ضريبية من المحادثة وفق المرحلة الأولى لهيئة الزكاة والضريبة: ترقيم تسلسلي INV-YYYY-NNNNN، ضريبة 15% مفصّلة، ورمز QR بتقنية TLV. تشمل أساسات المرحلة الثانية (UBL 2.1 + UUID + سلسلة هاش PIH) — أما الختم التشفيري والإرسال لبوابة فاتورة فبانتظار شهادة الهيئة ومفاتيح الربط.',
    fields: [
      { key: 'vat_rate', label: 'نسبة ضريبة القيمة المضافة %', type: 'number', required: true, default: 15 },
      { key: 'seller_vat_number', label: 'الرقم الضريبي للبائع (15 خانة)', type: 'text', required: true, help: 'تبدأ وتنتهي بالرقم 3 — يظهر داخل QR الفاتورة' },
      { key: 'default_description', label: 'وصف البند الافتراضي', type: 'text', default: 'خدمة صوتي' },
    ],
    permissions: [
      { key: 'create_invoice', label: 'إصدار فاتورة', sensitive: false, required: true },
      { key: 'view_invoice', label: 'استعلام فاتورة', sensitive: false },
      { key: 'issue_credit_note', label: 'إصدار إشعار دائن', sensitive: true, confirmation: 'تأكيد العميل إلزامي قبل الإصدار' },
      { key: 'submit_fatoora', label: 'الإرسال لبوابة فاتورة', sensitive: true, requires_external: true, external_provider: 'ZATCA Fatoora API — يتطلب شهادة الهيئة' },
    ],
    tools: [
      { name: 'create_invoice', description: 'إصدار فاتورة ضريبية فورية (ترقيم تسلسلي + ضريبة 15% + QR TLV)', inputs: ['customer_name', 'amount'], optional_inputs: ['description', 'buyer_vat'] },
      { name: 'get_invoice_status', description: 'استعلام فاتورة برقمها (الحالة والمبلغ وسلسلة الهاش)', inputs: ['invoice_ref'] },
      { name: 'issue_credit_note', description: 'إصدار إشعار دائن لفاتورة (يتطلب تأكيد العميل)', inputs: ['invoice_ref'], optional_inputs: ['reason'] },
    ],
  },
  {
    code: 'ops_assistant',
    name: 'المساعد اللوجستي (AI والتنفيذ)',
    category: 'operations',
    icon: 'Wand2',
    supports_phone: false, supports_whatsapp: true, supports_widget: true,
    requires_external: false,
    description: 'تحويل تعليمات الموظفين النصية إلى خطة عمليات وتنفيذها عبر أدوات الإضافات المفعّلة: تصنيف خطورة لكل خطوة، موافقة بشرية إلزامية قبل العمليات الحساسة، منع تكرار التنفيذ (Idempotency)، معالجة المهل، وسجل يكتب النتيجة الفعلية لكل محاولة. العمليات المتاحة تُحدد من الإضافات المفعّلة فقط — لا أداة خارج السجل.',
    fields: [
      { key: 'default_channel', label: 'القناة الافتراضية للتعليمات', type: 'text', default: 'widget', help: 'مصدر التعليم: widget / whatsapp' },
      { key: 'auto_plan', label: 'بناء الخطة تلقائياً من تعليمات المحادثة', type: 'boolean', default: false },
    ],
    permissions: [
      { key: 'plan_operations', label: 'بناء خطة عمليات من تعليم نصي', sensitive: false, required: true },
      { key: 'execute_plan', label: 'تنفيذ الخطوات الجاهزة', sensitive: false, required: true },
      { key: 'approve_step', label: 'الموافقة على خطوة حساسة', sensitive: true, confirmation: 'قرار الموافقة البشرية يُسجَّل باسم الموظف — لا موافقة افتراضية' },
      { key: 'read_execution_log', label: 'قراءة سجل التنفيذ والتشخيص', sensitive: false },
    ],
    tools: [
      { name: 'plan_from_instruction', description: 'بناء خطة عمليات من تعليم نصي (لا يُنفّذ شيئاً)', inputs: ['instruction'] },
      { name: 'execute_ops_plan', description: 'تنفيذ الخطوات الجاهزة من خطة محفوظة (الموافقة والتكرار والمهل تُدار بمحرك التنفيذ)', inputs: ['plan_id'] },
    ],
  },
  {
    code: 'human_handover',
    name: 'التحويل إلى موظف بشري',
    category: 'operations',
    icon: 'PhoneForwarded',
    supports_phone: true, supports_whatsapp: true, supports_widget: true,
    requires_external: false,
    description: 'تحويل المكالمات والمحادثات لموظف مع ملخص المحادثة وسبب التحويل — يعمل فوق قنوات المنصة الفعلية.',
    fields: [
      { key: 'destinations', label: 'جهات التحويل (من إعدادات التحويل)', type: 'readonly', default: 'من صفحة الإعدادات ← أرقام التحويل' },
      { key: 'include_summary', label: 'إرفاق ملخص المحادثة', type: 'boolean', default: true },
    ],
    permissions: [
      { key: 'transfer_call', label: 'تحويل مكالمة', sensitive: true, required: true },
      { key: 'transfer_chat', label: 'تحويل محادثة', sensitive: false, required: true },
    ],
    tools: [
      { name: 'handover_to_human', description: 'تحويل لموظف بشري: يسجل سبب التحويل وملخصاً موجزاً للمحادثة ويحفظ سجل تحويل حقيقي — لا يُدّعى انضمام موظف إلا بعد تحويل فعلي', inputs: ['reason'], optional_inputs: ['summary', 'destination', 'priority', 'conversation_summary'] },
    ],
  },
  {
    code: 'feedback',
    name: 'التقييمات',
    category: 'insights',
    icon: 'Star',
    supports_phone: true, supports_whatsapp: true, supports_widget: true,
    requires_external: false,
    description: 'تقييم الخدمة (1-5)، الرضا، الملاحظات، وتقارير التقييم — كامل داخلياً.',
    fields: [
      { key: 'question', label: 'سؤال التقييم', type: 'text', default: 'كيف كانت تجربتك معي اليوم؟' },
    ],
    permissions: [
      { key: 'request_feedback', label: 'طلب تقييم', sensitive: false, required: true },
      { key: 'view_reports', label: 'عرض تقارير التقييم', sensitive: false },
    ],
    tools: [
      { name: 'collect_feedback', description: 'تسجيل تقييم وملاحظة (يُحفظ فعلياً)', inputs: ['rating', 'note'] },
    ],
  },
];

const FUTURE_EXTENSIONS = [
  { code: 'payment_gateway', name: 'استقبال المدفوعات (بوابة)', category: 'finance', note: 'تتطلب مفتاح بوابة (ميسر) واختبار دفعة حقيقية قبل الجزم بالجاهزية' },
  { code: 'kyc', name: 'التحقق من الهوية', category: 'security', note: 'Adapter + Webhook جاهزان في البنية' },
  { code: 'sms', name: 'الرسائل النصية', category: 'messaging', note: 'Provider Adapter قابل للتبديل' },
  { code: 'email', name: 'البريد الإلكتروني', category: 'messaging', note: 'Provider Adapter قابل للتبديل' },
  { code: 'crm', name: 'CRM', category: 'integrations', note: 'REST Adapter + Permissions' },
  { code: 'erp', name: 'ERP', category: 'integrations', note: 'REST Adapter + Permissions' },
  { code: 'shipping', name: 'الشحن والتوصيل', category: 'logistics', note: 'REST Adapter' },
  { code: 'custom', name: 'أنظمة خاصة', category: 'integrations', note: 'API Adapter مخصص + Webhooks' },
];

const CATEGORIES = {
  operations: 'العمليات', support: 'الدعم', commerce: 'التجارة', sales: 'المبيعات',
  insights: 'التحليلات', finance: 'المالية', messaging: 'المراسلة', security: 'الأمان',
  integrations: 'التكاملات', logistics: 'الخدمات اللوجستية',
};

export function getRegistry() { return REGISTRY.map((e) => ({ ...e })); }
export function getExtension(code) { return REGISTRY.find((e) => e.code === code) || null; }
export function getCategories() { return CATEGORIES; }
export function getFutureExtensions() { return FUTURE_EXTENSIONS; }

/** حساب المواعيد المتاحة فعلياً من ساعات العمل + المواعيد المحجوزة (لا قائمة ثابتة) */
export function computeAvailableSlots({ businessHours = '09:00-21:00', slotMinutes = 30, bookedSlots = [], date }) {
  const raw = String(businessHours || '').replace(/[صصباحاً]|م|مساءً]/g, '').replace(/[،\s]+/g, ' ').trim();
  let h1 = 0, m1 = 0, h2 = 0, m2 = 0;
  // 09:00-21:00
  let m = raw.match(/(\d{1,2}):(\d{2})\D+(\d{1,2}):(\d{2})/);
  if (m) { h1 = +m[1]; m1 = +m[2]; h2 = +m[3]; m2 = +m[4]; }
  else {
    // 9-21 أو 9:00 إلى 21 أو من 9 حتى 21
    const s2 = raw.match(/(\d{1,2})(?::(\d{2}))?\D+(\d{1,2})(?::(\d{2}))?/);
    if (!s2) return { ok: false, message: 'صيغة ساعات العمل غير صحيحة (استخدم 09:00-21:00 أو 9-21)' };
    h1 = +s2[1]; m1 = +(s2[2] || 0); h2 = +s2[3]; m2 = +(s2[4] || 0);
  }
  let start = h1 * 60 + m1; const end = h2 * 60 + m2;
  const slots = [];
  for (let t = start; t + slotMinutes <= end; t += slotMinutes) {
    const hh = String(Math.floor(t / 60)).padStart(2, '0');
    const mm = String(t % 60).padStart(2, '0');
    const label = `${hh}:${mm}`;
    if (!bookedSlots.includes(label)) slots.push(label);
  }
  return { ok: true, slots: slots.length ? slots : [], note: 'محسوبة من ساعات العمل المضبوطة في إعدادات الإضافة، مع استثناء المحجوز' };
}

/**
 * Tool Calling — لا يستدعي الوكيل إلا الأدوات المصرّح بها.
 */
export function resolveToolCall({ config, agentId, channel, toolName, toolInput, confirmed }) {
  const ext = getExtension(config.extension_code);
  if (!ext) return { ok: false, code: 'unknown_extension', message: 'إضافة غير معروفة' };
  if (config.status !== 'enabled') return { ok: false, code: 'extension_disabled', message: 'الإضافة غير مفعّلة لهذه الشركة' };
  if (config.agent_id && agentId && config.agent_id !== agentId) {
    return { ok: false, code: 'agent_mismatch', message: 'الإضافة مربوطة بوكيل آخر' };
  }
  let allowed = Array.isArray(config.allowed_channels) ? config.allowed_channels.filter(Boolean) : [];
  if (!allowed.length) allowed = ['phone', 'whatsapp', 'widget']; // سلوك افتراضي آمن عند غياب الإعداد
  if (channel && !allowed.includes(channel)) {
    return { ok: false, code: 'channel_not_allowed', message: `القناة ${channel} غير مصرّح بها لهذه الإضافة` };
  }
  const tool = ext.tools.find((t) => t.name === toolName);
  if (!tool) return { ok: false, code: 'unknown_tool', message: 'أداة غير معروفة لهذه الإضافة' };
  const perm = ext.permissions.find((p) => p.key === tool.name || p.key.startsWith(toolName.split('_')[0]));
  const requiredPerm = (config.permissions || []).map((p) => (typeof p === 'string' ? p : p.key));
  if (perm && requiredPerm.length && !requiredPerm.includes(perm.key)) {
    return { ok: false, code: 'permission_missing', message: `الصلاحية «${perm.label}» غير ممنوحة للوكيل` };
  }
  if (perm && perm.sensitive && !confirmed) {
    return { ok: false, code: 'requires_confirmation', message: `${perm.label}: عملية حساسة تتطلب تأكيد العميل`, requires_human_approval: true };
  }
  const required = tool.inputs || [];
  const optional = tool.optional_inputs || [];
  const missing = required.filter((f) => !toolInput || toolInput[f] == null || String(toolInput[f]).trim() === '');
  if (missing.length) {
    return { ok: false, code: 'missing_fields', message: `بيانات مطلوبة ناقصة: ${missing.join('، ')}`, missing, optional_fields: optional };
  }
  const externalNeeded = ext.requires_external || (perm && perm.requires_external);
  const externalStatus = config.external_status || (externalNeeded ? 'not_connected' : 'not_applicable');
  if (externalNeeded && externalStatus !== 'connected') {
    return { ok: false, code: 'external_not_connected', message: `هذه الأداة تتطلب ربط ${ext.external_provider || 'خدمة خارجية'} — الحالة: غير مربوطة`, requires_external: true };
  }
  return { ok: true, ext, tool, permission: perm || null };
}

/**
 * التنفيذ الداخلي — الحجز يُحفظ فعلياً في extension_operations.
 * لا يُعاد نجاح إلا بعد نجاح الحفظ (reliability by design).
 */
export async function executeInternalTool({ extCode, toolName, toolInput, ctx, supabase, log }) {
  const ext = getExtension(extCode);
  if (!ext) return { ok: false, message: 'إضافة غير معروفة' };
  const organizationId = ctx?.organization_id;
  const agentId = ctx?.agent_id || null;
  const channel = ctx?.channel || 'phone';

  /* ---------- الحجوزات ---------- */
  if (extCode === 'booking') {
    /* §9 توحيد العمليات: إذا كانت للشركة عيادة مهيكلة، هذا المصدر الوحيد للمواعيد.
       أدوات الحجز تعمل عليه مباشرة (سجل واحد يظهر في مساحة العيادة فوراً) —
       ولا يُنشأ جدول/سجل مواعيد ثانٍ للوكيل. عند غياب عيادة مهيكلة يُستخدم المسار العام كما هو. */
    const unifiedClinic = await getClinic(supabase, organizationId, null);
    if (unifiedClinic && ['list_available_slots', 'book_appointment', 'reschedule_appointment', 'cancel_appointment', 'search_appointment'].includes(toolName)) {
      const U = unifiedClinic.id;
      if (toolName === 'list_available_slots') {
        const r = await clinicSlots(supabase, { organizationId, clinicId: U, date: toolInput.date, branchId: toolInput.branch_id, doctorId: toolInput.doctor_id, serviceId: toolInput.service_id });
        if (!r.ok) return { ok: false, code: r.code, honest_reply: r.honest_reason || 'تعذّر جلب الأوقات المتاحة حالياً' };
        if (!(r.slots || []).length) return { ok: true, slots: [], honest_reply: r.honest_reason || 'لا أوقات متاحة في هذا اليوم' };
        return { ok: true, provider: 'internal', slots: r.slots, branch: r.branch, honest_reply: 'الأوقات المتاحة: ' + r.slots.join('، ') };
      }
      if (toolName === 'book_appointment') {
        const r = await createAppointment(supabase, {
          organizationId, clinicId: U, date: toolInput.date, time: toolInput.time,
          patientName: toolInput.customer_name, patientPhone: toolInput.customer_phone,
          channel, source: 'agent_booking', actor: 'agent',
          idempotency_key: toolInput.idempotency_key,
        });
        await log?.({ result: r.ok ? 'success' : (r.code === 'slot_taken' ? 'rejected' : 'failed'), action: 'booking.book_appointment', detail: { unified: 'clinic_appointments', code: r.code || null, ref: r.ref || null } });
        return { ok: r.ok, code: r.code, status: r.status, ref: r.ref, when: r.when, alternatives: r.alternatives, honest_reply: r.honest_reply || r.message };
      }
      if (toolName === 'search_appointment') {
        const r = await findPatientAppointments(supabase, { organizationId, clinicId: U, phone: toolInput.customer_phone || toolInput.phone, name: toolInput.customer_name || toolInput.name });
        return { ok: r.ok, code: r.code, appointments: r.appointments, honest_reply: r.honest_reply || r.message };
      }
      // reschedule/cancel: نبني على بحث موحد ثم نعيد استخدام نواة العيادة
      const found = await findPatientAppointments(supabase, { organizationId, clinicId: U, phone: toolInput.customer_phone || toolInput.phone, name: toolInput.customer_name });
      const target = found.ok ? (found.appointments || [])[0] : null;
      if (toolName === 'reschedule_appointment') {
        if (!target) return { ok: false, code: 'not_found', honest_reply: found.honest_reply || 'ما لقيت حجزاً بهذه البيانات' };
        const [nd, nt] = String(toolInput.new_time || toolInput.new_date || '').split(' ');
        const r = await rescheduleAppointment(supabase, {
          organizationId, clinicId: U, appointmentId: target.id,
          newDate: toolInput.new_date || toolInput.date, newTime: toolInput.new_time || toolInput.time,
          patientPhone: toolInput.customer_phone || toolInput.phone,
        });
        return { ok: r.ok, code: r.code, when: r.when, alternatives: r.alternatives, honest_reply: r.honest_reply || r.message };
      }
      if (toolName === 'cancel_appointment') {
        if (!target) return { ok: false, code: 'not_found', honest_reply: found.honest_reply || 'ما لقيت حجزاً بهذه البيانات' };
        const r = await cancelAppointment(supabase, { organizationId, clinicId: U, appointmentId: target.id, patientPhone: toolInput.customer_phone || toolInput.phone, reason: toolInput.reason });
        return { ok: r.ok, code: r.code, honest_reply: r.honest_reply || r.message };
      }
    }

    if (toolName === 'list_available_slots') {
      // احسب المتاح من الإعدادات الفعلية مستبعداً المحجوز من DB
      let businessHours = '09:00-21:00'; let slotMinutes = 30;
      const { data: cfg } = await supabase.from('extension_settings')
        .select('config').eq('organization_id', organizationId).eq('extension_code', 'booking').maybeSingle();
      if (cfg?.config) {
        businessHours = cfg.config.business_hours || businessHours;
        slotMinutes = Number(cfg.config.slot_minutes) || slotMinutes;
      }
      const { data: booked } = await supabase.from('extension_operations')
        .select('detail').eq('organization_id', organizationId).eq('extension_code', 'booking').neq('status', 'canceled').neq('status', 'cancelled');
      const bookedSlots = (booked || []).map((r) => r.detail?.time).filter(Boolean);
      const res = computeAvailableSlots({ businessHours, slotMinutes, bookedSlots, date: toolInput.date });
      return { ok: res.ok, provider: 'internal', ...res };
    }

    if (toolName === 'book_appointment') {
      // 1.5) Idempotency: إعادة إرسال نفس الحجز (شبكة/إعادة محاولة) لا تنشئ مكرراً
      const idemKey = String(toolInput.idempotency_key || `${organizationId}:${toolInput.customer_phone}:${toolInput.date}:${toolInput.time}`);
      const { data: dupRecent } = await supabase.from('extension_operations')
        .select('id, ref, detail').eq('organization_id', organizationId).eq('extension_code', 'booking')
        .eq('customer_phone', String(toolInput.customer_phone || '').trim())
        .gte('created_at', new Date(Date.now() - 10 * 60 * 1000).toISOString())
        .limit(10);
      const sameBooking = (dupRecent || []).find((r) =>
        (toolInput.idempotency_key && String(r.detail?.idempotency_key || '') === String(toolInput.idempotency_key)) ||
        (String(r.detail?.date || '') === String(toolInput.date || '') && String(r.detail?.time || '') === String(toolInput.time || '')));
      if (sameBooking) {
        return { ok: true, provider: 'internal', idempotent: true, ref: sameBooking.ref,
          message: `حجزك مسجّل مسبقاً بنفس التفاصيل — المرجع ${sameBooking.ref}` };
      }

      // 1) تحقق من التوفر فعلياً (منع الحجز المزدوج)
      const { data: dup } = await supabase.from('extension_operations')
        .select('id, ref').eq('organization_id', organizationId).eq('extension_code', 'booking')
        .eq('status', 'confirmed').neq('status', 'canceled').neq('status', 'cancelled')
        .contains('detail', { time: toolInput.time })
        .limit(1);
      if (dup && dup.length) {
        return { ok: false, code: 'slot_taken', message: `الموعد ${toolInput.time} محجوز مسبقاً — اقترح وقتاً آخر` };
      }
      // 2) حفظ فعلي — إن فشل لا نُرجع نجاحاً
      const ref = 'BK-' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
      const { data: saved, error } = await supabase.from('extension_operations').insert({
        organization_id: organizationId,
        extension_code: 'booking',
        ref,
        customer_name: toolInput.customer_name,
        customer_phone: toolInput.customer_phone,
        agent_id: agentId,
        channel,
        status: 'confirmed',
        subject: toolInput.subject || 'حجز موعد',
        detail: { date: toolInput.date, time: toolInput.time, idempotency_key: idemKey, ...toolInput },
        scheduled_at: (() => {
          // دعم التواريخ النصية العربية (غداً/بكرة/اليوم) والتاريخ الصريح — بلا انهيار
          const dateStr = String(toolInput.date || '');
          const timeStr = String(toolInput.time || '09:00').match(/\d{1,2}:\d{2}/)?.[0] || '09:00';
          const explicit = dateStr.match(/\d{4}-\d{2}-\d{2}/);
          if (explicit) {
            const d = new Date(`${explicit[0]}T${timeStr}:00`);
            return isNaN(d.getTime()) ? null : d.toISOString();
          }
          const base = new Date();
          if (/غدا|بكر|بكرة|tomorrow/i.test(dateStr)) base.setDate(base.getDate() + 1);
          else if (/بعد غد|after tomorrow/i.test(dateStr)) base.setDate(base.getDate() + 2);
          // توقيت الرياض (UTC+3) صريح: نبني الموعد بتاريخ اليوم المحلي + الوقت المطلوب
          const [hh, mm] = timeStr.split(':').map(Number);
          const dayStartUtc = Date.UTC(base.getFullYear(), base.getMonth(), base.getDate());
          const ms = dayStartUtc + (hh * 60 + mm) * 60_000 - 3 * 3600_000; // ناقص 3 ساعات لأن اليوم المحلي يبدأ 03:00 UTC
          return isNaN(ms) ? null : new Date(ms).toISOString();
        })(),
      }).select().single();
      if (error || !saved) {
        return { ok: false, code: 'save_failed', message: 'فشل حفظ الحجز — لم يُسجَّل. حاول مجدداً أو حوّل لموظف', db_error: error?.message };
      }
      if (log) await log({ result: 'success', action: 'tool.book_appointment', detail: { ref, time: toolInput.time } });
      return { ok: true, provider: 'internal', ref, saved_id: saved.id, message: `تم تأكيد الحجز ${toolInput.date || ''} ${toolInput.time} باسم ${toolInput.customer_name} — المرجع ${ref}` };
    }
  }

  /* ---------- المساعد اللوجستي (AI والتخطيط والتنفيذ — المرحلة الثانية) ---------- */
  if (extCode === 'ops_assistant') {
    // (1) بناء خطة من تعليم — لا يُنفّذ أي عملية
    if (toolName === 'plan_from_instruction') {
      const { planInstruction } = await import('./planning.js');
      const instruction = String(toolInput.instruction || '').trim();
      if (!instruction) return { ok: false, code: 'missing_instruction', message: 'اكتب التعليم أولاً' };
      const planned = await planInstruction(instruction, { channel });
      if (!planned.ok) {
        return { ok: false, code: planned.code, message: planned.message, entities: planned.entities || null };
      }
      // حفظ الخطة فعلياً — لا نجاح بلا حفظ
      const status = planned.plan.summary.needs_approval ? 'awaiting_approval' : (planned.plan.summary.missing_fields ? 'missing_fields' : 'ready');
      const { data: saved, error } = await supabase
        .from('operation_plans')
        .insert({
          organization_id: organizationId,
          instruction: instruction.slice(0, 500),
          plan: planned.plan,
          status,
          created_by: 'extension:ops_assistant',
        })
        .select()
        .single();
      if (error || !saved) {
        return { ok: false, code: 'save_failed', message: 'فشل حفظ الخطة — لم تُبنَ. حاول مجدداً', db_error: error?.message };
      }
      const lines = planned.plan.steps.map((st) =>
        `${st.index + 1}. ${st.title} [${st.requires_approval ? 'تتطلب موافقة' : 'جاهزة'}]${st.missing_fields.length ? ` — ينقص: ${st.missing_fields.join('، ')}` : ''}`);
      return {
        ok: true, provider: 'internal', plan_id: saved.id, status: saved.status,
        steps: planned.plan.steps.length,
        needs_approval: planned.plan.summary.needs_approval,
        message: `بُنيت خطة بـ${planned.plan.steps.length} خطوات (${planned.plan.summary.needs_approval} تتطلب موافقة) — مرجعها ${saved.id.slice(0, 8)}. ${lines.join(' | ')}`,
      };
    }

    // (2) تنفيذ خطة محفوظة — بوابات محرك التنفيذ (موافقة/تكرار/مهلة) تعمل كما هي
    if (toolName === 'execute_ops_plan') {
      const planId = String(toolInput.plan_id || '').trim();
      if (!planId) return { ok: false, code: 'missing_plan_id', message: 'حدّد معرّف الخطة' };
      const { data: planRow } = await supabase
        .from('operation_plans')
        .select('*')
        .eq('id', planId)
        .eq('organization_id', organizationId)
        .maybeSingle();
      if (!planRow) return { ok: false, code: 'plan_not_found', message: 'لا خطة بهذا المعرف في هذه الشركة' };
      const { runPlan } = await import('./execution.js');
      const run = await runPlan({
        supabase, plan: { ...planRow.plan, id: planRow.id, channel: planRow.channel || channel },
        organizationId, userId: null, userEmail: 'extension:ops_assistant',
        channel: planRow.channel || channel,
      });
      await supabase.from('operation_plans')
        .update({ status: run.summary.awaiting_approval ? 'awaiting_approval' : (run.summary.executed ? 'executed' : 'partially_executed'), updated_at: new Date().toISOString() })
        .eq('id', planId);
      return {
        ok: true, provider: 'internal', plan_id: planId, summary: run.summary,
        message: `نُفذ ${run.summary.executed} — بانتظار موافقة ${run.summary.awaiting_approval} — رفض/فشل ${run.summary.rejected + run.summary.failed}. ${run.summary.awaiting_approval ? 'العمليات الحساسة لا تُنفّذ إلا بعد موافقة بشرية.' : ''}`,
      };
    }
  }

  /* ---------- الدفع والفواتير (فاتورة/ZATCA) ---------- */
  if (extCode === 'payments') {
    const readConfig = async () => {
      const { data: cfg } = await supabase.from('extension_settings')
        .select('config').eq('organization_id', organizationId).eq('extension_code', 'payments').maybeSingle();
      return cfg?.config || {};
    };

    if (toolName === 'create_invoice') {
      const cfg = await readConfig();
      const vatRate = Number(cfg.vat_rate || 15);
      const sellerVat = String(cfg.seller_vat_number || '').trim();
      const amountNet = Number(String(toolInput.amount || '').replace(/[^0-9.]/g, '')) || 0;
      if (!amountNet || amountNet <= 0) return { ok: false, code: 'bad_amount', message: 'المبلغ غير صحيح — أطلب من العميل قيمة الفاتورة قبل الإصدار' };
      if (sellerVat && !(/^[0-9]{15}$/.test(sellerVat) && sellerVat.startsWith('3') && sellerVat.endsWith('3'))) {
        return { ok: false, code: 'bad_vat_number', message: 'الرقم الضريبي للبائع غير صحيح (15 خانة تبدأ وتنتهي بـ3) — لا تُصدر الفاتورة قبل تصحيحه من الإعدادات' };
      }

      const round = (x) => Math.round(x * 100) / 100;
      const net = round(amountNet);
      const vat = round(net * (vatRate / 100));
      const total = round(net + vat);

      // ترقيم تسلسلي حقيقي (INV-YYYY-NNNNN) من عدّاد platform_settings
      const year = new Date().getFullYear();
      const counterKey = `invoice_seq_${year}`;
      const { data: counter } = await supabase.from('platform_settings').select('id, value').eq('key', counterKey).maybeSingle();
      let seq = 1;
      if (counter) {
        seq = Number(counter.value || 0) + 1;
        const { error: seqErr } = await supabase.from('platform_settings').update({ value: seq }).eq('id', counter.id);
        if (seqErr) return { ok: false, code: 'sequence_failed', message: 'فشل تحديث عدّاد الترقيم — لم تُصدر الفاتورة', db_error: seqErr.message };
      } else {
        const { error: seqErr } = await supabase.from('platform_settings').insert({ key: counterKey, value: 1, category: 'billing' });
        if (seqErr) return { ok: false, code: 'sequence_failed', message: 'فشل إنشاء عدّاد الترقيم — لم تُصدر الفاتورة', db_error: seqErr.message };
      }
      const number = `INV-${year}-${String(seq).padStart(5, '0')}`;

      // UUID (أساس المرحلة الثانية) + سلسلة هاش PIH
      const { randomUUID, createHash } = await import('node:crypto');
      const uuid = randomUUID();
      let prevHash = null;
      const { data: prevInvoices } = await supabase.from('invoices')
        .select('id, notes, issued_at').eq('organization_id', organizationId)
        .order('issued_at', { ascending: false }).limit(10);
      for (const prev of prevInvoices || []) {
        let prevNotes = {}; try { prevNotes = JSON.parse(prev.notes || '{}') || {}; } catch { /* notes ليست JSON */ }
        if (prevNotes.invoice_hash) { prevHash = prevNotes.invoice_hash; break; }
      }
      const chainPreviousHash = prevHash || 'NWZlY2ViNjZmYmMwNmYzMDQ2NzIwMmE2OTY=';
      const hashPayload = `${number}|${uuid}|${total.toFixed(2)}|${chainPreviousHash}`;
      const invoiceHash = createHash('sha256').update(hashPayload, 'utf8').digest('base64');

      // حفظ الفاتورة فعلياً — لا نجاح بلا حفظ
      const { data: savedInvoice, error: invErr } = await supabase.from('invoices').insert({
        organization_id: organizationId,
        number,
        amount: total,
        currency: 'SAR',
        status: 'issued',
        plan_name: toolInput.description || cfg.default_description || 'خدمة',
        issued_at: new Date().toISOString(),
        notes: JSON.stringify({
          source: 'extension', customer_name: toolInput.customer_name || null,
          buyer_vat: toolInput.buyer_vat || null, net_amount: net, vat_amount: vat,
          vat_rate: vatRate, zatca_uuid: uuid, invoice_hash: invoiceHash,
          prev_invoice_hash: chainPreviousHash, qr_tlv: 'embedded_in_billing_api',
        }),
      }).select().single();
      if (invErr || !savedInvoice) {
        return { ok: false, code: 'save_failed', message: 'فشل حفظ الفاتورة — لم تُصدر. حاول مجدداً أو حوّل لموظف', db_error: invErr?.message };
      }

      // سجل تشغيلي داخل الإضافة
      const { data: savedOp, error: opErr } = await supabase.from('extension_operations').insert({
        organization_id: organizationId,
        extension_code: 'payments',
        ref: number,
        customer_name: toolInput.customer_name || null,
        customer_phone: toolInput.customer_phone || null,
        agent_id: agentId,
        channel,
        status: 'confirmed',
        subject: toolInput.description || 'إصدار فاتورة',
        detail: { invoice_id: savedInvoice.id, number, net, vat, vat_rate: vatRate, total, zatca_uuid: uuid, invoice_hash: invoiceHash },
      }).select().single();
      if (opErr) console.error('[payments:ext] log failed:', opErr.message);

      if (log) await log({ result: 'success', action: 'tool.create_invoice', detail: { number, total, vat } });
      return {
        ok: true, provider: 'internal', ref: number, invoice_number: number,
        net_amount: net, vat_amount: vat, vat_rate_percent: vatRate, total_amount: total,
        zatca_uuid: uuid,
        message: `تم إصدار فاتورة ضريبية ${number} بمبلغ ${total.toFixed(2)} ريال (صافي ${net.toFixed(2)} + ضريبة ${vat.toFixed(2)}). تظهر في قسم الفوترة مع رمز QR للمرحلة الأولى${sellerVat ? '' : ' — أضف الرقم الضريبي من إعدادات الإضافة ليكتمل رمز QR'}.`,
      };
    }

    if (toolName === 'get_invoice_status') {
      const ref = String(toolInput.invoice_ref || '').trim();
      if (!ref) return { ok: false, message: 'أعطني رقم الفاتورة للبحث' };
      const { data: inv } = await supabase.from('invoices')
        .select('number, amount, currency, status, issued_at, notes, plan_name')
        .eq('organization_id', organizationId).eq('number', ref).maybeSingle();
      if (!inv) return { ok: false, code: 'not_found', message: `لا توجد فاتورة برقم ${ref}` };
      let n = {}; try { n = JSON.parse(inv.notes || '{}') || {}; } catch { /* notes ليست JSON */ }
      if (log) await log({ result: 'success', action: 'tool.get_invoice_status', detail: { ref } });
      return {
        ok: true, provider: 'internal', ref,
        status: inv.status, amount: inv.amount, currency: inv.currency,
        issued_at: inv.issued_at, description: inv.plan_name,
        zatca_uuid: n.zatca_uuid || null, hash_chain: Boolean(n.invoice_hash),
        message: `فاتورة ${ref}: ${inv.status === 'paid' ? 'مدفوعة' : inv.status === 'issued' ? 'صادرة وغير مسددة' : inv.status} — المبلغ ${Number(inv.amount).toFixed(2)} ${inv.currency}${inv.issued_at ? ` بتاريخ ${new Date(inv.issued_at).toLocaleDateString('ar-SA')}` : ''}`,
      };
    }

    if (toolName === 'issue_credit_note') {
      if (!ctx?.confirmed) return { ok: false, code: 'needs_confirmation', message: 'إشعار الدائن عملية حساسة — يتطلب تأكيداً مُوثقاً (موافقة بشرية أو تأكيد العميل) قبل التنفيذ' };
      const ref = String(toolInput.invoice_ref || '').trim();
      const { data: inv } = await supabase.from('invoices')
        .select('id, number, amount').eq('organization_id', organizationId).eq('number', ref).maybeSingle();
      if (!inv) return { ok: false, code: 'not_found', message: `لا توجد فاتورة برقم ${ref}` };
      const { error: updErr } = await supabase.from('invoices').update({ status: 'void' }).eq('id', inv.id);
      if (updErr) return { ok: false, code: 'save_failed', message: 'فشل إصدار الإشعار الدائن', db_error: updErr.message };
      const cnRef = 'CN-' + Date.now().toString(36).toUpperCase();
      const { error: opErr } = await supabase.from('extension_operations').insert({
        organization_id: organizationId, extension_code: 'payments', ref: cnRef,
        agent_id: agentId, channel, status: 'confirmed',
        subject: 'إشعار دائن', detail: { original_invoice: ref, reason: toolInput.reason || null },
      });
      if (opErr) console.error('[payments:ext] log failed:', opErr.message);
      if (log) await log({ result: 'success', action: 'tool.issue_credit_note', detail: { original_invoice: ref } });
      return { ok: true, provider: 'internal', ref: cnRef, message: `تم إصدار إشعار دائن ${cnRef} على الفاتورة ${ref}` };
    }
  }

  /* ---------- (2.2) بحث/تفاصيل/تعديل/إلغاء/تأكيد موعد — تنفيذ فعلي فوق extension_operations ---------- */
  if (extCode === 'booking') {
    /* بحث موعد: برقم المرجع أو جوال المريض (تحقق من ملكية المريض داخل الشركة) */
    if (toolName === 'appointment_search') {
      const ref = String(toolInput.booking_ref || '').trim();
      const phone = String(toolInput.customer_phone || '').trim();
      if (!ref && !phone) return { ok: false, message: 'أعطني رقم الحجز أو رقم جوالك للبحث' };
      let q = supabase.from('extension_operations').select('id, ref, status, detail, scheduled_at, customer_name, customer_phone, subject')
        .eq('organization_id', organizationId).eq('extension_code', 'booking').neq('status', 'canceled').neq('status', 'cancelled');
      if (ref) q = q.eq('ref', ref);
      else q = q.eq('customer_phone', phone);
      const { data: found, error } = await q.order('created_at', { ascending: false }).limit(5);
      if (error) return { ok: false, code: 'search_failed', message: 'تعذر البحث — حاول مجدداً' };
      if (!found || !found.length) return { ok: false, code: 'not_found', message: 'ما لقيت حجزاً بهذه البيانات — تأكد من رقم الحجز أو الجوال' };
      // تحقق المريض: لو بحث بجوال، النتائج له؛ لو بحث بمرجع فقط نطلب الجوال للتأكيد في التعديل/الإلغاء
      const items = found.map((r) => ({
        ref: r.ref, status: r.status, date: r.detail?.date || null, time: r.detail?.time || null,
        customer_name: r.customer_name, branch: r.detail?.branch || null, doctor: r.detail?.doctor || null,
        scheduled_at: r.scheduled_at || null,
      }));
      return { ok: true, items, message: `وجدت ${items.length} حجزاً` + (items.length === 1 ? `: مرجع ${items[0].ref} بتاريخ ${items[0].date || ''} الساعة ${items[0].time || ''}` : ' — أيها تريد؟') };
    }

    /* تحميل حجز واحد + تحقق ملكية المريض (مشترك للتعديل/الإلغاء/التأكيد) */
    const loadBooking = async (ref, phone) => {
      const { data: row } = await supabase.from('extension_operations')
        .select('id, ref, status, detail, customer_name, customer_phone, subject')
        .eq('organization_id', organizationId).eq('extension_code', 'booking')
        .eq('ref', String(ref || '').trim()).maybeSingle();
      if (!row) return { ok: false, code: 'not_found', message: `ما لقيت حجزاً برقم ${ref}` };
      if (phone) {
        const p = String(phone).replace(/\D/g, '').slice(-9);
        const stored = String(row.customer_phone || '').replace(/\D/g, '').slice(-9);
        if (!stored || stored !== p) return { ok: false, code: 'patient_mismatch', message: 'رقم الجوال لا يطابق صاحب الحجز — تحقق من الرقم الصحيح' };
      }
      return { ok: true, row };
    };

    /* تعديل موعد: تحقق المريض + فحص توفر الوقت الجديد + تنفيذ + تحقق النتيجة */
    if (toolName === 'reschedule_appointment') {
      const ref = toolInput.booking_ref;
      // تحقق الهوية إلزامي في المسارين (سجل العميل وclinic_appointments) — لا تعديل بلا جوال
      if (!String(toolInput.customer_phone || '').trim()) return { ok: false, code: 'identity_required', message: 'الجوال المسجل في الحجز مطلوب للتحقق قبل التعديل' };
      const loaded = await loadBooking(ref, toolInput.customer_phone);
      if (!loaded.ok) return loaded;
      if (isCancelled(loaded.row.status)) return { ok: false, code: 'already_canceled', message: 'هذا الحجز ملغي — أنشئ حجزاً جديداً' };
      const newDate = String(toolInput.new_date || '').trim();
      const newTime = String(toolInput.new_time || '').trim();
      if (!newDate || !newTime) return { ok: false, code: 'missing_fields', message: 'أحتاج التاريخ الجديد والوقت الجديد' };
      // توفر الوقت الجديد: محسوب فعلياً من ساعات العمل مستثنياً المحجوز (غير هذا الحجز)
      const { data: cfgRow } = await supabase.from('extension_settings').select('config').eq('organization_id', organizationId).eq('extension_code', 'booking').maybeSingle();
      const businessHours = cfgRow?.config?.business_hours || '09:00-21:00';
      const slotMinutes = Number(cfgRow?.config?.slot_minutes) || 30;
      const { data: booked } = await supabase.from('extension_operations')
        .select('detail, ref').eq('organization_id', organizationId).eq('extension_code', 'booking')
        .neq('status', 'canceled').neq('status', 'cancelled').neq('ref', String(ref));
      const bookedTimes = (booked || []).map((r) => String(r.detail?.time || '')).filter(Boolean);
      const slots = computeAvailableSlots({ businessHours, slotMinutes, bookedSlots: bookedTimes, date: newDate });
      if (!slots.slots.includes(newTime)) {
        return { ok: false, code: 'slot_taken', message: `الوقت ${newTime} غير متاح — المتاح: ${slots.slots.slice(0, 6).join('، ') || 'لا يوجد'}` };
      }
      // تنفيذ + تحقق النتيجة (لا نجاح قبل تحقق التحديث فعلياً)
      const newDetail = { ...(loaded.row.detail || {}), date: newDate, time: newTime, rescheduled_from: `${loaded.row.detail?.date || ''} ${loaded.row.detail?.time || ''}` };
      const { data: updated, error } = await supabase.from('extension_operations')
        .update({ detail: newDetail, scheduled_at: new Date(`${newDate} ${newTime}`).toString() === 'Invalid Date' ? null : (() => {
          const t = newTime.match(/\d{1,2}:\d{2}/)?.[0] || '09:00';
          const d = new Date(); const m = newDate.match(/\d{4}-\d{2}-\d{2}/);
          if (m) { const dt = new Date(`${m[0]}T${t}:00`); return isNaN(dt.getTime()) ? null : dt.toISOString(); }
          if (/غدا|بكر/.test(newDate)) d.setDate(d.getDate() + 1);
          return new Date(d.getFullYear(), d.getMonth(), d.getDate(), ...t.split(':').map(Number)).toISOString();
        })(), updated_at: new Date().toISOString() })
        .eq('id', loaded.row.id).select().maybeSingle();
      if (error || !updated) return { ok: false, code: 'update_failed', message: 'تعذر تعديل الحجز — لم يُغيّر شيء. حاول مجدداً أو حوّل لموظف', db_error: error?.message };
      if (log) await log({ result: 'success', action: 'tool.reschedule_appointment', detail: { ref, new_date: newDate, new_time: newTime } });
      return { ok: true, provider: 'internal', ref: String(ref), new_date: newDate, new_time: newTime,
        message: `تم تعديل حجزك ${ref} إلى ${newDate} الساعة ${newTime} — تفاصيلك محدثة في النظام` };
    }

    /* إلغاء موعد: تحقق المريض + سياسة + تأكيد صريح + تنفيذ + تحقق */
    if (toolName === 'cancel_appointment') {
      const ref = toolInput.booking_ref;
      if (!String(toolInput.customer_phone || '').trim()) return { ok: false, code: 'identity_required', message: 'الجوال المسجل في الحجز مطلوب للتحقق قبل الإلغاء' };
      const loaded = await loadBooking(ref, toolInput.customer_phone);
      if (!loaded.ok) return loaded;
      if (isCancelled(loaded.row.status)) return { ok: false, code: 'already_canceled', message: 'الحجز ملغي مسبقاً' };
      // سياسة الإلغاء من إعدادات العيادة (إن ضُبطت)
      const { data: cfgRow } = await supabase.from('extension_settings').select('config').eq('organization_id', organizationId).eq('extension_code', 'booking').maybeSingle();
      const policy = cfgRow?.config?.cancellation_policy || null;
      const { data: canceled, error } = await supabase.from('extension_operations')
        .update({ status: 'canceled', notes: String(toolInput.reason || 'إلغاء بناء على طلب المريض'), detail: { ...(loaded.row.detail || {}), cancellation_reason: toolInput.reason || null }, updated_at: new Date().toISOString() })
        .eq('id', loaded.row.id).select().maybeSingle();
      if (error || !canceled) return { ok: false, code: 'cancel_failed', message: 'تعذر الإلغاء — لم يتغير شيء', db_error: error?.message };
      if (log) await log({ result: 'success', action: 'tool.cancel_appointment', detail: { ref, reason: toolInput.reason || null } });
      return { ok: true, provider: 'internal', ref: String(ref),
        message: `أُلغي حجزك ${ref}` + (policy ? ` — ${policy}` : '') + `. ننتظرك في مناسبة أخرى.` };
    }

    /* تأكيد موعد من المريض: pending → confirmed */
    if (toolName === 'confirm_appointment') {
      const ref = toolInput.booking_ref;
      const loaded = await loadBooking(ref, toolInput.customer_phone);
      if (!loaded.ok) return loaded;
      if (loaded.row.status === 'confirmed') return { ok: true, ref: String(ref), message: `حجزك ${ref} مؤكد مسبقاً` };
      if (isCancelled(loaded.row.status)) return { ok: false, code: 'already_canceled', message: 'لا يمكن تأكيد حجز ملغي' };
      const { data: confirmed, error } = await supabase.from('extension_operations')
        .update({ status: 'confirmed', detail: { ...(loaded.row.detail || {}), confirmed_by_patient: true }, updated_at: new Date().toISOString() })
        .eq('id', loaded.row.id).select().maybeSingle();
      if (error || !confirmed) return { ok: false, code: 'confirm_failed', message: 'تعذر التأكيد' };
      if (log) await log({ result: 'success', action: 'tool.confirm_appointment', detail: { ref } });
      return { ok: true, provider: 'internal', ref: String(ref), message: `تأكد حجزك ${ref} — بانتظارك` };
    }
  }

  /* ══════════ عمليات الشحن واللوجستيات (logistics) — مصدر مرتبط فقط ══════════ */
  if (extCode === 'logistics') {
    const LS = await getLogisticsSettings(supabase, organizationId);
    if (!LS || !LS.connection_id) {
      return { ok: false, code: 'source_not_configured', honest_reply: 'مصدر بيانات الشحن غير مربوط بعد — أحوّلك لموظف لخدمتك، أو اربط نظام الشحن من إعدادات مساحة اللوجستيات' };
    }
    const { data: conn } = await supabase.from('integration_connections').select('*')
      .eq('id', LS.connection_id).eq('organization_id', organizationId).maybeSingle();
    const sourceDown = !conn || ['disconnected', 'error', 'expired', 'needs_setup'].includes(conn?.status);
    const connected = !sourceDown;

    const readThrough = async (fn) => {
      if (!connected) return { ok: false, code: 'source_not_connected', honest_reply: 'تعذّر الوصول لنظام الشحن حالياً — لا أعتمد بيانات قديمة. سجّلت طلبك وأحوّلك لموظف للمتابعة.' };
      try { return await fn(); }
      catch (err) {
        await log?.({ result: 'failed', action: 'logistics.source_error', detail: { message: String(err.message || err).slice(0, 160) } });
        return { ok: false, code: 'source_timeout', honest_reply: 'انتهت مهلة الاتصال بنظام الشحن — لا أعرض بيانات قديمة. أوضح طلبك لموظف ليتابع معك.' };
      }
    };

    // ── الاستعلام والتتبع (§7) ──
    if (toolName === 'shipment.search' || toolName === 'shipment.get_details') {
      const r = await readThrough(() => getShipmentForCaller(supabase, { organizationId, reference: toolInput.reference, phone: toolInput.phone || toolInput.customer_phone }));
      await log?.({ result: r.ok ? 'success' : (r.code === 'not_found' ? 'not_found' : 'denied'), action: 'logistics.' + toolName, detail: { reference: toolInput.reference, code: r.code || null } });
      if (!r.ok) return { ok: false, code: r.code, honest_reply: r.honest_reply, disclosure_blocked: r.disclosure_blocked };
      if (toolName === 'shipment.search') {
        return { ok: true, shipment: { reference: r.shipment.reference || r.shipment.external_id, status_ar: r.shipment.status_ar }, honest_reply: `لقيت شحنتك — حالتها: ${r.shipment.status_ar}. تبين التفاصيل كاملة؟` };
      }
      return { ok: true, shipment: r.shipment, honest_reply: r.honest_reply };
    }

    // ── قرار السياسة المرنة (§11) ──
    const policyOf = (op) => decidePolicy(LS, op, lastShipment);

    // شحنة السياق (لتقييم الحالة قبل تعديل/إلغاء)
    let lastShipment = null;
    const loadShipment = async () => {
      const r = await getShipmentForCaller(supabase, { organizationId, reference: toolInput.reference, phone: toolInput.phone || toolInput.customer_phone });
      if (r.ok) lastShipment = r.shipment; else lastShipment = { status: null, missing: r.code };
      return r;
    };
    await loadShipment().catch(() => {});

    const askApproval = async (operation, detail) => {
      // موافقة عبر نظام الموافقات القائم: سجل عملية بحالة بانتظار الموافقة (§12)
      // مرجع حتمي: نفس الطلب (عملية+شحنة) = نفس المرجع → منع تكرار الطلبات بلا قيود إضافية
      const aref = 'APR-' + idemKeyFor(['approval', organizationId, operation, toolInput.reference, String(toolInput.field || ''), String(toolInput.new_value || toolInput.new_date || '').slice(0, 40)]).toUpperCase();
      const { data: dupApproval } = await supabase.from('extension_operations').select('ref, status')
        .eq('organization_id', organizationId).eq('ref', aref).maybeSingle();
      if (dupApproval) {
        return { ok: true, status: 'awaiting_approval', approval_ref: aref, needs_approval: true, duplicate: true,
          honest_reply: `طلبك بهذا الشأن مسجل مسبقاً (مرجع ${aref}) وهو بانتظار قرار الموظف — لا أكرر الطلب.` };
      }
      const { error: apErr } = await supabase.from('extension_operations').insert({
        id: randomUUID(), organization_id: organizationId, extension_code: 'logistics', ref: aref,
        agent_id: agentId, channel, status: 'pending',
        subject: 'طلب موافقة — ' + operation.replace('shipment.', '') + (toolInput.reference ? ' شحنة ' + toolInput.reference : ''),
        detail: { operation, ...toolInput, approval: true, summary: `${operation} على ${toolInput.reference || 'شحنة جديدة'}` },
      });
      if (apErr) {
        await log?.({ result: 'failed', action: 'logistics.' + operation, detail: { message: String(apErr.message || '').slice(0, 120) } });
        return { ok: false, code: 'approval_save_failed', honest_reply: 'تعذّر تسجيل طلب الموافقة حالياً — لم تُنفّذ العملية. أحوّلك لموظف لإتمامها يدوياً.' };
      }
      await log?.({ result: 'awaiting_approval', action: 'logistics.' + operation, detail: { approval_ref: aref, ...detail } });
      return { ok: true, status: 'awaiting_approval', approval_ref: aref, needs_approval: true,
        honest_reply: `هذه العملية تحتاج موافقة موظف — رفعت طلباً بمرجع ${aref} وسيصلك الرد قريباً. لم تُنفّذ العملية بعد.` };
    };

    // ── إنشاء شحنة (§8) — Idempotency + تأكيد ──
    if (toolName === 'shipment.create') {
      const policy = policyOf('shipment_create');
      if (policy === 'forbidden') return { ok: false, code: 'policy_forbidden', honest_reply: 'سياسة شركتك تمنع إنشاء الشحنات عبر الوكيل — أحوّلك لموظف لإتمامها' };
      const required = ['customer_name', 'customer_phone', 'origin', 'destination'];
      const missing = required.filter((k) => !String(toolInput[k] || '').trim());
      if (missing.length) return { ok: false, code: 'missing_fields', missing, honest_reply: 'أحتاج قبل الإنشاء: ' + missing.map((m) => ({ customer_name: 'اسم المستلم', customer_phone: 'جوال المستلم', origin: 'موقع الاستلام', destination: 'عنوان التسليم' }[m])).join('، ') };
      const idem = idemKeyFor([organizationId, 'create', toolInput.customer_phone, toolInput.destination, String(toolInput.notes || '').slice(0, 40)]);
      const { data: dup } = await supabase.from('operation_executions').select('id, status, output')
        .eq('organization_id', organizationId).eq('extension_code', 'logistics').eq('tool_name', 'shipment.create')
        .eq('idempotency_key', idem).in('status', ['success', 'awaiting_approval']).maybeSingle();
      if (dup) {
        const done = dup.status === 'success' && dup.output?.reference;
        await log?.({ result: 'deduplicated', action: 'logistics.shipment.create', detail: { idempotency_key: idem } });
        return { ok: true, duplicate: true, reference: done || null,
          honest_reply: done ? `طلبيك مسجل مسبقاً بنفس البيانات — رقم الشحنة ${done}. لا أكرر الإنشاء.` : 'استلمنا طلبك مسبقاً بنفس البيانات وهو قيد المعالجة — لا أكرر الإنشاء.' };
      }
      if (policy === 'approval') {
        return askApproval('shipment.create', { reference: null, summary: `شحنة إلى ${toolInput.destination} باسم ${toolInput.customer_name}` });
      }
      // تنفيذ تلقائي عبر المصدر (writeBack القائم) — النجاح من نتيجة المصدر فقط
      const r = await readThrough(async () => {
        const { writeBack } = await import('../engine/integrations/sync-engine.js');
        const record = {
          external_id: 'NEW-' + idem.slice(0, 8),
          data: {
            reference: null, customer_name: toolInput.customer_name, customer_phone: toolInput.customer_phone,
            sender_name: toolInput.sender_name || null, sender_phone: toolInput.sender_phone || null,
            origin: toolInput.origin, destination: toolInput.destination, type: toolInput.type || null,
            weight: toolInput.weight || null, pieces: toolInput.pieces || null, cod_amount: toolInput.cod_amount || null,
            notes: toolInput.notes || null, status: 'new', last_updated: new Date().toISOString(),
          },
          _create: true,
        };
        const out = await writeBack(conn, record);
        return out;
      });
      if (!r || r.ok === false) {
        await supabase.from('operation_executions').insert({ id: randomUUID(), organization_id: organizationId, extension_code: 'logistics', tool_name: 'shipment.create', status: 'failed', channel, input: toolInput, idempotency_key: idem, error: String(r?.message || 'create_failed').slice(0, 200), attempted_by: agentId || 'agent' });
        return { ok: false, code: 'create_failed', honest_reply: 'تعذّر إنشاء الشحنة في نظام الشحن حالياً — لم تُنشأ شحنة. سجّلت طلبك وأحوّلك لموظف لإتمامها.' };
      }
      const reference = r?.reference || r?.external_id || r?.id || null;
      await supabase.from('operation_executions').insert({ id: randomUUID(), organization_id: organizationId, extension_code: 'logistics', tool_name: 'shipment.create', status: 'success', channel, input: { ...toolInput }, idempotency_key: idem, output: { reference, raw: String(JSON.stringify(r)).slice(0, 400) }, attempted_by: agentId || 'agent' });
      await log?.({ result: 'success', action: 'logistics.shipment.create', detail: { reference } });
      return { ok: true, reference,
        honest_reply: `تم إنشاء شحنتك${reference ? ' برقم ' + reference : ''}. استلمت الطلب في نظام الشحن وسجّلته — تقدر تتابعها معي برقم الشحنة.` };
    }

    // ── تعديل (§9) ──
    if (toolName === 'shipment.update') {
      const allowedFields = ['customer_phone', 'destination', 'expected_delivery', 'customer_name', 'notes'];
      if (!allowedFields.includes(toolInput.field)) return { ok: false, code: 'field_not_allowed', honest_reply: 'تعديل هذا الحقل غير متاح عبر الوكيل — أحوّلك لموظف' };
      const found = await loadShipment();
      if (!found.ok) return { ok: false, code: found.code || 'not_found', honest_reply: found.honest_reply };
      const policy = policyOf('shipment_update');
      if (policy === 'forbidden') return { ok: false, code: 'policy_forbidden', honest_reply: 'سياسة شركتك تمنع تعديل هذا الحقل في هذه الحالة — أحوّلك لموظف' };
      const fieldAr = { customer_phone: 'جوال المستلم', destination: 'عنوان التسليم', expected_delivery: 'موعد التسليم', customer_name: 'اسم المستلم', notes: 'الملاحظات' }[toolInput.field];
      if (policy === 'approval') {
        return askApproval('shipment.update', { reference: toolInput.reference, summary: `تعديل ${fieldAr} إلى «${String(toolInput.new_value).slice(0, 40)}»` });
      }
      const r = await readThrough(async () => {
        const { writeBack } = await import('../engine/integrations/sync-engine.js');
        return writeBack(conn, { external_id: lastShipment?.external_id, data: { ...(lastShipment || {}), [toolInput.field]: toolInput.new_value, last_updated: new Date().toISOString() } });
      });
      if (!r || r.ok === false) return { ok: false, code: 'update_failed', honest_reply: 'تعذّر تنفيذ التعديل في نظام الشحن — لم يتغير شيء. أحوّلك لموظف.' };
      await log?.({ result: 'success', action: 'logistics.shipment.update', detail: { reference: toolInput.reference, field: toolInput.field, from: String(lastShipment?.[toolInput.field] || '').slice(0, 40), to: String(toolInput.new_value).slice(0, 40) } });
      return { ok: true, honest_reply: `تم تعديل ${fieldAr} بنجاح${lastShipment?.[toolInput.field] ? ' (كان: ' + String(lastShipment[toolInput.field]).slice(0, 40) + ')' : ''} — التحديث انعكس في نظام الشحن.` };
    }

    // ── إلغاء (§10) ──
    if (toolName === 'shipment.cancel') {
      const found = await loadShipment();
      if (!found.ok) return { ok: false, code: found.code || 'not_found', honest_reply: found.honest_reply };
      const policy = policyOf('shipment_cancel');
      if (policy === 'forbidden') return { ok: false, code: 'policy_forbidden', honest_reply: 'لا يمكن إلغاء الشحنة في حالتها الحالية (مُسلّمة أو غير قابلة للإلغاء) — أحوّلك لموظف' };
      if (policy === 'approval') {
        return askApproval('shipment.cancel', { reference: toolInput.reference, summary: `طلب إلغاء شحنة رقم ${toolInput.reference}` });
      }
      const r = await readThrough(async () => {
        const { writeBack } = await import('../engine/integrations/sync-engine.js');
        return writeBack(conn, { external_id: lastShipment?.external_id, data: { ...(lastShipment || {}), status: 'canceled', last_updated: new Date().toISOString() } });
      });
      if (!r || r.ok === false) return { ok: false, code: 'cancel_failed', honest_reply: 'تعذّر تنفيذ الإلغاء من نظام الشحن — لم تُلغَ الشحنة. أحوّلك لموظف.' };
      await log?.({ result: 'success', action: 'logistics.shipment.cancel', detail: { reference: toolInput.reference } });
      return { ok: true, honest_reply: `تم إلغاء شحنتك رقم ${toolInput.reference} من نظام الشحن.` };
    }

    // ── تغيير موعد التوصيل (§9) ──
    if (toolName === 'shipment.reschedule') {
      const found = await loadShipment();
      if (!found.ok) return { ok: false, code: found.code || 'not_found', honest_reply: found.honest_reply };
      const policy = policyOf('shipment_reschedule');
      if (policy === 'forbidden') return { ok: false, code: 'policy_forbidden', honest_reply: 'تغيير موعد التوصيل غير متاح لهذه الشحنة — أحوّلك لموظف' };
      if (policy === 'approval') {
        return askApproval('shipment.reschedule', { reference: toolInput.reference, summary: `تغيير موعد التوصيل إلى ${toolInput.new_date}` });
      }
      const r = await readThrough(async () => {
        const { writeBack } = await import('../engine/integrations/sync-engine.js');
        return writeBack(conn, { external_id: lastShipment?.external_id, data: { ...(lastShipment || {}), expected_delivery: toolInput.new_date, last_updated: new Date().toISOString() } });
      });
      if (!r || r.ok === false) return { ok: false, code: 'reschedule_failed', honest_reply: 'تعذّر تغيير الموعد من نظام الشحن — لم يتغير شيء. أحوّلك لموظف.' };
      return { ok: true, honest_reply: `تم تحديث موعد التوصيل إلى ${toolInput.new_date} في نظام الشحن.` };
    }

    // ── ملاحظة/شكوى على شحنة ──
    if (toolName === 'shipment.note') {
      const ref = 'LOG-NOTE-' + Date.now().toString(36).toUpperCase();
      const { error: noteErr } = await supabase.from('extension_operations').insert({
        id: randomUUID(), organization_id: organizationId, extension_code: 'logistics', ref,
        agent_id: agentId, channel, status: 'pending', subject: 'ملاحظة على شحنة ' + (toolInput.reference || ''),
        detail: { reference: toolInput.reference, note: String(toolInput.note || toolInput.reason || '').slice(0, 400) },
      });
      if (noteErr) return { ok: false, code: 'save_failed', honest_reply: 'تعذّر تسجيل الملاحظة حالياً — أحوّلك لموظف' };
      await log?.({ result: 'success', action: 'logistics.shipment.note', detail: { reference: toolInput.reference, ref } });
      return { ok: true, ref, honest_reply: `سجّلت ملاحظتك على الشحنة ${toolInput.reference} بمرجع ${ref} — يطلع عليها فريق الشحن.` };
    }

    // ── تحويل لموظف (§12) ──
    if (toolName === 'handoff.create') {
      const ref = 'HO-' + Date.now().toString(36).toUpperCase();
      const { error: hoErr } = await supabase.from('extension_operations').insert({
        id: randomUUID(), organization_id: organizationId, extension_code: 'logistics', ref,
        agent_id: agentId, channel, status: 'pending_staff', priority: /طوارئ|عاجل|شكوى|فشل/.test(String(toolInput.reason)) ? 'high' : 'normal',
        subject: 'تحويل لموظف — ' + (toolInput.reason || 'طلب عميل'),
        detail: { reason: toolInput.reason || 'customer_request', summary: toolInput.summary || null },
      });
      if (hoErr) return { ok: false, code: 'save_failed', honest_reply: 'تعذّر فتح طلب التحويل حالياً — أنا معك، كيف أساعدك أكثر؟' };
      await log?.({ result: 'success', action: 'logistics.handoff.create', detail: { ref, reason: toolInput.reason } });
      return { ok: true, ref, status: 'pending_staff', honest_reply: `سجّلت طلبك للتحويل لموظف مختص (مرجع ${ref}) — سيطلع على تفاصيل حالتك ويتابع معك.` };
    }
  }

  /* ══════════ عمليات العيادات المهيكلة (clinic) — المرحلة C ══════════ */
  if (extCode === 'clinic') {
    const clinic = await getClinic(supabase, organizationId, toolInput.clinic_id || null);
    if (!clinic) {
      return { ok: false, code: 'clinic_not_configured', message: 'لم تُهيأ بيانات العيادة المهيكلة بعد',
        honest_reply: 'بيانات عيادتنا غير مهيأة بعد — أحوّلك لموظف لخدمتك' };
    }
    const C = clinic.id;
    const hourFmt = (wh) => Object.entries(wh || {}).filter(([,v]) => v && v.from && v.to)
      .map(([d, v]) => `${({sun:'الأحد',mon:'الاثنين',tue:'الثلاثاء',wed:'الأربعاء',thu:'الخميس',fri:'الجمعة',sat:'السبت',default:'كل الأيام'})[d] || d} ${v.from}–${v.to}`).join('؛ ') || 'لم تُضبط ساعات العمل بعد';

    // ── معلومات العيادة ──
    if (toolName === 'clinic.get_profile') {
      return { ok: true, provider: 'internal',
        honest_reply: `${clinic.display_name || clinic.name}${clinic.city ? ' — ' + clinic.city : ''}${clinic.primary_specialty ? ' (' + clinic.primary_specialty + ')' : ''}${clinic.phone ? ' — للتواصل: ' + clinic.phone : ''}`,
        profile: { name: clinic.name, display_name: clinic.display_name, facility_type: clinic.facility_type, specialty: clinic.primary_specialty, phone: clinic.phone, whatsapp: clinic.whatsapp, city: clinic.city, address: clinic.address, maps_url: clinic.maps_url, license_id: clinic.license_id || null } };
    }
    if (toolName === 'clinic.get_hours') {
      const { data: br } = await supabase.from('clinic_branches').select('name, working_hours, breaks').eq('clinic_id', C).eq('is_active', true).order('created_at');
      const lines = (br || []).map((b) => `${b.name}: ${hourFmt(b.working_hours)}`).join(' | ');
      return { ok: true, provider: 'internal', honest_reply: lines || 'لم تُضبط ساعات العمل بعد — أحوّلك لموظف', branches: br || [] };
    }
    if (toolName === 'clinic.get_branches') {
      const { data: br } = await supabase.from('clinic_branches').select('id, name, city, address, maps_url, phone, is_active').eq('clinic_id', C).eq('is_active', true).order('created_at');
      if (!(br || []).length) return { ok: true, honest_reply: 'لم تُضبط بيانات الفروع بعد' };
      return { ok: true, provider: 'internal', branches: br,
        honest_reply: (br || []).map((b) => `${b.name}${b.city ? ' — ' + b.city : ''}${b.address ? '، ' + b.address : ''}`).join(' | ') };
    }
    // ── الخدمات والأسعار ──
    if (toolName === 'clinic.list_services' || toolName === 'clinic.get_prices' || toolName === 'clinic.get_service_details') {
      const { data: svcs } = await supabase.from('clinic_services').select('*').eq('clinic_id', C).eq('is_available', true).order('created_at');
      if (!(svcs || []).length) return { ok: true, honest_reply: 'قائمة الخدمات غير مهيأة بعد — أحوّلك لموظف' };
      if (toolName === 'clinic.get_service_details') {
        const wanted = String(toolInput.name || '').trim();
        const svc = svcs.find((x) => x.name.includes(wanted) || (x.department || '').includes(wanted)) || null;
        if (!svc) return { ok: false, code: 'service_not_found', honest_reply: 'ما لقيت هذه الخدمة في قائمتنا' };
        return { ok: true, service: svc, honest_reply: `${svc.name}${svc.duration_minutes ? ' — ' + svc.duration_minutes + ' دقيقة' : ''}${svc.price != null ? ' — ' + svc.price + ' ريال' : ''}${svc.booking_conditions ? ' — ' + svc.booking_conditions : ''}` };
      }
      const priced = svcs.filter((x) => x.price != null);
      if (toolName === 'clinic.get_prices') {
        if (!priced.length) return { ok: true, honest_reply: 'الأسعار غير معلنة — أحوّلك لموظف لتأكيدها' };
        return { ok: true, prices: priced.map((x) => ({ service: x.name, price: x.price, type: x.price_type })),
          honest_reply: priced.map((x) => `${x.name}: ${x.price_type === 'starts_from' ? 'يبدأ من ' : ''}${x.price} ريال`).join('، ') };
      }
      return { ok: true, services: svcs.map((x) => ({ id: x.id, name: x.name, department: x.department, duration: x.duration_minutes })),
        honest_reply: 'خدماتنا: ' + svcs.map((x) => x.name).join('، ') };
    }
    // ── الأطباء والتخصصات ──
    if (toolName === 'clinic.list_doctors' || toolName === 'clinic.get_doctor_details' || toolName === 'clinic.list_specialties') {
      const { data: docs } = await supabase.from('clinic_doctors').select('*').eq('clinic_id', C).eq('is_active', true).order('created_at');
      if (!(docs || []).length) return { ok: true, honest_reply: 'بيانات الأطباء غير مهيأة بعد — أحوّلك لموظف' };
      if (toolName === 'clinic.list_specialties') {
        const sp = [...new Set(docs.map((d) => d.specialty).filter(Boolean))];
        return { ok: true, specialties: sp, honest_reply: sp.length ? 'التخصصات: ' + sp.join('، ') : 'التخصصات غير مهيأة' };
      }
      if (toolName === 'clinic.get_doctor_details') {
        const wanted = String(toolInput.name || '').trim();
        const doc = docs.find((d) => d.name.includes(wanted)) || null;
        if (!doc) return { ok: false, code: 'doctor_not_found', honest_reply: 'ما لقيت طبيباً بهذا الاسم في عيادتنا' };
        const { data: br } = doc.branch_id ? await supabase.from('clinic_branches').select('name').eq('id', doc.branch_id).maybeSingle() : { data: null };
        return { ok: true, doctor: { name: doc.name, title: doc.title, specialty: doc.specialty, subspecialty: doc.subspecialty, branch: br?.name || null, bio: doc.bio },
          honest_reply: `${doc.title ? doc.title + ' ' : ''}${doc.name}${doc.specialty ? ' — ' + doc.specialty : ''}${br?.name ? ' — فرع ' + br.name : ''}${doc.bookable === false ? ' (الحجز عنده غير متاح حالياً)' : ''}` };
      }
      return { ok: true, doctors: docs.map((d) => ({ id: d.id, name: d.name, specialty: d.specialty, branch_id: d.branch_id, bookable: d.bookable })),
        honest_reply: 'أطباؤنا: ' + docs.map((d) => `${d.name}${d.specialty ? ' (' + d.specialty + ')' : ''}`).join('، ') };
    }
    // ── المواعيد ──
    if (toolName === 'appointment.get_available_slots') {
      const r = await clinicSlots(supabase, { organizationId, clinicId: C, date: toolInput.date, branchId: toolInput.branch_id, doctorId: toolInput.doctor_id, serviceId: toolInput.service_id });
      if (!r.ok) return { ok: false, code: r.code, honest_reply: r.honest_reason || 'تعذّر جلب الأوقات المتاحة حالياً' };
      if (!(r.slots || []).length) return { ok: true, slots: [], honest_reply: r.honest_reason || 'لا أوقات متاحة في هذا اليوم' };
      return { ok: true, slots: r.slots, branch: r.branch, honest_reply: 'الأوقات المتاحة يوم ' + toolInput.date + ': ' + r.slots.map((x) => x).join('، ') };
    }
    if (toolName === 'appointment.create') {
      const r = await createAppointment(supabase, { organizationId, clinicId: C, date: toolInput.date, time: toolInput.time,
        patientName: toolInput.patient_name, patientPhone: toolInput.patient_phone, branchId: toolInput.branch_id, doctorId: toolInput.doctor_id,
        serviceId: toolInput.service_id, channel: ctx.channel || 'voice', actor: 'agent',
        autoConfirm: !(clinic.permissions?.booking_needs_approval) });
      if (r.ok) await log?.({ result: 'success', action: 'clinic.appointment.create', detail: { appointment_id: r.id, status: r.status } });
      else await log?.({ result: r.code === 'slot_taken' ? 'rejected' : 'failed', action: 'clinic.appointment.create', detail: { code: r.code } });
      return { ok: r.ok, code: r.code, status: r.status, appointment_id: r.id, ref: r.ref, when: r.when,
        alternatives: r.alternatives, honest_reply: r.honest_reply || r.message };
    }
    if (toolName === 'appointment.reschedule') {
      const r = await rescheduleAppointment(supabase, { organizationId, clinicId: C, appointmentId: toolInput.appointment_id, newDate: toolInput.new_date, newTime: toolInput.new_time, patientPhone: toolInput.patient_phone });
      await log?.({ result: r.ok ? 'success' : (r.code === 'patient_mismatch' ? 'denied' : 'failed'), action: 'clinic.appointment.reschedule', detail: { code: r.code || null } });
      return { ok: r.ok, code: r.code, when: r.when, alternatives: r.alternatives, honest_reply: r.honest_reply || r.message };
    }
    if (toolName === 'appointment.cancel') {
      const r = await cancelAppointment(supabase, { organizationId, clinicId: C, appointmentId: toolInput.appointment_id, patientPhone: toolInput.patient_phone, reason: toolInput.reason });
      await log?.({ result: r.ok ? 'success' : (r.code === 'patient_mismatch' ? 'denied' : 'failed'), action: 'clinic.appointment.cancel', detail: { code: r.code || null } });
      return { ok: r.ok, code: r.code, honest_reply: r.honest_reply || r.message };
    }
    if (toolName === 'appointment.search') {
      const r = await findPatientAppointments(supabase, { organizationId, clinicId: C, phone: toolInput.phone, name: toolInput.name });
      await log?.({ result: r.ok ? 'success' : 'not_found', action: 'clinic.appointment.search', detail: { found: r.count || 0 } });
      return { ok: r.ok, code: r.code, appointments: r.appointments, honest_reply: r.honest_reply || r.message };
    }
    // ── المرضى (حد أدنى، بلا بيانات صحية حساسة) ──
    if (toolName === 'patient.search') {
      let q = supabase.from('clinic_patients').select('id, full_name, phone, internal_id').eq('clinic_id', C);
      if (toolInput.phone) q = q.eq('phone', toolInput.phone); else if (toolInput.name) q = q.ilike('full_name', `%${toolInput.name}%`); else return { ok: false, code: 'missing_input', honest_reply: 'أحتاج الجوال أو الاسم للبحث' };
      const { data: pts } = await q.limit(3);
      if (!(pts || []).length) return { ok: false, code: 'not_found', honest_reply: 'ما لقيت سجلاً بهذه البيانات' };
      return { ok: true, patients: pts.map((x) => ({ id: x.id, name: x.full_name })), honest_reply: 'لقيت سجل المريض — لأكشف تفاصيل مواعيده أحتاج تأكيد رقم الجوال المسجل' };
    }
    // ── الشكاوى والتحويل ──
    if (toolName === 'complaint.create') {
      const ref = 'CMP-' + Date.now().toString(36).toUpperCase();
      const { error } = await supabase.from('extension_operations').insert({ id: randomUUID(), organization_id: organizationId, extension_code: 'clinic', ref, agent_id: agentId, channel, status: 'pending', subject: 'شكوى مريض', detail: { summary: toolInput.summary, clinic_id: C, phone_masked: String(toolInput.phone || '').slice(-4).padStart(String(toolInput.phone || '').length, '•') } });
      if (error) return { ok: false, code: 'save_failed', honest_reply: 'تعذّر تسجيل الشكوى حالياً — أحوّلك لموظف' };
      await log?.({ result: 'success', action: 'clinic.complaint.create', detail: { ref } });
      return { ok: true, ref, honest_reply: `سجّلت شكواك بمرجع ${ref} — يتابعها فريقنا ونعود إليك` };
    }
    if (toolName === 'complaint.get_status') {
      const { data } = await supabase.from('extension_operations').select('ref, status, subject').eq('ref', String(toolInput.ref || '')).maybeSingle();
      if (!data) return { ok: false, code: 'not_found', honest_reply: 'ما لقيت شكوى بهذا المرجع' };
      const m = { pending: 'شكواك قيد المعالجة', completed: 'تم إغلاق الشكوى', in_progress: 'شكواك قيد المتابعة' };
      return { ok: true, status: data.status, honest_reply: m[data.status] || 'شكواك مسجلة لدينا' };
    }
    if (toolName === 'handoff.create') {
      const ref = 'HO-' + Date.now().toString(36).toUpperCase();
      const { error } = await supabase.from('extension_operations').insert({ id: randomUUID(), organization_id: organizationId, extension_code: 'clinic', ref, agent_id: agentId, channel, status: 'pending_staff', priority: /طبي|تأمين|شكوى|فشل/.test(String(toolInput.reason)) ? 'high' : 'normal', subject: 'تحويل لموظف — ' + (toolInput.reason || 'طلب مريض'), detail: { reason: toolInput.reason || 'patient_request', summary: toolInput.summary || null, clinic_id: C } });
      if (error) return { ok: false, code: 'save_failed', honest_reply: 'تعذّر فتح طلب التحويل حالياً — أنا معك، كيف أقدر أساعدك أكثر؟' };
      await log?.({ result: 'success', action: 'clinic.handoff.create', detail: { ref, reason: toolInput.reason } });
      return { ok: true, ref, status: 'pending_staff', honest_reply: `سجّلت طلبك للتحويل لموظف مختص (مرجع ${ref}) — سيبقى معك الموظف خلال دقائق وسيطلع على تفاصيل حالتك` };
    }
    if (toolName === 'handoff.get_status') {
      const { data } = await supabase.from('extension_operations').select('ref, status, subject').eq('ref', String(toolInput.ref || '')).maybeSingle();
      if (!data) return { ok: false, code: 'not_found', honest_reply: 'ما لقيت طلب تحويل بهذا المرجع' };
      return { ok: true, status: data.status, honest_reply: data.status === 'accepted' ? 'الموظف استلم طلبك' : 'طلب التحويل ما زال بانتظار استلام الموظف — لم يتصل بك أحد بعد' };
    }
  }

  /* ---------- الشكاوى ---------- */
  if (extCode === 'complaints' && toolName === 'file_complaint') {
    const ref = 'CMP-' + Date.now().toString(36).toUpperCase();
    const { data: saved, error } = await supabase.from('extension_operations').insert({
      organization_id: organizationId, extension_code: 'complaints', ref,
      customer_name: toolInput.customer_name || null, customer_phone: toolInput.customer_phone || null,
      agent_id: agentId, channel, status: 'new',
      priority: ['low', 'normal', 'high', 'urgent'].includes(toolInput.priority) ? toolInput.priority : 'normal',
      subject: toolInput.category || 'شكوى', detail: toolInput,
    }).select().single();
    if (error || !saved) return { ok: false, code: 'save_failed', message: 'فشل تسجيل الشكوى — لم تُحفظ', db_error: error?.message };
    if (log) await log({ result: 'success', action: 'tool.file_complaint', detail: { ref } });
    return { ok: true, provider: 'internal', ref, saved_id: saved.id, message: `سُجّلت شكواك برقم مرجعي ${ref}` };
  }

  /* ---------- التذاكر ---------- */
  if (extCode === 'tickets' && toolName === 'create_ticket') {
    const ref = 'TKT-' + Date.now().toString(36).toUpperCase();
    const { data: saved, error } = await supabase.from('extension_operations').insert({
      organization_id: organizationId, extension_code: 'tickets', ref,
      customer_name: toolInput.customer_name || null, customer_phone: toolInput.customer_phone || null,
      agent_id: agentId, channel, status: 'open',
      priority: ['low', 'normal', 'high', 'urgent'].includes(toolInput.priority) ? toolInput.priority : 'normal',
      subject: toolInput.subject || 'تذكرة دعم', detail: toolInput,
    }).select().single();
    if (error || !saved) return { ok: false, code: 'save_failed', message: 'فشل إنشاء التذكرة — لم تُحفظ', db_error: error?.message };
    if (log) await log({ result: 'success', action: 'tool.create_ticket', detail: { ref } });
    return { ok: true, provider: 'internal', ref, saved_id: saved.id, message: `أُنشئت تذكرة ${ref} وسيصل التحديث` };
  }

  /* ---------- العملاء المحتملون ---------- */
  if (extCode === 'leads' && toolName === 'capture_lead') {
    const ref = 'LD-' + Date.now().toString(36).toUpperCase();
    const { data: saved, error } = await supabase.from('extension_operations').insert({
      organization_id: organizationId, extension_code: 'leads', ref,
      customer_name: toolInput.name || toolInput.customer_name, customer_phone: toolInput.phone || toolInput.customer_phone,
      agent_id: agentId, channel, status: 'new',
      subject: toolInput.interest || 'عميل محتمل', detail: toolInput,
    }).select().single();
    if (error || !saved) return { ok: false, code: 'save_failed', message: 'فشل تسجيل العميل المحتمل', db_error: error?.message };
    if (log) await log({ result: 'success', action: 'tool.capture_lead', detail: { ref } });
    return { ok: true, provider: 'internal', ref, saved_id: saved.id, message: 'سُجّل اهتمامك وسيواصل معك فريق المبيعات' };
  }

  /* ---------- التحويل البشري والتقييم ---------- */
  if (extCode === 'human_handover' && toolName === 'handover_to_human') {
    // (4.4) تحويل بشري حقيقي: سجل + سبب + ملخص محادثة + حالة متابعة — لا ادعاء انضمام موظف
    const reason = String(toolInput.reason || 'طلب المريض التحدث مع موظف').trim();
    const summary = String(toolInput.summary || toolInput.conversation_summary || '').slice(0, 500);
    const hoRef = 'HO-' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 4).toUpperCase();
    const { data: saved, error } = await supabase.from('extension_operations').insert({
      organization_id: organizationId,
      extension_code: 'human_handover', ref: hoRef,
      agent_id: agentId, channel,
      status: 'pending_staff',              // حالة صادقة: بانتظار موظف — لم ينضم أحد بعد
      priority: /طارئ|طوارئ|emergency/i.test(reason) ? 'high' : (toolInput.priority === 'high' ? 'high' : 'normal'),
      subject: `تحويل بشري: ${reason}`.slice(0, 120),
      detail: { reason, summary, destination: toolInput.destination || null, requested_by: 'agent', conversation_summary: summary },
    }).select().single();
    if (error || !saved) return { ok: false, code: 'handover_save_failed', message: 'تعذر فتح سجل التحويل — سأحاول مرة أخرى أو أعطيك رقم الاستقبال', db_error: error?.message };
    if (log) await log({ result: 'pending_staff', action: 'tool.handover_to_human', detail: { ref: hoRef, reason, priority: saved.priority } });
    const isEmergency = /طارئ|طوارئ|emergency/i.test(reason);
    return {
      ok: true, provider: 'internal', ref: hoRef, status: 'pending_staff',
      message: isEmergency
        ? `سأحوّلك فوراً لموظف مختص — سجل التحول ${hoRef}، ابقى معي لحظة`
        : `سجّلت طلبك للتحويل لموظف مختص (مرجع ${hoRef}) — سيبقى معك الموظف خلال دقائق وسيطلع على تفاصيل حالتك`,
    };
  }
  if (extCode === 'feedback' && toolName === 'collect_feedback') {
    const ref = 'FB-' + Date.now().toString(36).toUpperCase();
    const { data: saved, error } = await supabase.from('extension_operations').insert({
      organization_id: organizationId, extension_code: 'feedback', ref,
      agent_id: agentId, channel, status: 'completed',
      subject: 'تقييم خدمة', detail: toolInput,
    }).select().single();
    if (error || !saved) return { ok: false, code: 'save_failed', message: 'فشل حفظ التقييم' };
    return { ok: true, provider: 'internal', ref, message: 'شكراً لتقييمك' };
  }
  return { ok: false, code: 'not_implemented_internally', message: 'هذه الأداة تعمل عبر مزود خارجي فقط' };
}

export default { getRegistry, getExtension, getCategories, getFutureExtensions, resolveToolCall, executeInternalTool, computeAvailableSlots };
