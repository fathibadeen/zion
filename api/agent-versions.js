/**
 * دورة حياة الوكيل: Draft / Published / Paused / Configuration Required / Error
 * + إصدارات (Version History) + Publish + Rollback + آخر إصدار منشور.
 * المسودة = صف agents نفسه؛ المنشور = أحدث سجل agent_versions (is_current).
 * النشر لا يمس الجلسات الجارية (كل جلسة تحمل نسختها وقت البدء).
 */
import supabase from './db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError, audit } from '../engine/api-helpers.js';
import { ORPHEUS_SA_VOICES, DEFAULT_VOICE } from '../engine/providers/tts.js';

const VALID_VOICES = ORPHEUS_SA_VOICES.map((v) => v.id);
const LIFECYCLE = ['draft', 'published', 'paused', 'configuration_required', 'error'];

/** status و lifecycle_status مصدر واحد: يُكتبان معاً دائماً. */
async function writeLifecycleStatus(agentId, organizationId, status) {
  await supabase
    .from('agents')
    .update({ status, lifecycle_status: status, updated_at: new Date().toISOString() })
    .eq('id', agentId)
    .eq('organization_id', organizationId);
}

function snapshotOf(agent) {
  return {
    name: agent.name, description: agent.description, system_prompt: agent.system_prompt,
    personality: agent.personality, dialect: agent.dialect, language: agent.language,
    voice_provider: agent.voice_provider, voice_id: agent.voice_id, greeting: agent.greeting,
    business_type: agent.business_type, transfer_strategy: agent.transfer_strategy,
    temperature: agent.temperature, max_tokens: agent.max_tokens,
  };
}

