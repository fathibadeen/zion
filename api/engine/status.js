/**
 * حالة المحرك والمزودين — يظهر وضع التشغيل (إنتاج مع مفتاح Groq / محاكاة).
 */
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import supabase from '../db-client.js';
import { describeEngine, resolveEngineStatus } from '../../engine/index.js';

export default withApi(async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'استخدم GET' });
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  const { data: settings, error } = await supabase
    .from('provider_settings')
    .select('*')
    .eq('organization_id', organizationId);
  if (error) throw new ApiError(500, error.message);

  const engineStatus = await resolveEngineStatus();
  const health = Object.fromEntries(
    (['stt', 'llm', 'tts', 'vad', 'telephony']).map((key) => [
      key,
      engineStatus.providers[key]
        ? { provider: engineStatus.providers[key].provider, model: engineStatus.providers[key].model, status: engineStatus.providers[key].configured ? 'ready' : engineStatus.providers[key].status }
        : { provider: (settings || []).find((s) => s.category === key)?.provider || null, status: 'not_configured' },
    ])
  );
  return res.status(200).json({
    engine: { ...describeEngine(engineStatus.mode), mode: engineStatus.mode, providers: engineStatus.providers, summary: engineStatus.summary, missing: engineStatus.missing },
    health,
    settings: settings || [],
    groq_key_configured: engineStatus.groq_configured,
    env_key: engineStatus.env_key,
  });
});
