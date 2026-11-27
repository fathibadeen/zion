import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';
import { describeEngine, groqConfigured, resolveEngineStatus } from '../engine/index.js';

const ALLOWED = {
  stt: ['groq'],
  llm: ['groq'],
  tts: ['groq'],
  vad: ['silero', 'energy', 'webrtc'],
  telephony: ['asterisk'],
};

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);

  if (req.method === 'GET') {
    await requireMembership(authUser, organizationId);
    const { data, error } = await supabase
      .from('provider_settings')
      .select('*')
      .eq('organization_id', organizationId)
      .order('category', { ascending: true });
    if (error) throw new ApiError(500, error.message);
    // حالة حقيقية من المزودين المهيّئين فعلياً (ai_providers) — لا استدعاء health غير موجود (سبب خطأ providers[key].health)
    const engineStatus = await resolveEngineStatus();
    const health = engineStatus.providers;
    return res.status(200).json({
      settings: data || [],
      health,
      engine: { ...describeEngine(engineStatus.mode), mode: engineStatus.mode, summary: engineStatus.summary, missing: engineStatus.missing },
      groq_key_configured: engineStatus.groq_configured,
    });
  }

  const membership = await requireMembership(authUser, organizationId);
  if (membership.role === 'member') throw new ApiError(403, 'تعديل المزودين يتطلب صلاحية أعلى');

  if (req.method === 'PUT') {
    const body = req.body || {};
    const { category, provider, model, config, is_active } = body;
    if (!category || !ALLOWED[category]) throw new ApiError(400, 'فئة مزود غير صحيحة');
    const { data: existing } = await supabase
      .from('provider_settings')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('category', category)
      .maybeSingle();
    if (!existing) throw new ApiError(404, 'لا يوجد إعداد لهذه الفئة');

    const patch = {
      provider: ALLOWED[category].includes(provider) ? provider : existing.provider,
      model: model ? String(model).trim() : existing.model,
      config: config ? { ...(existing.config || {}), ...config } : existing.config,
      is_active: typeof is_active === 'boolean' ? is_active : existing.is_active,
      status: groqConfigured() && category !== 'vad' && category !== 'telephony' ? 'ready' : existing.status,
      last_checked_at: new Date().toISOString(),
    };
    const { data, error } = await supabase
      .from('provider_settings')
      .update(patch)
      .eq('id', existing.id)
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر تحديث الإعداد: ' + error.message);
    await audit(organizationId, authUser, 'provider_settings.updated', 'provider_settings', existing.id, { category, provider: patch.provider, model: patch.model });
    return res.status(200).json(data);
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
