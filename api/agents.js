import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';
import { saveKnowledge } from '../engine/knowledge.js';
import { normalizeLanguage } from '../engine/language.js';
import { sanitizeLifecyclePayload } from '../engine/agent-lifecycle.js';
import { ORPHEUS_SA_VOICES, DEFAULT_VOICE } from '../engine/providers/tts.js';
import { getPlatformProvider } from '../engine/providers/platform-providers.js';

const VALID_VOICES = ORPHEUS_SA_VOICES.map((v) => v.id);
const VALID_DIALECTS = ['saudi', 'saudi_formal', 'hijazi', 'najdi', 'msa'];
const VALID_PERSONALITIES = ['professional', 'friendly', 'concise', 'playful'];
const LIFECYCLE = ['draft', 'published', 'paused', 'configuration_required', 'error'];

/** خطأ ناتج عن migration 0015 غير المطبّقة (جدول/عمود workspace). */
function isWorkspaceSchemaMissing(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  return /PGRST205|42P01/i.test(text) || /workspace_id/i.test(text) || /workspaces/i.test(text) && /schema cache|could not find/i.test(text);
}

/** يتحقق أن مساحة العمل تخص الشركة نفسها. */
async function assertWorkspaceInOrg(workspaceId, organizationId) {
  if (!workspaceId) return null;
  const { data, error } = await supabase
    .from('workspaces')
    .select('id')
    .eq('id', workspaceId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error && isWorkspaceSchemaMissing(error)) {
    throw new ApiError(503, 'مساحات العمل تحتاج تطبيق migration 0015_workspaces.sql أولاً');
  }
  if (error) throw new ApiError(500, 'تعذر التحقق من مساحة العمل: ' + error.message);
  if (!data) throw new ApiError(404, 'مساحة العمل غير موجودة في هذه الشركة');
  return data.id;
}

