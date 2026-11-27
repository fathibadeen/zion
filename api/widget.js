/**
 * Website Call Widget — قناة مكالمة من المتصفح عبر نفس محرك Sawti ووكلائه.
 * المصدر الحقيقي: POST /api/engine/session (بدء) + /api/engine/turn (أدوار) + /api/engine/end (إنهاء)
 * + POST /api/voices (توليد صوت الوكيل من المزود المُعدّ).
 * المسار العام GET /api/widget/:agentId يستخدم مفتاح قناة عام (public token) لتحديد الوكيل
 * دون كشف أي أسرار — والتحقق من نطاق الموقع إن ضُبط.
 */
import supabase from './db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError, audit } from '../engine/api-helpers.js';

const WIDGET_CHANNEL_KEY = 'website_widget';

async function findWidgetChannel(organizationId) {
  const { data } = await supabase
    .from('whatsapp_channels')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('provider', 'website')
    .maybeSingle();
  return data || null;
}

export default withApi(async (req, res) => {
  const q = req.query || {};
  const body = req.body || {};

  /* ---------------- GET: إعدادات الويدجت للعميل (بلا أسرار) ---------------- */
  if (req.method === 'GET') {
    const organizationId = getOrgId(req);
    await requireUser(req);
    await requireMembership((await supabase.auth.getUser((req.headers.authorization || '').replace('Bearer ', '')).catch(() => ({ data: { user: null } }))).data?.user, organizationId);

    const { data: agents } = await supabase
      .from('agents')
      .select('id, name, greeting, voice_id, dialect, status')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true });

    const channel = await findWidgetChannel(organizationId);
    // إن لم تُربط القناة بوكيل: اعرض أول وكيل منشور ليربطه العميل من الواجهة
    let suggestedAgentId = channel && channel.assigned_agent_id ? channel.assigned_agent_id : null;
    if (!suggestedAgentId) {
      const { data: firstPublished } = await supabase
        .from('agents')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('status', 'published')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (firstPublished) suggestedAgentId = firstPublished.id;
    }
    return res.status(200).json({
      widget: channel
        ? {
            enabled: channel.ai_enabled !== false,
            public_token: channel.verify_token,
            allowed_origins: (channel.settings && channel.settings.allowed_origins) || ['*'],
            assigned_agent_id: channel.assigned_agent_id || suggestedAgentId,
            theme: (channel.settings && channel.settings.theme) || { primary: '#10B981', dark: true },
            embed_snippet: `<script src="${req.headers.host || 'sawti.app'}/widget.js" data-token="${channel.verify_token}" defer></script>`,
          }
        : null,
      published_agents: (agents || []).filter((a) => a.status === 'published'),
      note: channel
        ? (channel.assigned_agent_id ? 'الويدجت مُعد ومرتبط بوكيل — انسخ سطر التضمين في موقعك' : 'حدد وكيلاً منشوراً لربط الويدجت — أو انشر وكيلاً من صفحة الوكلاء')
        : 'أنشئ قناة website لتشغيل الويدجت',
    });
  }

  const organizationId = getOrgId(req);

  /* ---------------- POST: إنشاء/تحديث قناة الويدجت ---------------- */
  if (req.method === 'POST' && body.action === 'setup') {
    await requireUser(req);
    const authUser = (await supabase.auth.getUser((req.headers.authorization || '').replace('Bearer ', ''))).data.user;
    await requireMembership(authUser, organizationId);

    const { enabled, assigned_agent_id, allowed_origins, welcome_message, theme } = body;
    // ربط تلقائي بأول وكيل منشور إذا لم يحدد العميل وكيلاً — يمنع «لا يوجد وكيل منشور»
    let effectiveAgentId = assigned_agent_id || null;
    if (!effectiveAgentId) {
      const { data: firstPublished } = await supabase
        .from('agents')
        .select('id, status')
        .eq('organization_id', organizationId)
        .eq('status', 'published')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (firstPublished) effectiveAgentId = firstPublished.id;
    } else {
      const { data: agent } = await supabase.from('agents').select('id, status').eq('id', effectiveAgentId).eq('organization_id', organizationId).maybeSingle();
      if (!agent) throw new ApiError(400, 'الوكيل غير موجود');
      if (agent.status !== 'published') throw new ApiError(400, 'اربط الويدجت بوكيل منشور (Published) فقط');
    }

    let channel = await findWidgetChannel(organizationId);
    const settings = {
      allowed_origins: Array.isArray(allowed_origins) && allowed_origins.length ? allowed_origins : ['*'],
      welcome_message: welcome_message || 'مرحباً! اضغط للاتصال بوكيلنا الصوتي.',
      theme: theme || { primary: '#10B981', dark: true },
    };

    if (!channel) {
      const { data, error } = await supabase
        .from('whatsapp_channels')
        .insert({
          organization_id: organizationId,
          name: 'Website Call Widget',
          whatsapp_number: 'website',
          provider: 'website',
          connection_status: 'connected',
          webhook_status: 'not_applicable',
          verify_token: `sawti_widget_${Math.random().toString(36).slice(2, 14)}`,
          assigned_agent_id: effectiveAgentId,
          ai_enabled: enabled !== false,
          settings,
        })
        .select()
        .single();
      if (error) throw new ApiError(500, 'تعذر إنشاء قناة الويدجت: ' + error.message);
      channel = data;
    } else {
      const patch = {
        ai_enabled: enabled !== false,
        settings: { ...(channel.settings || {}), ...settings },
        updated_at: new Date().toISOString(),
      };
      patch.assigned_agent_id = effectiveAgentId;
      await supabase.from('whatsapp_channels').update(patch).eq('id', channel.id);
      channel = { ...channel, ...patch };
    }

    await audit(organizationId, authUser, 'widget.channel_configured', 'whatsapp_channel', channel.id, { enabled: channel.ai_enabled !== false, agent: channel.assigned_agent_id });
    return res.status(200).json({
      ok: true,
      public_token: channel.verify_token,
      allowed_origins: settings.allowed_origins,
      assigned_agent_id: channel.assigned_agent_id,
      embed_snippet: `<script src="/widget.js" data-token="${channel.verify_token}" defer></script>`,
      api_base: '/api/widget',
    });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
