/** تسجيل الاستهلاك من جدول الأسعار المُدار (لا أسعار ثابتة في الشيفرة). */
import supabase from '../../api/db-client.js';

export async function getRates() {
  const { data } = await supabase.from('provider_prices').select('*').eq('is_active', true);
  const map = {};
  for (const row of data || []) {
    map[row.usage_type] = { price_per_unit: Number(row.price_per_unit), customer_fee_per_unit: Number(row.customer_fee_per_unit) };
  }
  return map;
}

export async function recordUsage({ organization_id, conversation_id, call_id, agent_id, usage_type, quantity, provider = 'whatsapp' }) {
  const rates = await getRates();
  const rate = rates[usage_type] || { price_per_unit: 0, customer_fee_per_unit: 0 };
  await supabase.from('usage_records').insert({
    organization_id,
    call_id: call_id || null,
    agent_id: agent_id || null,
    provider,
    usage_type,
    quantity: Number(Number(quantity).toFixed(4)),
    unit: usage_type === 'llm_tokens' ? 'token' : usage_type === 'whatsapp_messages' ? 'message' : usage_type === 'tts_characters' ? 'character' : 'minute',
    estimated_cost: Number((Number(quantity) * rate.price_per_unit).toFixed(6)),
  });
}

export default { getRates, recordUsage };