function sanitizeAgentPayload(body = {}) {
  const out = {};
  if (body.name != null) out.name = String(body.name).trim();
  if (body.description != null) out.description = String(body.description).trim() || null;
  if (body.personality != null) out.personality = VALID_PERSONALITIES.includes(body.personality) ? body.personality : 'professional';
  if (body.system_prompt != null) out.system_prompt = String(body.system_prompt).trim() || null;
  if (body.dialect != null) out.dialect = VALID_DIALECTS.includes(body.dialect) ? body.dialect : 'saudi';
  if (body.language != null) out.language = normalizeLanguage(body.language, 'ar');
  if (body.voice_provider != null) out.voice_provider = String(body.voice_provider).trim() || 'groq';
  if (body.voice_id != null) out.voice_id = VALID_VOICES.includes(body.voice_id) ? body.voice_id : DEFAULT_VOICE;
  if (body.greeting != null) out.greeting = String(body.greeting).trim();
  if (body.business_type != null) out.business_type = body.business_type || null;
  // status و lifecycle_status مصدر واحد للحقيقة: نكتب القيمة نفسها في العمودين
  const statusInput = body.status ?? body.lifecycle_status;
  if (statusInput != null) {
    const status = LIFECYCLE.includes(statusInput) ? statusInput : 'draft';
    out.status = status;
    out.lifecycle_status = status;
  }
  if (body.workspace_id !== undefined) out.workspace_id = body.workspace_id || null;
  if (body.temperature != null) out.temperature = Math.min(1, Math.max(0, Number(body.temperature) || 0.4));
  if (body.max_tokens != null) out.max_tokens = Math.min(1000, Math.max(60, Number(body.max_tokens) || 220));
  // دورة حياة الوكيل: ساعات العمل، السلوك خارجها، وقواعد التصعيد
  Object.assign(out, sanitizeLifecyclePayload(body));
  return out;
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);

  if (req.method === 'GET') {
    await requireMembership(authUser, organizationId);
    let agentsQuery = supabase
      .from('agents')
      .select('*')
      .eq('organization_id', organizationId);
    if (req.query.workspace_id) agentsQuery = agentsQuery.eq('workspace_id', req.query.workspace_id);
    const { data: agents, error } = await agentsQuery.order('created_at', { ascending: false });
    if (error) {
      if (req.query.workspace_id && isWorkspaceSchemaMissing(error)) {
        throw new ApiError(503, 'مساحات العمل تحتاج تطبيق migration 0015_workspaces.sql أولاً');
      }
      throw new ApiError(500, 'تعذر تحميل الوكلاء: ' + error.message);
    }

    const { data: callRows } = await supabase
      .from('calls')
      .select('agent_id, status, outcome, duration_seconds')
      .eq('organization_id', organizationId)
      .limit(2000);
    const stats = {};
    for (const row of callRows || []) {
      const key = row.agent_id || 'none';
      if (!stats[key]) stats[key] = { total_calls: 0, active_calls: 0, transferred: 0, completed: 0, total_duration: 0 };
      stats[key].total_calls += 1;
      if (row.status === 'active') stats[key].active_calls += 1;
      if (row.outcome === 'transferred') stats[key].transferred += 1;
      if (row.status === 'completed') stats[key].completed += 1;
      stats[key].total_duration += row.duration_seconds || 0;
    }
    const { data: voices } = await supabase.from('agent_voices').select('*').in('agent_id', (agents || []).map((a) => a.id).concat(['00000000-0000-0000-0000-000000000000']));
    const [ttsProvider, sttProvider] = await Promise.all([getPlatformProvider('tts'), getPlatformProvider('stt')]);
    return res.status(200).json({
      agents: (agents || []).map((a) => ({
        ...a,
        stats: stats[a.id] || { total_calls: 0, active_calls: 0, transferred: 0, completed: 0, total_duration: 0 },
        voices: (voices || []).filter((v) => v.agent_id === a.id),
      })),
      available_voices: ORPHEUS_SA_VOICES,
      voice_provider: {
        tts: {
          configured: Boolean(ttsProvider.isActive && ttsProvider.hasKey),
          status: ttsProvider.status,
          name: ttsProvider.name,
          model: ttsProvider.model,
          key_masked: ttsProvider.keyMasked,
          note: ttsProvider.isActive && ttsProvider.hasKey ? 'مهيّأ — اختيار الأصوات ومعاينتها يعمل عبره' : 'غير مهيّأ بمفتاح TTS',
        },
        stt: {
          configured: Boolean(sttProvider.isActive && sttProvider.hasKey),
          status: sttProvider.status,
          name: sttProvider.name,
          model: sttProvider.model,
          key_masked: sttProvider.keyMasked,
          note: 'مفتاح التعرف على الكلام (STT) مستقل عن مفتاح التوليد (TTS)',
        },
      },
    });
  }

  if (req.method === 'POST') {
    const membership = await requireMembership(authUser, organizationId);
    if (membership.role === 'member') {
      throw new ApiError(403, 'إنشاء الوكلاء يتطلب صلاحية مالك أو مسؤول');
    }
    const payload = sanitizeAgentPayload(req.body || {});
    if (!payload.name || payload.name.length < 2) throw new ApiError(400, 'اسم الوكيل مطلوب (حرفان على الأقل)');
    if (!payload.greeting || payload.greeting.length < 4) throw new ApiError(400, 'رسالة الترحيب مطلوبة');
    if (payload.status === 'published' && !payload.system_prompt) throw new ApiError(400, 'الشخصية مطلوبة قبل تفعيل الوكيل');
    if (payload.workspace_id) await assertWorkspaceInOrg(payload.workspace_id, organizationId);

    const { data: agent, error } = await supabase
      .from('agents')
      .insert({ ...payload, organization_id: organizationId })
      .select()
      .single();
    if (error) {
      if (payload.workspace_id && isWorkspaceSchemaMissing(error)) {
        throw new ApiError(503, 'ربط الوكيل بمساحة عمل يحتاج تطبيق migration 0015_workspaces.sql أولاً');
      }
      throw new ApiError(500, 'تعذر إنشاء الوكيل: ' + error.message);
    }

    const voice = ORPHEUS_SA_VOICES.find((v) => v.id === (agent.voice_id || DEFAULT_VOICE));
    await supabase.from('agent_voices').insert({ agent_id: agent.id, voice_id: voice.id, voice_name: voice.label, provider: agent.voice_provider, is_primary: true });

    if (req.body && req.body.knowledge) {
      await saveKnowledge({ organizationId, agentId: agent.id, profile: req.body.knowledge.profile || {}, faqs: req.body.knowledge.faqs || [] });
    }
    await audit(organizationId, authUser, 'agent.created', 'agent', agent.id, { name: agent.name, voice: agent.voice_id });
    return res.status(201).json(agent);
  }

  const membership = await requireMembership(authUser, organizationId);
  if (membership.role !== 'owner' && membership.role !== 'admin') {
    throw new ApiError(403, 'تعديل الوكلاء يتطلب صلاحية مالك أو مسؤول');
  }

  const id = req.query.id || (req.body && req.body.id);
  if (!id) throw new ApiError(400, 'معرّف الوكيل (id) مطلوب');

  if (req.method === 'PUT') {
    const { data: existing } = await supabase.from('agents').select('id').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (!existing) throw new ApiError(404, 'الوكيل غير موجود في هذه الشركة');
    const payload = sanitizeAgentPayload(req.body || {});
    if (Object.keys(payload).length === 0) throw new ApiError(400, 'لا توجد حقول للتحديث');
    if (payload.workspace_id) await assertWorkspaceInOrg(payload.workspace_id, organizationId);
    const { data: agent, error } = await supabase
      .from('agents')
      .update({ ...payload, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('organization_id', organizationId)
      .select()
      .single();
    if (error) {
      if (payload.workspace_id && isWorkspaceSchemaMissing(error)) {
        throw new ApiError(503, 'ربط الوكيل بمساحة عمل يحتاج تطبيق migration 0015_workspaces.sql أولاً');
      }
      throw new ApiError(500, 'تعذر تحديث الوكيل: ' + error.message);
    }

    if (payload.voice_id) {
      const voice = ORPHEUS_SA_VOICES.find((v) => v.id === payload.voice_id);
      await supabase.from('agent_voices').insert({ agent_id: id, voice_id: voice.id, voice_name: voice.label, provider: agent.voice_provider, is_primary: true });
    }
    if (req.body && req.body.knowledge) {
      await saveKnowledge({ organizationId, agentId: id, profile: req.body.knowledge.profile || {}, faqs: req.body.knowledge.faqs || [] });
    }
    await audit(organizationId, authUser, 'agent.updated', 'agent', id, payload);
    return res.status(200).json(agent);
  }

  if (req.method === 'DELETE') {
    const { error } = await supabase.from('agents').delete().eq('id', id).eq('organization_id', organizationId);
    if (error) throw new ApiError(500, 'تعذر حذف الوكيل: ' + error.message);
    await audit(organizationId, authUser, 'agent.deleted', 'agent', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
