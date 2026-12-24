/**
 * Clinic API — مساحة عمل العيادة (المرحلة B) + المعالج (المرحلة A)
 * CRUD مهيكل على الجداول: clinics/branches/doctors/services/insurers/patients/appointments
 * عزل مستأجر على الخادم في كل استعلام + سجل تدقيق (§14، §15)
 */
import supabase from './db-client.js';
import { randomUUID } from 'crypto';
import { withApi, requireUser, requireMembership, getOrgId, audit as auditHelper, ApiError, authServiceUnavailable } from '../engine/api-helpers.js';
import { sanitizeLifecyclePayload } from '../engine/agent-lifecycle.js';
import { applyCors } from '../engine/cors.js';
import { enforceRateLimit } from '../engine/api-rate-limit.js';

function cors(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') { res.status(204).end(); return true; }
  return false;
}

async function userFrom(req, res) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) { res.status(401).json({ error: 'يجب تسجيل الدخول' }); return null; }
  let data;
  let error;
  try {
    ({ data, error } = await supabase.auth.getUser(token));
  } catch (e) {
    console.error('[clinic-api] auth service error:', e && (e.stack || e.message || e));
    res.status(503).json({ error: 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.', code: 'db_unavailable', retryable: true });
    return null;
  }
  if (error) {
    if (authServiceUnavailable(error)) {
      res.status(503).json({ error: 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.', code: 'db_unavailable', retryable: true });
      return null;
    }
    res.status(401).json({ error: 'جلسة غير صالحة' });
    return null;
  }
  if (!data || !data.user) { res.status(401).json({ error: 'جلسة غير صالحة' }); return null; }
  return data.user;
}

async function memberOrg(user, organizationId) {
  // نفس مسار api-helpers الموثوق (auth_user_id أو البريد المدعو)
  const { data } = await supabase.from('organization_members')
    .select('id, role, organization_id')
    .or(`auth_user_id.eq.${user.id},invited_email.eq.${user.email || 'none@none'}`)
    .eq('organization_id', organizationId)
    .maybeSingle();
  return data || null;
}

async function audit(organizationId, user, action, entityType, entityId, details) {
  await supabase.from('audit_logs').insert({
    organization_id: organizationId, actor_email: user?.email || 'system', action, entity_type: entityType,
    entity_id: entityId || null, details: details || {}, ip_address: null,
  });
}

const TABLES = {
  branches: 'clinic_branches',
  doctors: 'clinic_doctors',
  services: 'clinic_services',
  insurers: 'clinic_insurers',
  patients: 'clinic_patients',
  appointments: 'clinic_appointments',
  events: 'appointment_events',
};
const RESOURCE_BY_TABLE = Object.fromEntries(Object.entries(TABLES).map(([k, v]) => [v, k]));
const resourceOfTable = (table) => RESOURCE_BY_TABLE[table];

// الحقول القابلة للتحديث لكل مورد (قائمة بيضاء — لا نمرر body كما هو)
const FIELDS = {
  branches: ['name', 'city', 'address', 'maps_url', 'phone', 'working_hours', 'breaks', 'holidays', 'services', 'is_active'],
  doctors: ['name', 'title', 'specialty', 'subspecialty', 'bio', 'image_url', 'branch_id', 'bookable', 'schedule', 'public_display', 'is_active'],
  services: ['department', 'name', 'description', 'specialty', 'duration_minutes', 'price', 'price_type', 'doctor_ids', 'branch_ids', 'is_available', 'booking_conditions', 'insurance_notes'],
  insurers: ['name', 'branches', 'specialties', 'covered_services', 'approval_required', 'conditions', 'notes', 'is_active'],
  patients: ['full_name', 'phone', 'internal_id', 'consents', 'notes'],
  appointments: ['branch_id', 'doctor_id', 'service_id', 'patient_name', 'patient_phone', 'starts_at', 'ends_at', 'status', 'channel', 'notes'],
};

// أعمدة NOT NULL في قاعدة البيانات — لا تُمرَّر null أبداً (تُستبدل بالقيمة الافتراضية)
const NON_NULL_DEFAULTS = {
  branches: { working_hours: {}, breaks: {}, holidays: [], services: [] },
  doctors: { schedule: {}, bookable: true, public_display: true, is_active: true },
  services: { price_type: 'fixed', doctor_ids: [], branch_ids: [], is_available: true },
  insurers: { branches: [], specialties: [], covered_services: [], approval_required: false, is_active: true },
  patients: { consents: {} },
};
function defaultCopy(v) {
  return Array.isArray(v) ? [] : (v && typeof v === 'object' ? {} : v);
}
function nullSafe(resource, row, fillMissing = false) {
  const defaults = NON_NULL_DEFAULTS[resource];
  if (!defaults) return row;
  for (const [k, v] of Object.entries(defaults)) {
    if (row[k] === null || (fillMissing && row[k] === undefined)) row[k] = defaultCopy(v);
  }
  return row;
}

function pick(resource, body) {
  const out = {};
  for (const k of FIELDS[resource] || []) if (body?.[k] !== undefined) out[k] = body[k];
  return nullSafe(resource, out, false);
}

async function clinicFor(organizationId, clinicId) {
  let q = supabase.from('clinics').select('*').eq('organization_id', organizationId);
  if (clinicId) q = q.eq('id', clinicId);
  const { data } = await q.order('created_at', { ascending: true }).limit(1).maybeSingle();
  return data || null;
}

/**
 * وكيل العيادة المرتبط بالشركة: من إعداد إضافة العيادة أولاً، وإلا من مساحة عمل قالبي العيادة.
 * يُستخدم لربط clinics.agent_id حتى يقرأ المعالج إعدادات الوكيل ويحفظها عليه.
 */
async function resolveClinicAgent(organizationId) {
  const { data: ext } = await supabase.from('extension_settings').select('agent_id')
    .eq('organization_id', organizationId).eq('extension_code', 'clinic').limit(1).maybeSingle();
  if (ext?.agent_id) return ext.agent_id;
  const { data: ws } = await supabase.from('workspaces').select('id')
    .eq('organization_id', organizationId).in('template_code', ['clinic', 'healthcare-clinic']).limit(1).maybeSingle();
  if (ws?.id) {
    const { data: agent } = await supabase.from('agents').select('id')
      .eq('organization_id', organizationId).eq('workspace_id', ws.id)
      .order('created_at', { ascending: true }).limit(1).maybeSingle();
    if (agent?.id) return agent.id;
  }
  return null;
}

export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    enforceRateLimit(req, { scope: 'clinic', limit: 300, windowMs: 60_000 });
    const user = await userFrom(req, res);
    if (!user) return;
    const organizationId = req.query.organization_id || req.body?.organization_id;
    if (!organizationId) return res.status(400).json({ error: 'organization_id مطلوب' });
    const member = await memberOrg(user, organizationId);
    if (!member) return res.status(403).json({ error: 'لا تملك صلاحية على هذه الشركة' });

    const view = req.query.view || 'workspace';

    /* ═══ مساحة العمل: كل الأقسام ببيانات فعلية (§7) ═══ */
    if (req.method === 'GET' && view === 'workspace') {
      const clinic = await clinicFor(organizationId, req.query.clinic_id);
      if (!clinic) {
        // توجيه «مساحة العمل» بلا عيادة مهيكلة:
        // إضافة الحجوزات المفعّلة تخزّن حجوزات الوكيل داخلياً في extension_operations — تعمل بلا أي مصدر خارجي.
        const [extRes, wsRes, orgRes] = await Promise.all([
          supabase.from('extension_settings').select('extension_code').eq('organization_id', organizationId).eq('status', 'enabled'),
          supabase.from('workspaces').select('template_code').eq('organization_id', organizationId).eq('status', 'active'),
          supabase.from('organizations').select('business_type').eq('id', organizationId).maybeSingle(),
        ]);
        const enabled = (extRes.data || []).map((r) => r.extension_code);
        const templates = (wsRes.data || []).map((r) => String(r.template_code || '').toLowerCase());
        const business = String(orgRes.data?.business_type || '').toLowerCase();
        const clinicTemplate = business === 'clinic' || business === 'healthcare' || templates.some((t) => /clinic|health|medical/.test(t));
        const bookingEnabled = enabled.includes('booking');
        // قالب العيادة يتقدّم على إضافة الحجوزات العامة: مساحة العمل = مساحة العيادة (ثم المعالج إن لم تُنشأ العيادة)
        const workspace_kind = clinicTemplate ? 'clinic' : bookingEnabled ? 'booking' : 'logistics';
        return res.status(200).json({ clinic: null, sections: [], needs_setup: true, workspace_kind, booking_enabled: bookingEnabled });
      }
      const C = clinic.id;
      const [branches, doctors, services, insurers, patients, appointments, events, complaints, handoffs, calls, msgs] = await Promise.all([
        supabase.from('clinic_branches').select('*').eq('clinic_id', C).order('created_at'),
        supabase.from('clinic_doctors').select('*').eq('clinic_id', C).order('created_at'),
        supabase.from('clinic_services').select('*').eq('clinic_id', C).order('created_at'),
        supabase.from('clinic_insurers').select('*').eq('clinic_id', C).order('created_at'),
        supabase.from('clinic_patients').select('id, full_name, phone, internal_id, consents, created_at').eq('clinic_id', C).order('created_at', { ascending: false }).limit(50),
        supabase.from('clinic_appointments').select('*').eq('clinic_id', C).order('starts_at', { ascending: true }).limit(100),
        supabase.from('appointment_events').select('*').eq('clinic_id', C).order('created_at', { ascending: false }).limit(50),
        supabase.from('extension_operations').select('ref, status, subject, created_at, detail').eq('organization_id', organizationId).eq('extension_code', 'clinic').eq('subject', 'شكوى مريض').or(`detail->>clinic_id.eq.${C},detail->>clinic_id.is.null`).order('created_at', { ascending: false }).limit(20),
        supabase.from('extension_operations').select('ref, status, subject, priority, created_at, detail').eq('organization_id', organizationId).eq('extension_code', 'clinic').like('subject', 'تحويل لموظف%').or(`detail->>clinic_id.eq.${C},detail->>clinic_id.is.null`).order('created_at', { ascending: false }).limit(20),
        supabase.from('calls').select('id, started_at, status, direction, outcome, duration_seconds, channel').eq('organization_id', organizationId).eq('channel', 'phone').order('started_at', { ascending: false }).limit(8),
        supabase.from('whatsapp_messages').select('id, conversation_id, direction, body, timestamp').eq('organization_id', organizationId).order('timestamp', { ascending: false }).limit(8),
      ]);
      return res.status(200).json({
        clinic,
        workspace_kind: 'clinic',
        needs_setup: !clinic.setup_completed,
        sections: {
          branches: branches.data || [],
          doctors: doctors.data || [],
          services: services.data || [],
          insurers: insurers.data || [],
          patients: patients.data || [],
          appointments: appointments.data || [],
          events: events.data || [],
          complaints: complaints.data || [],
          handoffs: handoffs.data || [],
          conversations: { calls: calls.data || [], whatsapp: msgs.data || [] },
        },
      });
    }

    /* ═══ المعالج: جلب حالة الإعداد الحالية (§6 — استكمال لاحق) ═══ */
    if (req.method === 'GET' && view === 'wizard') {
      const clinic = await clinicFor(organizationId, req.query.clinic_id);
      if (!clinic) return res.status(200).json({ clinic: null, step: 0 });
      const C = clinic.id;
      const { data: branches } = await supabase.from('clinic_branches').select('*').eq('clinic_id', C);
      const { data: doctors } = await supabase.from('clinic_doctors').select('*').eq('clinic_id', C);
      const { data: services } = await supabase.from('clinic_services').select('*').eq('clinic_id', C);
      const { data: insurers } = await supabase.from('clinic_insurers').select('*').eq('clinic_id', C);
      let agent = null;
      if (clinic.agent_id) {
        const { data: a } = await supabase.from('agents')
          .select('id, name, status, working_hours, after_hours_behavior, escalation_rules')
          .eq('id', clinic.agent_id).eq('organization_id', organizationId).maybeSingle();
        agent = a || null;
      }
      return res.status(200).json({ clinic, step: clinic.setup_step || 1, branches: branches || [], doctors: doctors || [], services: services || [], insurers: insurers || [], agent });
    }

    /* ═══ المعالج: حفظ خطوة (حفظ تلقائي + رجوع) ═══ */
    if (req.method === 'POST' && view === 'wizard') {
      const { step, clinic_id, profile, branches, doctors, services, insurers, permissions, activate, agent_lifecycle } = req.body || {};
      let clinic = clinic_id ? await clinicFor(organizationId, clinic_id) : await clinicFor(organizationId, null);

      // مطلوب دائماً: اسم العيادة عند أول إنشاء — ورسالة واضحة
      if (!clinic && !profile?.name) return res.status(400).json({ error: 'اسم العيادة مطلوب للبدء' });
      // الخطوة 1: إنشاء/تحديث العيادة (الحد الأدنى للبدء)
      if ((step === 1 || !clinic) && profile) {
        if (!profile?.name) return res.status(400).json({ error: 'اسم العيادة مطلوب للبدء' });
        const row = {
          organization_id: organizationId,
          name: profile.name, display_name: profile.display_name || profile.name,
          facility_type: profile.facility_type || null, primary_specialty: profile.primary_specialty || null,
          description: profile.description || null, phone: profile.phone || null, whatsapp: profile.whatsapp || null,
          email: profile.email || null, website: profile.website || null, city: profile.city || null,
          address: profile.address || null, maps_url: profile.maps_url || null,
          language: profile.language || 'ar-SA', timezone: profile.timezone || 'Asia/Riyadh',
          license_id: profile.license_id || null,
          permissions: permissions || undefined,
          setup_step: Math.max(step || 1, clinic?.setup_step || 1),
        };
        let op;
        if (clinic) op = await supabase.from('clinics').update(row).eq('id', clinic.id).select('*').single();
        else { row.id = randomUUID(); op = await supabase.from('clinics').insert(row).select('*').single(); }
        if (op.error || !op.data) return res.status(400).json({ error: op.error?.message || 'فشل حفظ العيادة' });
        clinic = op.data;
        await audit(organizationId, user, 'clinic.wizard.step1', 'clinics', clinic.id, { name: profile.name });
      }

      const C = clinic.id;

      // ربط العيادة بوكيلها إن لم يكن مربوطاً — يقرأ المعالج دورة حياة الوكيل ويحفظها عليه
      if (!clinic.agent_id) {
        const resolvedAgentId = await resolveClinicAgent(organizationId);
        if (resolvedAgentId) {
          await supabase.from('clinics').update({ agent_id: resolvedAgentId }).eq('id', C).eq('organization_id', organizationId);
          clinic = { ...clinic, agent_id: resolvedAgentId };
        }
      }

      // دورة حياة الوكيل (ساعات العمل/خارج الدوام/قواعد التصعيد) — تُحفظ على الوكيل المرتبط
      if (agent_lifecycle && typeof agent_lifecycle === 'object' && clinic.agent_id) {
        const lifecyclePatch = sanitizeLifecyclePayload(agent_lifecycle);
        if (Object.keys(lifecyclePatch).length) {
          const { error: lifecycleError } = await supabase.from('agents').update(lifecyclePatch)
            .eq('id', clinic.agent_id).eq('organization_id', organizationId);
          if (lifecycleError) return res.status(400).json({ error: 'فشل حفظ دورة حياة الوكيل: ' + lifecycleError.message });
        }
      }

      /**
       * حفظ صفوف خطوة: upsert تفاضلي يحافظ على معرّفات الصفوف القائمة.
       * لا نحذف كل الصفوف ثم نعيد إدراجها — لأن ذلك يفصل المواعيد عن
       * طبيبها/فرعها/خدمتها (branch_id/doctor_id/service_id تصبح معلقة).
       * المطابقة: id إن أرسله العميل، وإلا الاسم (مفتاح طبيعي داخل العيادة).
       */
      const saveRows = async (table, rows, fields) => {
        if (!Array.isArray(rows)) return null;
        const { data: existing, error: readError } = await supabase.from(table)
          .select('id, name').eq('clinic_id', C).eq('organization_id', organizationId);
        if (readError) throw new Error('تعذّر قراءة ' + table + ': ' + readError.message);
        const byId = new Map((existing || []).map((r) => [r.id, r]));
        const byName = new Map((existing || []).map((r) => [String(r.name || '').trim().toLowerCase(), r]));
        const kept = new Set();
        const toInsert = [];
        let updated = 0;
        for (const row of rows) {
          if (!row) continue;
          const clean = {};
          for (const f of fields) if (row[f] !== undefined) clean[f] = row[f];
          if (!Object.keys(clean).length) continue;
          nullSafe(resourceOfTable(table), clean, true);
          const norm = String(clean.name || '').trim().toLowerCase();
          const match = (row.id && byId.get(row.id)) || (norm ? byName.get(norm) : null);
          if (match && !kept.has(match.id)) {
            const { error } = await supabase.from(table).update(clean)
              .eq('id', match.id).eq('clinic_id', C).eq('organization_id', organizationId);
            if (error) throw new Error('تعذّر تحديث ' + table + ': ' + error.message);
            kept.add(match.id);
            updated += 1;
          } else {
            toInsert.push({ id: randomUUID(), ...clean, organization_id: organizationId, clinic_id: C });
          }
        }
        const removed = [...byId.keys()].filter((id) => !kept.has(id));
        if (removed.length) {
          // حذف صريح فقط لما أزاله المستخدم — وفشل الحذف يُبلّغ به بوضوح (لا حذف صامت مرتبط)
          const { error } = await supabase.from(table).delete()
            .in('id', removed).eq('clinic_id', C).eq('organization_id', organizationId);
          if (error) throw new Error('تعذّر حذف سجلات مرتبطة في ' + table + ' (' + error.message + ') — أزل الارتباط أولاً');
        }
        if (toInsert.length) {
          const { error } = await supabase.from(table).insert(toInsert);
          if (error) throw new Error('فشل حفظ ' + table + ': ' + error.message);
        }
        return { count: kept.size + toInsert.length, inserted: toInsert.length, updated, deleted: removed.length };
      };

      if (step === 2 && branches) await saveRows('clinic_branches', branches.filter((b) => b.name).map((b) => ({
        ...(b.id ? { id: b.id } : {}),
        name: b.name, city: b.city || null, address: b.address || null, maps_url: b.maps_url || null, phone: b.phone || null,
        working_hours: b.working_hours || null, breaks: b.breaks || null, holidays: b.holidays || null, is_active: b.is_active !== false,
      })), FIELDS.branches);
      if (step === 3 && doctors) await saveRows('clinic_doctors', doctors.filter((d) => d.name).map((d) => ({
        ...(d.id ? { id: d.id } : {}),
        name: d.name, title: d.title || null, specialty: d.specialty || null, subspecialty: d.subspecialty || null, bio: d.bio || null,
        branch_id: d.branch_id || null, bookable: d.bookable !== false, schedule: d.schedule || null, is_active: d.is_active !== false,
      })), FIELDS.doctors);
      if (step === 4 && services) await saveRows('clinic_services', services.filter((s) => s.name).map((s) => ({
        ...(s.id ? { id: s.id } : {}),
        department: s.department || null, name: s.name, description: s.description || null, specialty: s.specialty || null,
        duration_minutes: s.duration_minutes || 30, price: s.price ?? null, price_type: s.price_type || 'fixed',
        doctor_ids: s.doctor_ids || [], branch_ids: s.branch_ids || [], is_available: s.is_available !== false,
        booking_conditions: s.booking_conditions || null, insurance_notes: s.insurance_notes || null,
      })), FIELDS.services);
      if (step === 5 && insurers) await saveRows('clinic_insurers', insurers.filter((i) => i.name).map((i) => ({
        ...(i.id ? { id: i.id } : {}),
        name: i.name, branches: i.branches || [], specialties: i.specialties || [], covered_services: i.covered_services || [],
        approval_required: !!i.approval_required, conditions: i.conditions || null, notes: i.notes || null, is_active: i.is_active !== false,
      })), FIELDS.insurers);

      if (step === 6 && permissions) {
        await supabase.from('clinics').update({ permissions, setup_step: 6 }).eq('id', C).eq('organization_id', organizationId);
        // الصلاحيات مرتبطة بعمليات حقيقية: ننصف إضافة clinic على الوكيل (تُستخدم فعلياً من المحرك)
        if (clinic.agent_id) {
          const { data: cfg } = await supabase.from('extension_settings').select('*').eq('organization_id', organizationId).eq('agent_id', clinic.agent_id).eq('extension_code', 'clinic').maybeSingle();
          const perms = {};
          for (const [k, v] of Object.entries(permissions)) perms[k] = !!v;
          if (cfg) await supabase.from('extension_settings').update({ status: 'enabled', permissions: perms, external_status: 'not_applicable' }).eq('id', cfg.id).eq('organization_id', organizationId);
          else await supabase.from('extension_settings').insert({ organization_id: organizationId, agent_id: clinic.agent_id, extension_code: 'clinic', status: 'enabled', permissions: perms, external_status: 'not_applicable', config: {} });
        }
      }

      // الخطوة 7: تفعيل — تعليمات مبنية على البيانات الفعلية + معرفة من الجداول المهيكلة
      if (step === 7 || activate) {
        const [{ data: br }, { data: docs }, { data: svcs }] = await Promise.all([
          supabase.from('clinic_branches').select('*').eq('clinic_id', C),
          supabase.from('clinic_doctors').select('*').eq('clinic_id', C),
          supabase.from('clinic_services').select('*').eq('clinic_id', C),
        ]);
        const hoursLine = (br || []).map((b) => `${b.name}: ` + Object.entries(b.working_hours || {}).filter(([, v]) => v?.from).map(([d, v]) => `${d} ${v.from}-${v.to}`).join(', ')).join(' | ');
        const prompt = [
          `أنت موظف استقبال في «${clinic.display_name || clinic.name}»${clinic.city ? ' في ' + clinic.city : ''}. تعمل بجدول نظام الحجوزات الفعلي (clinic_appointments).`,
          'اقرأ المواعيد المتاحة فقط عبر أداة appointment.get_available_slots، ولا تختلق وقتاً أو طبيباً أو سعراً.',
          (docs || []).length ? 'الأطباء الفعليون: ' + docs.map((d) => `${d.name}${d.specialty ? ' (' + d.specialty + ')' : ''}${d.bookable === false ? ' — غير متاح للحجز' : ''}`).join('، ') + '.' : 'أسماء الأطباء غير مهيأة — لا تختلق أسماء، وحوّل للموظف.',
          (svcs || []).length ? 'الخدمات الفعلية: ' + svcs.map((s) => `${s.name}${s.price != null ? ' (' + s.price + ' ريال)' : ''}`).join('، ') + '.' : 'الخدمات غير مهيأة — لا تذكر أسعاراً غير معلنة.',
          (hoursLine ? 'أوقات العمل: ' + hoursLine : ''),
          'عند سؤال طبي: أنت موظف استقبال إداري وليس طبيباً — لا تشخّص ولا تصف دواءً ولا جرعة؛ اعرض حجز موعد أو التحويل لموظف.',
          'عند مؤشرات طارئة: وجّه للإسعاف 997 ولا تدّعي أنك استدعيت الإسعاف.',
          'قبل كشف تفاصيل موعد أي مريض: تحقق من رقم الجوال المسجل (أداة appointment.search).',
          'عند تعطل نظام الحجز أو فشل الأداة: لا تدّعي نجاح الحجز؛ سجّل طلباً وحوّل للموظف.',
        ].filter(Boolean).join('\n');
        await supabase.from('clinics').update({ setup_completed: true, setup_step: 7 }).eq('id', C).eq('organization_id', organizationId);
        if (clinic.agent_id) await supabase.from('agents').update({ system_prompt: prompt }).eq('id', clinic.agent_id).eq('organization_id', organizationId);
        // معرفة مبنية على الجداول (مصدر واحد للحقيقة)
        const { data: kd } = await supabase.from('knowledge_documents').select('id').eq('organization_id', organizationId).eq('title', 'بيانات العيادة المهيكلة').maybeSingle();
        if (kd) { await supabase.from('knowledge_chunks').delete().eq('document_id', kd.id); await supabase.from('knowledge_documents').delete().eq('id', kd.id); }
        const { data: nd } = await supabase.from('knowledge_documents').insert({ id: randomUUID(), organization_id: organizationId, agent_id: clinic.agent_id, title: 'بيانات العيادة المهيكلة', doc_type: 'company_profile', status: 'ready' }).select().single();
        if (nd) {
          const chunks = [
            ['clinic_name', clinic.name], ['branches', (br || []).map((b) => b.name + (b.address ? ': ' + b.address : '')).join(' | ') || 'غير مضبوطة'],
            ['working_hours', hoursLine || 'غير مضبوطة'], ['address', clinic.address || 'غير مضبوط'], ['phone', clinic.phone || 'غير مضبوط'],
            ['doctors_list', (docs || []).map((d) => d.name + (d.specialty ? ': ' + d.specialty : '')).join(' | ') || 'غير مضبوطة'],
            ['services', (svcs || []).map((s) => s.name).join(' | ') || 'غير مضبوطة'],
            ['consultation_fees', (svcs || []).filter((s) => s.price != null).map((s) => s.name + ': ' + s.price + ' ريال').join(' | ') || 'غير معلنة'],
          ].filter(([, v]) => v).map(([question, answer]) => ({ document_id: nd.id, organization_id: organizationId, chunk_index: 0, question, answer }));
          await supabase.from('knowledge_chunks').insert(chunks);
        }
        await audit(organizationId, user, 'clinic.wizard.activated', 'clinics', C, { doctors: (docs || []).length, services: (svcs || []).length });
      } else {
        // أي حقول ملف مرفقة (ولو في خطوات لاحقة) تُطبَّق فوراً — لا يُفقد ما كتبه المستخدم
        const profilePatch = {};
        for (const k of ['name', 'display_name', 'facility_type', 'primary_specialty', 'description', 'phone', 'whatsapp', 'email', 'website', 'city', 'address', 'maps_url', 'language', 'timezone', 'license_id']) {
          if (profile?.[k] !== undefined && profile?.[k] !== null && String(profile[k]).trim() !== '') profilePatch[k] = profile[k];
        }
        const patch = { setup_step: Math.max(step || 1, clinic.setup_step || 1), ...(Object.keys(profilePatch).length ? profilePatch : {}) };
        await supabase.from('clinics').update(patch).eq('id', C).eq('organization_id', organizationId);
      }
      await audit(organizationId, user, 'clinic.wizard.step' + step, 'clinics', C, {});
      return res.status(200).json({ ok: true, clinic_id: C, agent_id: clinic.agent_id || null, step: step || 1, saved_at: new Date().toISOString() });
    }

    /* ═══ CRUD عام على الموارد المهيكلة ═══ */
    const resource = req.query.resource || req.body?.resource;
    const table = TABLES[resource];
    if (!table) return res.status(400).json({ error: 'مورد غير معروف: ' + resource });
    const clinic = await clinicFor(organizationId, req.query.clinic_id || req.body?.clinic_id);
    if (!clinic) return res.status(404).json({ error: 'أنشئ العيادة من المعالج أولاً' });
    const C = clinic.id;

    if (req.method === 'POST') {
      const row = pick(resource, req.body);
      row.organization_id = organizationId;
      row.clinic_id = C;
      row.id = randomUUID();
      const { data, error } = await supabase.from(table).insert(row).select('*').single();
      if (error) return res.status(400).json({ error: error.message });
      await audit(organizationId, user, 'clinic.' + resource + '.create', table, data.id, {});
      return res.status(201).json(data);
    }
    if (req.method === 'PUT') {
      const id = req.body?.id;
      if (!id) return res.status(400).json({ error: 'id مطلوب' });
      // عزل المستأجر: التعديل مشروط بالعيادة والشركة معاً
      const { data, error } = await supabase.from(table).update(pick(resource, req.body)).eq('id', id).eq('clinic_id', C).eq('organization_id', organizationId).select('*').single();
      if (error || !data) return res.status(400).json({ error: error?.message || 'تعذّر التحديث' });
      if (resource === 'appointments') {
        await supabase.from('appointment_events').insert({ id: randomUUID(), organization_id: organizationId, clinic_id: C, appointment_id: id, event_type: 'status_' + (data.status || 'updated'), actor: user.email, actor_type: 'staff', result: data.status, detail: {} });
      }
      await audit(organizationId, user, 'clinic.' + resource + '.update', table, id, { status: data.status || null });
      return res.status(200).json(data);
    }
    if (req.method === 'DELETE') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id مطلوب' });
      const { error } = await supabase.from(table).delete().eq('id', id).eq('clinic_id', C).eq('organization_id', organizationId);
      if (error) return res.status(400).json({ error: error.message });
      await audit(organizationId, user, 'clinic.' + resource + '.delete', table, id, {});
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: 'الطريقة غير مدعومة' });
  } catch (err) {
    console.error('[clinic-api]', err);
    return res.status(500).json({ error: err.message });
  }
}
