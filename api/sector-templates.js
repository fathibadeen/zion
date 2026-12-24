/** قوالب القطاعات — Vision 2030 Sector Templates API */
import { randomUUID } from 'crypto';
import supabase from './db-client.js';
import { enforceRateLimit } from '../engine/api-rate-limit.js';
import { applyCors } from '../engine/cors.js';
import { authServiceUnavailable } from '../engine/api-helpers.js';
import { requireStaff } from '../engine/admin-auth.js';
import {
  snapshotTemplate, checkTemplateRequirements, listTemplateVersions, loadTemplateVersion,
  publishTemplateVersion, mergeWorkspaceSettings,
} from '../engine/template-packages.js';
import { workflowFromTemplate } from '../engine/workflows.js';
import { normalizeTemplateCode } from '../engine/template-codes.js';

/**
 * يبحث عن القالب برمزه القياسي أولاً ثم بالرمز الخام (توافق مع الروابط القديمة).
 * يعيد صف القالب، ورمزه `row.code` هو الرمز الموحد الذي يُخزَّن في مساحة العمل.
 */
async function findTemplate(rawCode, { activeOnly = false } = {}) {
  const raw = String(rawCode || '').trim();
  if (!raw) return null;
  const normalized = normalizeTemplateCode(raw) || raw;
  for (const candidate of [...new Set([normalized, raw])]) {
    let query = supabase.from('sector_templates').select('*').eq('code', candidate);
    if (activeOnly) query = query.eq('is_active', true);
    const { data, error } = await query.maybeSingle();
    if (!error && data) return data;
  }
  return null;
}

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  enforceRateLimit(req, { scope: 'sector-templates', limit: 120, windowMs: 60_000 });

  // كاش CDN للقراءة العامة فقط (لا مسارات مصادقة): 5 دقائق + إعادة تحقق 10
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  try {
    if (req.method === 'GET') {
      const code = req.query.code;
      if (code) {
        const templateRow = await findTemplate(code, { activeOnly: true });
        const resolvedCode = templateRow ? templateRow.code : (normalizeTemplateCode(code) || String(code).trim());
        // قائمة الإصدارات (P1-3) — تتطلب جدول template_versions
        if (req.query.versions) {
          const result = await listTemplateVersions(resolvedCode);
          return res.status(200).json({ code: resolvedCode, ...result });
        }
        // لقطة إصدار محدد
        if (req.query.version) {
          const version = await loadTemplateVersion(resolvedCode, req.query.version);
          if (!version) return res.status(404).json({ error: 'الإصدار غير موجود' });
          return res.status(200).json({ code: resolvedCode, version: version.version, changelog: version.changelog, published_at: version.published_at, snapshot: version.snapshot });
        }
        if (!templateRow) return res.status(404).json({ error: 'القالب غير موجود' });
        let currentVersion = null;
        try {
          const { versions } = await listTemplateVersions(resolvedCode);
          const current = versions.find((v) => v.is_current) || versions[0];
          currentVersion = current ? current.version : null;
        } catch { /* جدول الإصدارات غير متاح — نكمل بلا رقم إصدار */ }
        return res.status(200).json({ ...templateRow, code: resolvedCode, current_version: currentVersion });
      }
      const { data, error } = await supabase
        .from('sector_templates')
        .select('*')
        .eq('is_active', true)
        .order('sort_order', { ascending: true });
      if (error) throw error;
      // إصدار حالٍ لكل قالب (إن وُجد جدول template_versions)
      const versionByCode = {};
      try {
        const { data: versionRows, error: versionsError } = await supabase
          .from('template_versions')
          .select('template_code, version, is_current')
          .order('version', { ascending: false });
        if (!versionsError) {
          for (const row of versionRows || []) {
            if (!versionByCode[row.template_code] || row.is_current) versionByCode[row.template_code] = row.version;
          }
        }
      } catch { /* migration 0017 غير مطبّق بعد */ }
      return res.status(200).json((data || []).map((t) => ({ ...t, current_version: versionByCode[t.code] || null })));
    }

    if (req.method === 'POST') {
      // نشر/استعادة إصدار قالب — لموظفي المنصة فقط (P1-3)
      if (req.body?.action === 'publish_version' || req.body?.action === 'restore_version') {
        const staffAuth = await requireStaff(req, ['super_admin', 'admin']);
        if (!req.body?.code) return res.status(400).json({ error: 'code مطلوب' });
        const templateRow = await findTemplate(req.body.code);
        if (!templateRow) return res.status(404).json({ error: 'القالب غير موجود' });
        const staffCode = templateRow.code;
        let source = templateRow;
        let note = req.body?.changelog ? String(req.body.changelog).slice(0, 500) : null;
        if (req.body.action === 'restore_version') {
          const target = await loadTemplateVersion(staffCode, req.body.version);
          if (!target) return res.status(404).json({ error: 'الإصدار غير موجود' });
          const restoredSnapshot = snapshotTemplate(target.snapshot);
          source = { ...templateRow, ...restoredSnapshot, id: templateRow.id, code: templateRow.code };
          note = note || `استعادة الإصدار ${target.version}`;
          const { error: restoreError } = await supabase
            .from('sector_templates')
            .update({ ...restoredSnapshot, code: templateRow.code })
            .eq('id', templateRow.id);
          if (restoreError) throw restoreError;
        }
        const reqCheck = checkTemplateRequirements(source);
        if (!reqCheck.ok) return res.status(400).json({ error: `القالب غير مكتمل المتطلبات: ${reqCheck.missing.join('، ')}` });
        const staff = staffAuth && staffAuth.staff ? staffAuth.staff : null;
        const published = await publishTemplateVersion({
          template: source,
          changelog: note,
          publishedBy: (staff && staff.email) || (staffAuth && staffAuth.user && staffAuth.user.email) || 'staff',
        });
        return res.status(201).json({ ok: true, template_code: staffCode, version: published.version, is_current: true, changelog: published.changelog });
      }
      const token = req.headers.authorization?.replace('Bearer ', '');
      if (!token) return res.status(401).json({ error: 'يجب تسجيل الدخول لتطبيق القالب' });
      const { data: { user }, error: authError } = await supabase.auth.getUser(token).catch((e) => ({ data: { user: null }, error: e }));
      if (authError && authServiceUnavailable(authError)) return res.status(503).json({ error: 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.', code: 'db_unavailable', retryable: true });
      if (authError || !user) return res.status(401).json({ error: 'جلسة غير صالحة' });

      // organization_id قد يأتي في جسم الطلب أو في المسار (api() في الواجهة يضيفه للـquery)
      const organizationId = req.body?.organization_id || req.query?.organization_id;
      const codeRaw = req.body?.code;
      if (!organizationId) return res.status(400).json({ error: 'organization_id مطلوب' });
      if (!codeRaw) return res.status(400).json({ error: 'code مطلوب' });

      // فحص العضوية الموحد (نفس requireMembership في بقية المنصة): auth_user_id أو البريد المُدعو
      const { data: membership } = await supabase
        .from('organization_members')
        .select('id, role')
        .or(`auth_user_id.eq.${user.id},invited_email.eq.${user.email || 'none@none'}`)
        .eq('organization_id', organizationId)
        .maybeSingle();
              if (!membership) return res.status(403).json({ error: 'لا تملك صلاحية على هذه الشركة' });
      if (membership.role === 'member') return res.status(403).json({ error: 'تطبيق القالب وإنشاء وكيل يتطلب صلاحية مالك أو مسؤول' });
      enforceRateLimit(req, { scope: 'template-apply', identity: user.id, limit: 10, windowMs: 60_000 });

      const templateRow = await findTemplate(codeRaw, { activeOnly: true });
      if (!templateRow) return res.status(404).json({ error: 'القالب غير موجود' });
      // الرمز الموحد = رمز صف القالب نفسه (نفس ما يُخزَّن في workspaces.template_code)
      const code = templateRow.code;
      let template = templateRow;

      // إصدارات القالب (P1-3): تطبيق إصدار محدد يستخدم لقطته الثابتة؛ وإلا يُطبَّق
      // محتوى القالب الحالي ويُسجَّل رقم إصداره الحالي للتوثيق فقط.
      const requestedVersion = req.body?.template_version ?? null;
      let appliedVersion = null;
      if (requestedVersion !== null && requestedVersion !== '') {
        const versionRow = await loadTemplateVersion(code, requestedVersion);
        if (!versionRow) return res.status(404).json({ error: `إصدار القالب ${requestedVersion} غير موجود` });
        appliedVersion = Number(versionRow.version);
        template = { ...template, ...snapshotTemplate(versionRow.snapshot) };
      } else {
        try {
          const versionRow = await loadTemplateVersion(code, null);
          appliedVersion = versionRow ? Number(versionRow.version) : null;
        } catch { /* جدول الإصدارات غير مطبّق بعد */ }
      }
      const requirements = checkTemplateRequirements(template);
      if (!requirements.ok) {
        return res.status(400).json({ error: `القالب غير مكتمل المتطلبات: ${requirements.missing.join('، ')}` });
      }

      const agentCfgRaw = template.agent_config;
      const agentCfg = (agentCfgRaw && typeof agentCfgRaw === 'object' && !Array.isArray(agentCfgRaw)) ? agentCfgRaw : {};
      const agentName = String(req.body?.agent_name || `${template.name_ar} — ${template.sector}`).slice(0, 80);
      // (القسم الثاني) تخصيص من الواجهة: الترحيب والشخصية — قابلة للتعديل هنا ومن محرر الوكيل لاحقاً
      const customGreeting = req.body?.greeting ? String(req.body.greeting).slice(0, 200) : null;
      const customPersonality = req.body?.personality ? String(req.body.personality).slice(0, 600) : null;
      // (تحديث القالب) بيانات العيادة من واجهة الإعداد: تحل محل الروابط الفارغة في معرفة الشركة
      const clinicRaw = req.body?.clinic;
      const clinic = (clinicRaw && typeof clinicRaw === 'object' && !Array.isArray(clinicRaw)) ? clinicRaw : null;

      // مساحة عمل للقالب (migration 0015): إن لم يُطبَّق الجدول نكمل بلا ربط بدل إفشال التطبيق
      let workspaceId = null;
      let createdWorkspaceId = null;
      try {
        if (req.body?.workspace_id) {
          const { data: ws } = await supabase
            .from('workspaces')
            .select('id, settings')
            .eq('id', req.body.workspace_id)
            .eq('organization_id', organizationId)
            .maybeSingle();
          if (!ws) return res.status(404).json({ error: 'مساحة العمل غير موجودة في هذه الشركة' });
          workspaceId = ws.id;
          if (appliedVersion != null) {
            await supabase
              .from('workspaces')
              .update({
                template_code: code,
                settings: mergeWorkspaceSettings(ws.settings, { template_code: code, template_version: appliedVersion }),
                updated_at: new Date().toISOString(),
              })
              .eq('id', ws.id)
              .eq('organization_id', organizationId);
          }
        } else {
          const wsName = String(req.body?.workspace_name || template.name_ar || template.name || 'مساحة العمل').trim().slice(0, 120);
          const wsRow = {
            organization_id: organizationId,
            name: wsName,
            template_code: code,
            status: 'active',
            settings: { template_code: code, template_version: appliedVersion },
          };
          const { data: ws, error: wsError } = await supabase
            .from('workspaces')
            .insert(wsRow)
            .select('id')
            .single();
          if (!wsError && ws) {
            workspaceId = ws.id;
            createdWorkspaceId = ws.id;
          } else if (wsError && !/PGRST205|42P01|schema cache/i.test(`${wsError.code || ''} ${wsError.message || ''}`)) {
            // tolerance only for schema cache errors
            console.warn('[sector-templates] workspace create skipped:', wsError.message);
          }
        }
      } catch (wsException) {
        console.warn('[sector-templates] workspace step skipped:', wsException.message);
      }

      const agentRow = {
          organization_id: organizationId,
          name: agentName,
          description: template.tagline,
          // القيمة الموحدة 'ar' — كانت 'ar-SA' تكسر تطبيع api/agents.js عند أي تعديل
          language: 'ar',
          dialect: 'saudi',
          voice_id: agentCfg.voice_id || 'lulwa',
          greeting: customGreeting || agentCfg.greeting || 'مرحباً بك',
          // الشخصية في عمود personality الموجود (لا أعمدة وهمية تُفشل الإدراج)
          personality: customPersonality || agentCfg.personality || agentCfg.persona_prompt || '',
          // تعليمات النظام الكاملة (سلوك/سلامة/أدوات) — قابلة للتخصيص لاحقاً من محرر الوكيل
          system_prompt: agentCfg.system_prompt || agentCfg.persona_prompt || '',
          temperature: agentCfg.temperature || 0.4,
          max_tokens: agentCfg.max_tokens || 220,
          status: 'draft',
      };
      if (workspaceId) agentRow.workspace_id = workspaceId;

      const { data: agent, error: agentError } = await supabase
        .from('agents')
        .insert(agentRow)
        .select()
        .single();
      if (agentError) {
        if (createdWorkspaceId) await supabase.from('workspaces').delete().eq('id', createdWorkspaceId).eq('organization_id', organizationId);
        throw agentError;
      }

      // كل ما يلي يعتمد على نجاح بعضه: عند أي فشل نحذف الوكيل (وتحذف المستندات
      // والمقاطع معه بالـcascade) حتى لا تبقى بيانات نصف مكتملة تشوّش المستخدم.
      const extensionCodes = Array.isArray(template.extensions) ? template.extensions : [];
      let workflowsCreated = 0;
      try {

      // تطبيع المعرفة: jsonb قد يُعاد نصاً من بعض الطبقات — نضمن كائناً حقيقياً قبل Object.entries
      const normalizeSeed = (raw) => {
        let seed = raw;
        if (typeof seed === 'string') { try { seed = JSON.parse(seed); } catch { seed = {}; } }
        if (!seed || typeof seed !== 'object' || Array.isArray(seed)) return {};
        return seed;
      };
      const knowledgeSeed = normalizeSeed(template.knowledge_seed);
      const profileObj = normalizeSeed(knowledgeSeed.profile);
      // بيانات العيادة المدخلة تحل محل الروابط — بلا اختلاق: ما دخله المستخدم يُستخدم، وما لم يُدخل يبقى رابطاً يُطلب لاحقاً
      const clinicFieldMap = {
        name: 'clinic_name', branches: 'branches', doctors: 'doctors_list', specialties: 'specialties',
        working_hours: 'working_hours', slots: 'available_slots', fees: 'consultation_fees',
        insurance: 'insurance', cancellation_policy: 'cancellation_policy',
      };
      if (clinic) {
        for (const [k, dbKey] of Object.entries(clinicFieldMap)) {
          const v = clinic[k];
          if (v != null && String(v).trim() && !/^\[أضف/.test(String(v).trim())) {
            profileObj[dbKey] = String(v).trim();
          }
        }
      }
      const profileFields = Object.entries(profileObj).map(([k, v]) => ({ field_key: k, value: String(v) }));
      const faqs = Array.isArray(knowledgeSeed.faqs) ? knowledgeSeed.faqs : [];

      const profileDocRow = {
          organization_id: organizationId,
          agent_id: agent.id,
          title: `معرفة الشركة — ${template.name_ar}`,
          doc_type: 'company_profile',
          status: 'ready',
          source: 'template',
      };
      if (workspaceId) profileDocRow.workspace_id = workspaceId;
      const { data: profileDoc, error: pde } = await supabase
        .from('knowledge_documents')
        .insert(profileDocRow)
        .select()
        .single();
      if (pde) throw pde;

      const profileChunks = profileFields.map((f, i) => ({
        organization_id: organizationId,
        document_id: profileDoc.id,
        chunk_index: i,
        content: String(f.value),
        question: f.field_key,
        answer: String(f.value),
        keywords: [f.field_key, template.sector],
      }));

      const faqDocRow = {
          organization_id: organizationId,
          agent_id: agent.id,
          title: `أسئلة شائعة — ${template.name_ar}`,
          doc_type: 'faq',
          status: 'ready',
          source: 'template',
      };
      if (workspaceId) faqDocRow.workspace_id = workspaceId;
      const { data: faqDoc, error: fde } = await supabase
        .from('knowledge_documents')
        .insert(faqDocRow)
        .select()
        .single();
      if (fde) throw fde;

      const faqChunks = faqs.map((f, i) => ({
        organization_id: organizationId,
        document_id: faqDoc.id,
        chunk_index: i,
        content: `${f.question}\n${f.answer}`,
        question: f.question,
        answer: f.answer,
        keywords: [f.question.split(' ').slice(0, 3).join(' ')],
      }));

      const allChunks = [...profileChunks, ...faqChunks];
      if (allChunks.length) {
        const { error: chunkError } = await supabase.from('knowledge_chunks').insert(allChunks);
        if (chunkError) throw chunkError;
      }

      for (const extCode of extensionCodes) {
        const { data: existingSetting } = await supabase
          .from('extension_settings')
          .select('id')
          .eq('organization_id', organizationId)
          .eq('extension_code', extCode)
          .maybeSingle();
        if (existingSetting) {
          await supabase
            .from('extension_settings')
            .update({ agent_id: agent.id, status: 'enabled', allowed_channels: ['phone', 'whatsapp', 'widget'], permissions: ['read', 'write'], fields: [], external_status: 'not_connected' })
            .eq('id', existingSetting.id);
        } else {
          await supabase
            .from('extension_settings')
            .insert({
              organization_id: organizationId,
              extension_code: extCode,
              agent_id: agent.id,
              status: 'enabled',
              allowed_channels: ['phone', 'whatsapp', 'widget'],
              permissions: ['read', 'write'],
              fields: [],
              external_status: 'not_connected',
            });
        }
      }

      // قالب العيادة: أنشئ/اربط صف العيادة بالوكيل حتى يفتح المعالج ولوحة العيادة مباشرة
      if (extensionCodes.includes('clinic') || normalizeTemplateCode(code) === 'healthcare-clinic') {
        try {
          const { data: existingClinic } = await supabase.from('clinics').select('id, agent_id')
            .eq('organization_id', organizationId).order('created_at', { ascending: true }).limit(1).maybeSingle();
          if (!existingClinic) {
            const newClinic = {
              id: randomUUID(), organization_id: organizationId, agent_id: agent.id,
              name: (clinic && clinic.name && String(clinic.name).trim()) || template.name_ar,
              timezone: 'Asia/Riyadh', setup_step: 1, permissions: {},
            };
            const { error: clinicErr } = await supabase.from('clinics').insert(newClinic);
            if (clinicErr) throw clinicErr;
          } else if (!existingClinic.agent_id) {
            await supabase.from('clinics').update({ agent_id: agent.id }).eq('id', existingClinic.id).eq('organization_id', organizationId);
          }
        } catch (clinicErr) {
          if (!/PGRST205|42P01|schema cache/i.test(`${clinicErr.code || ''} ${clinicErr.message || ''}`)) throw clinicErr;
        }
      }

      // مسارات العمل من القالب: تُنشأ كمسودات قابلة للتخصيص بمعزل عن القالب الأصلي
      const templateWorkflows = Array.isArray(agentCfg.workflows) ? agentCfg.workflows : [];
      for (const wf of templateWorkflows) {
        const converted = workflowFromTemplate(wf);
        if (!converted) continue;
        const wfRow = {
          organization_id: organizationId,
          agent_id: agent.id,
          name: converted.name,
          description: converted.description,
          trigger: 'inbound_call',
          status: 'draft',
          definition: converted.definition,
          created_by: `template:${code}`,
        };
        if (workspaceId) wfRow.workspace_id = workspaceId;
        const { error: wfError } = await supabase.from('workflows').insert(wfRow);
        if (!wfError) workflowsCreated += 1;
        else if (!/PGRST205|42P01|schema cache/i.test(`${wfError.code || ''} ${wfError.message || ''}`)) {
          console.warn('[sector-templates] workflow seed skipped:', wfError.message);
        }
      }

      // زيادة عدّاد الاستخدام — الدالة النقطية إن وُجدت، وإلا تحديث مباشر (بلا .catch على سلسلة PostgREST)
      const rpcRes = await supabase.rpc('increment_template_usage', { template_code: code });
      if (rpcRes?.error) {
        await supabase
          .from('sector_templates')
          .update({ usage_count: (template.usage_count || 0) + 1 })
          .eq('code', code);
      }

      } catch (setupError) {
        // تراجع كامل: فصل الإضافات ثم حذف الوكيل (يحذف المعرفة المرتبطة به)
        try {
          await supabase
            .from('extension_settings')
            .update({ agent_id: null, status: 'needs_setup' })
            .eq('organization_id', organizationId)
            .eq('agent_id', agent.id);
          await supabase.from('workflows').delete().eq('organization_id', organizationId).eq('agent_id', agent.id);
          await supabase.from('agents').delete().eq('id', agent.id).eq('organization_id', organizationId);
          if (createdWorkspaceId) await supabase.from('workspaces').delete().eq('id', createdWorkspaceId).eq('organization_id', organizationId);
        } catch (cleanupError) {
          console.error('sector-templates rollback failed:', cleanupError.message);
        }
        throw setupError;
      }

      return res.status(201).json({
        ok: true,
        agent_id: agent.id,
        agent_name: agent.name,
        workspace_id: workspaceId,
        template_code: code,
        template_version: appliedVersion,
        template_name: template.name_ar,
        workflows_created: workflowsCreated,
        extensions_activated: extensionCodes,
        knowledge_documents: 2,
        next_steps: [
          'راجع شخصية الوكيل ورسالة الترحيب في /app/agents/edit',
          'أكمل بيانات الشركة الحقيقية في /app/knowledge',
          'اختبر الوكيل في /app/agents/test قبل النشر',
        ],
      });
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    const status = err && err.statusCode ? err.statusCode : 500;
    if (status >= 500) console.error('sector-templates API error:', err);
    res.status(status).json({ error: err.message });
  }
}
