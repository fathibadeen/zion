/** قوالب القطاعات — Vision 2030 Sector Templates API */
import supabase from './db-client.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();

  // كاش CDN للقراءة العامة فقط (لا مسارات مصادقة): 5 دقائق + إعادة تحقق 10
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  try {
    if (req.method === 'GET') {
      const { code, organization_id } = req.query;
      if (code) {
        const { data, error } = await supabase
          .from('sector_templates')
          .select('*')
          .eq('code', code)
          .eq('is_active', true)
          .maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ error: 'القالب غير موجود' });
        return res.status(200).json(data);
      }
      const { data, error } = await supabase
        .from('sector_templates')
        .select('*')
        .eq('is_active', true)
        .order('sort_order', { ascending: true });
      if (error) throw error;
      return res.status(200).json(data || []);
    }

    if (req.method === 'POST') {
      const token = req.headers.authorization?.replace('Bearer ', '');
      if (!token) return res.status(401).json({ error: 'يجب تسجيل الدخول لتطبيق القالب' });
      const { data: { user }, error: authError } = await supabase.auth.getUser(token);
      if (authError || !user) return res.status(401).json({ error: 'جلسة غير صالحة' });

      const organizationId = req.body?.organization_id;
      const code = req.body?.code;
      if (!organizationId) return res.status(400).json({ error: 'organization_id مطلوب' });
      if (!code) return res.status(400).json({ error: 'code مطلوب' });

      // فحص العضوية الموحد (نفس requireMembership في بقية المنصة): auth_user_id أو البريد المُدعو
      const { data: membership } = await supabase
        .from('organization_members')
        .select('id, role')
        .or(`auth_user_id.eq.${user.id},invited_email.eq.${user.email || 'none@none'}`)
        .eq('organization_id', organizationId)
        .maybeSingle();
      if (!membership) return res.status(403).json({ error: 'لا تملك صلاحية على هذه الشركة' });

      const { data: template, error: tplError } = await supabase
        .from('sector_templates')
        .select('*')
        .eq('code', code)
        .eq('is_active', true)
        .maybeSingle();
      if (tplError || !template) return res.status(404).json({ error: 'القالب غير موجود' });

      const agentCfgRaw = template.agent_config;
      const agentCfg = (agentCfgRaw && typeof agentCfgRaw === 'object' && !Array.isArray(agentCfgRaw)) ? agentCfgRaw : {};
      const agentName = String(req.body?.agent_name || `${template.name_ar} — ${template.sector}`).slice(0, 80);
      // (القسم الثاني) تخصيص من الواجهة: الترحيب والشخصية — قابلة للتعديل هنا ومن محرر الوكيل لاحقاً
      const customGreeting = req.body?.greeting ? String(req.body.greeting).slice(0, 200) : null;
      const customPersonality = req.body?.personality ? String(req.body.personality).slice(0, 600) : null;
      // (تحديث القالب) بيانات العيادة من واجهة الإعداد: تحل محل الروابط الفارغة في معرفة الشركة
      const clinicRaw = req.body?.clinic;
      const clinic = (clinicRaw && typeof clinicRaw === 'object' && !Array.isArray(clinicRaw)) ? clinicRaw : null;

      const { data: agent, error: agentError } = await supabase
        .from('agents')
        .insert({
          organization_id: organizationId,
          name: agentName,
          description: template.tagline,
          language: 'ar-SA',
          dialect: 'saudi',
          voice_id: agentCfg.voice_id || 'lulwa',
          greeting: customGreeting || agentCfg.greeting || 'مرحباً بك',
          // الشخصية في عمود personality الموجود (لا أعمدة وهمية تُفشل الإدراج)
          personality: customPersonality || agentCfg.personality || agentCfg.persona_prompt || '',
          // تعليمات النظام الكاملة (سلوك/سلامة/أدوات) — قابلة للتخصيص لاحقاً من محرر الوكيل
          system_prompt: agentCfg.system_prompt || '',
          temperature: agentCfg.temperature || 0.4,
          max_tokens: agentCfg.max_tokens || 220,
          status: 'draft',
        })
        .select()
        .single();
      if (agentError) throw agentError;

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

      const { data: profileDoc, error: pde } = await supabase
        .from('knowledge_documents')
        .insert({
          organization_id: organizationId,
          agent_id: agent.id,
          title: `معرفة الشركة — ${template.name_ar}`,
          doc_type: 'company_profile',
          status: 'ready',
          source: 'template',
        })
        .select()
        .single();
      if (pde) throw pde;

      const profileChunks = profileFields.map((f, i) => ({
        document_id: profileDoc.id,
        chunk_index: i,
        content: String(f.value),
        question: f.field_key,
        answer: String(f.value),
        keywords: [f.field_key, template.sector],
      }));

      const { data: faqDoc, error: fde } = await supabase
        .from('knowledge_documents')
        .insert({
          organization_id: organizationId,
          agent_id: agent.id,
          title: `أسئلة شائعة — ${template.name_ar}`,
          doc_type: 'faq',
          status: 'ready',
          source: 'template',
        })
        .select()
        .single();
      if (fde) throw fde;

      const faqChunks = faqs.map((f, i) => ({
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

      const extensionCodes = Array.isArray(template.extensions) ? template.extensions : [];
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

      // زيادة عدّاد الاستخدام — الدالة النقطية إن وُجدت، وإلا تحديث مباشر (بلا .catch على سلسلة PostgREST)
      const rpcRes = await supabase.rpc('increment_template_usage', { template_code: code });
      if (rpcRes?.error) {
        await supabase
          .from('sector_templates')
          .update({ usage_count: (template.usage_count || 0) + 1 })
          .eq('code', code);
      }

      return res.status(201).json({
        ok: true,
        agent_id: agent.id,
        agent_name: agent.name,
        template_code: code,
        template_name: template.name_ar,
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
    console.error('sector-templates API error:', err);
    res.status(500).json({ error: err.message });
  }
}
