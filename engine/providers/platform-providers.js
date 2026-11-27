/**
 * ربط المحرك بالمزودين المهيّئين فعلياً من جدول ai_providers
 * (يُستخدم من مسارات الواجهة والمحرك) — لا يُرجع المفاتيح أبداً، فقط حالتها المقنّنة.
 */
import supabase from '../../api/db-client.js';
import { decryptSecret, maskSecret } from '../admin-auth.js';

/**
 * @param {'stt'|'tts'|'llm'|'telephony'|'storage'} category
 * @returns {Promise<{category:string, id:string|null, provider:string|null, name:string|null, model:string|null,
 *   apiKey:string|null, hasKey:boolean, keyMasked:string|null, status:string, isDefault:boolean, isActive:boolean, error:string|null}>}
 */
export async function getPlatformProvider(category) {
  const { data: rows, error } = await supabase
    .from('ai_providers')
    .select('*')
    .eq('category', category)
    .order('is_default', { ascending: false })
    .order('created_at', { ascending: true });
  if (error) {
    return { category, id: null, provider: null, name: null, model: null, apiKey: null, hasKey: false, keyMasked: null, status: 'error', isDefault: false, isActive: false, error: 'تعذر قراءة إعدادات المزود: ' + error.message };
  }
  const list = rows || [];
  const chosen = list.find((p) => p.is_default && p.is_active) || list.find((p) => p.is_active && p.api_key_encrypted) || list.find((p) => p.is_default) || list[0] || null;
  if (!chosen) {
    return { category, id: null, provider: null, name: null, model: null, apiKey: null, hasKey: false, keyMasked: null, status: 'not_configured', isDefault: false, isActive: false, error: null };
  }
  const apiKey = decryptSecret(chosen.api_key_encrypted) || null;
  const model = chosen.model || (list.find((p) => p.model && p.model !== p.provider) || {}).model || null;
  return {
    category,
    id: chosen.id,
    provider: chosen.provider,
    name: chosen.name,
    model,
    apiKey,
    hasKey: Boolean(apiKey),
    keyMasked: maskSecret(chosen.api_key_encrypted),
    status: apiKey ? chosen.status || 'not_checked' : 'missing_key',
    isDefault: Boolean(chosen.is_default),
    isActive: Boolean(chosen.is_active),
    error: null,
  };
}

/** إعدادات جاهزة للتمرير إلى getTTSProvider/getSTTProvider/getLLMProvider (مفتاح + نموذج). */
export async function getEngineProviderSettings(category) {
  const conf = await getPlatformProvider(category);
  return { model: conf.model || undefined, api_key: conf.apiKey || undefined, config: {} };
}