/** فحص جاهزية النشر — يحدد حالة configuration_required بمعايير صريحة */
function readiness(agent) {
  const missing = [];
  if (!agent.greeting || String(agent.greeting).trim().length < 4) missing.push('رسالة الترحيب');
  if (!agent.system_prompt || String(agent.system_prompt).trim().length < 10) missing.push('شخصية الوكيل (System Prompt)');
  if (!VALID_VOICES.includes(agent.voice_id)) missing.push('صوت غير صالح');
  return { ready: missing.length === 0, missing };
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  const membership = await requireMembership(authUser, organizationId);
  const canManage = membership.role === 'owner' || membership.role === 'admin';
  const q = req.query || {};
  const body = req.body || {};

  /* ------------------------- سجل إصدارات الوكيل ------------------------- */
  if (req.method === 'GET' && q.agent_id) {
    const { data: agent } = await supabase.from('agents').select('*').eq('id', q.agent_id).eq('organization_id', organizationId).maybeSingle();
    if (!agent) throw new ApiError(404, 'الوكيل غير موجود');
    const { data: versions, error } = await supabase
      .from('agent_versions')
      .select('*')
      .eq('agent_id', agent.id)
      .order('version_number', { ascending: false });
    if (error) throw new ApiError(500, error.message);
    const current = (versions || []).find((v) => v.is_current) || null;
    return res.status(200).json({
      agent: { ...agent, readiness: readiness(agent) },
      versions: (versions || []).map((v) => ({
        ...v,
        snapshot: v.snapshot,
        is_current: Boolean(v.is_current),
      })),
      current_version: current ? { version_number: current.version_number, published_at: current.published_at, published_by: current.published_by, snapshot: current.snapshot } : null,
      lifecycle_states: LIFECYCLE,
    });
  }

  const agentId = q.agent_id || body.agent_id || body.id;
  if (!agentId) throw new ApiError(400, 'معرّف الوكيل مطلوب');
  const { data: agent } = await supabase.from('agents').select('*').eq('id', agentId).eq('organization_id', organizationId).maybeSingle();
  if (!agent) throw new ApiError(404, 'الوكيل غير موجود في هذه الشركة');

  /* ------------------------------ النشر ------------------------------ */
  if (['publish', 'rollback', 'set_status'].includes(body.action) && !canManage) {
    throw new ApiError(403, 'إدارة دورة حياة الوكيل تتطلب صلاحية مالك أو مسؤول');
  }

  if (body.action === 'publish') {
    const check = readiness(agent);
    if (!check.ready) {
      await writeLifecycleStatus(agentId, organizationId, 'configuration_required');
      throw new ApiError(400, `لا يمكن النشر — عناصر ناقصة: ${check.missing.join('، ')}`);
    }
    const { data: last } = await supabase.from('agent_versions').select('version_number').eq('agent_id', agentId).order('version_number', { ascending: false }).limit(1).maybeSingle();
    const nextVersion = (last?.version_number || 0) + 1;
    await supabase.from('agent_versions').update({ is_current: false }).eq('agent_id', agentId);
    const { data: version, error } = await supabase
      .from('agent_versions')
      .insert({
        organization_id: organizationId,
        agent_id: agentId,
        version_number: nextVersion,
        snapshot: snapshotOf(agent),
        status: 'published',
        is_current: true,
        published_at: new Date().toISOString(),
        published_by: authUser.email || 'unknown',
        notes: body.notes ? String(body.notes).slice(0, 300) : null,
      })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر نشر الإصدار: ' + error.message);
    await writeLifecycleStatus(agentId, organizationId, 'published');
    await audit(organizationId, authUser, 'agent.version_published', 'agent', agentId, { version: nextVersion, by: authUser.email });
    return res.status(201).json({
      ok: true,
      version: { version_number: version.version_number, published_at: version.published_at, published_by: version.published_by },
      note: 'نُشر الإصدار — المكالمات الجارية تستمر على إعداداتها، والجديدة تستخدم هذا الإصدار',
    });
  }

  /* ------------------------------ التراجع ------------------------------ */
  if (body.action === 'rollback') {
    const target = Number(body.version_number);
    if (!target) throw new ApiError(400, 'رقم الإصدار مطلوب');
    const { data: version } = await supabase.from('agent_versions').select('*').eq('agent_id', agentId).eq('version_number', target).maybeSingle();
    if (!version) throw new ApiError(404, 'الإصدار غير موجود');
    // التراجع ينشئ إصداراً جديداً بنفس محتوى الإصدار المطلوب (سجل كامل بلا كتبة)
    await supabase.from('agent_versions').update({ is_current: false }).eq('agent_id', agentId);
    const { data: last } = await supabase.from('agent_versions').select('version_number').eq('agent_id', agentId).order('version_number', { ascending: false }).limit(1).maybeSingle();
    const snapshot = version.snapshot || snapshotOf(agent);
    const { data: rolled, error } = await supabase
      .from('agent_versions')
      .insert({
        organization_id: organizationId, agent_id: agentId,
        version_number: (last?.version_number || 0) + 1,
        snapshot, status: 'published', is_current: true,
        published_at: new Date().toISOString(), published_by: authUser.email || 'unknown',
        notes: `تراجع إلى الإصدار ${target}`,
      })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر التراجع: ' + error.message);
    // تحديث المسودة (صف الوكيل) بمحتوى الإصدار المُستعاد
    await supabase.from('agents').update({ ...snapshot, status: 'published', lifecycle_status: 'published', updated_at: new Date().toISOString() }).eq('id', agentId).eq('organization_id', organizationId);
    await audit(organizationId, authUser, 'agent.version_rolled_back', 'agent', agentId, { from: body.from_version, to: target, new_version: rolled.version_number });
    return res.status(200).json({ ok: true, version_number: rolled.version_number, restored_from: target, snapshot });
  }

  if (body.action === 'set_status') {
    const status = LIFECYCLE.includes(body.status) ? body.status : null;
    if (!status) throw new ApiError(400, `حالة غير صحيحة — المتاح: ${LIFECYCLE.join('، ')}`);
    if (status === 'published') throw new ApiError(400, 'النشر يتم عبر إجراء publish وليس تغيير الحالة مباشرة');
    await writeLifecycleStatus(agentId, organizationId, status);
    await audit(organizationId, authUser, 'agent.lifecycle_status', 'agent', agentId, { to: status });
    return res.status(200).json({ ok: true, status });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
