import { readFileSync } from 'fs';
const env = {}; for (const l of readFileSync('.env','utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g,''); }
const sb = (await import('@supabase/supabase-js')).createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY);
const { data, error } = await sb.from('appointment_events').select('id, clinic_id, event_type, result, created_at').order('created_at', { ascending: false }).limit(5);
console.log('أحداث:', JSON.stringify(data), error ? 'ERR: ' + error.message : '');
// نجرب إدراجاً يدوياً لنرى الخطأ الفعلي
const { data: ins, error: e2 } = await sb.from('appointment_events').insert({ id: crypto.randomUUID(), organization_id: 'c25dedb7-7db8-460a-9a96-bc77807b1f37', clinic_id: 'test', event_type: 'diag', result: 'ok', detail: {}, created_at: new Date().toISOString() }).select().single();
console.log('إدراج يدوي:', ins ? 'نجح' : 'فشل → ' + e2?.message);
if (ins) await sb.from('appointment_events').delete().eq('id', ins.id);
