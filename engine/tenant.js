/**
 * Multi-tenant — إنشاء الشركة ومساحة عملها المستقلة مع الإعدادات الافتراضية.
 */
import supabase from '../api/db-client.js';
import { groqConfigured } from './index.js';
import { ORPHEUS_SA_MODEL, DEFAULT_VOICE } from './providers/tts.js';
import { GROQ_STT_MODEL } from './providers/stt.js';
import { GROQ_LLM_MODEL } from './providers/llm.js';

export const DEFAULT_PROVIDER_SETTINGS = [
  { category: 'stt', provider: 'groq', model: GROQ_STT_MODEL, config: { language: 'ar', format: 'wav-16k-mono' } },
  { category: 'llm', provider: 'groq', model: GROQ_LLM_MODEL, config: { temperature: 0.4, max_tokens: 220 } },
  { category: 'tts', provider: 'groq', model: ORPHEUS_SA_MODEL, config: { voice: DEFAULT_VOICE, sentence_max_chars: 200 } },
  { category: 'vad', provider: 'silero', model: 'silero-vad-v5', config: { silence_timeout_ms: 700, min_speech_ms: 180 } },
  { category: 'telephony', provider: 'asterisk', model: 'ari-external-media', config: { app: 'sawti-engine', format: 'slin16', sample_rate: 16000 } },
];

export function slugify(input) {
  const base = String(input || 'workspace')
    .trim()
    .toLowerCase()
    .replace(/[^\u0600-\u06FFa-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || `ws-${Date.now().toString(36)}`;
}

export async function createOrganizationForUser({ authUser, userRowId, name, businessType }) {
  let slug = slugify(name);
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data: existing } = await supabase.from('organizations').select('id').eq('slug', slug).maybeSingle();
    if (!existing) break;
    slug = `${slugify(name)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  const { data: org, error: orgError } = await supabase
    .from('organizations')
    .insert({ name: String(name).trim(), slug, business_type: businessType || null, status: 'active', plan: 'trial' })
    .select()
    .single();
  if (orgError) throw new Error('تعذر إنشاء الشركة: ' + orgError.message);

  const { error: memberError } = await supabase.from('organization_members').insert({
    organization_id: org.id,
    user_id: userRowId,
    auth_user_id: authUser.id,
    invited_email: authUser.email || null,
    role: 'owner',
    status: 'active',
  });
  if (memberError) throw new Error('تعذر إنشاء عضوية المالك: ' + memberError.message);

  await supabase.from('provider_settings').insert(
    DEFAULT_PROVIDER_SETTINGS.map((p) => ({
      organization_id: org.id,
      category: p.category,
      provider: p.provider,
      model: p.model,
      config: p.config,
      is_active: true,
      status: groqConfigured() ? 'ready' : 'simulated',
    }))
  );

  // وكيل مبدئي (مسودة) حتى لا تكون مساحة العمل فارغة
  const { data: agent } = await supabase
    .from('agents')
    .insert({
      organization_id: org.id,
      name: 'موظف الاستقبال',
      description: 'وكيل مبدئي للرد على المكالمات العامة — عدّله من منشئ الوكلاء.',
      personality: 'professional',
      system_prompt: 'مهني، واثق، مختصر، يستخدم عبارات تعاطف قصيرة عند الحاجة.',
      dialect: 'saudi',
      language: 'ar',
      voice_provider: 'groq',
      voice_id: DEFAULT_VOICE,
      greeting: 'هلا وغلا فيك، أنا موظف الاستقبال. كيف أقدر خدمك اليوم؟',
      business_type: businessType || null,
      status: 'draft',
    })
    .select()
    .single();
  if (agent) {
    await supabase.from('agent_voices').insert({ agent_id: agent.id, voice_id: DEFAULT_VOICE, voice_name: 'عبدالله', provider: 'groq', is_primary: true });
  }

  await supabase.from('audit_logs').insert({
    organization_id: org.id,
    user_id: userRowId,
    user_email: authUser.email || null,
    action: 'organization.created',
    entity_type: 'organization',
    entity_id: org.id,
    details: { name: org.name, slug: org.slug },
  });

  return org;
}

export default { createOrganizationForUser, DEFAULT_PROVIDER_SETTINGS };
