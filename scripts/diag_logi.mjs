import { readFileSync } from 'fs';
const env = {}; for (const l of readFileSync('.env','utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g,''); }
const sb = (await import('@supabase/supabase-js')).createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY);
const ORG = 'c25dedb7-7db8-460a-9a96-bc77807b1f37';
const CID = readFileSync('/tmp/lcid.txt','utf8').trim();
const { data: conn } = await sb.from('integration_connections').select('id, provider, status').eq('id', CID).eq('organization_id', ORG).maybeSingle();
console.log('1) الاتصال:', conn ? conn.status + ' (' + conn.provider + ')' : '✗ غير موجود');
const { data: LS } = await sb.from('logistics_settings').select('*').eq('organization_id', ORG).maybeSingle();
console.log('2) الإعدادات: connection_id =', LS?.connection_id?.slice(0,8), '| الحالة:', LS?.status);
const { data: recs, error: recErr } = await sb.from('logistics_records').select('id, external_id').eq('organization_id', ORG).eq('entity_type', 'shipment');
console.log('3) سجلات الشحنات:', (recs||[]).length, recErr ? 'خطأ: ' + recErr.message : '');
// أعمدة operation_executions الفعلية
const { data: oe } = await sb.from('operation_executions').select('*').limit(1);
console.log('4) أعمدة operation_executions:', oe?.[0] ? Object.keys(oe[0]).join('، ') : 'فارغة — نتحقق من المخطط');
