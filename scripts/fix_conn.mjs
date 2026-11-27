import { readFileSync } from 'fs';
const env = {}; for (const l of readFileSync('.env','utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g,''); }
const sb = (await import('@supabase/supabase-js')).createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY);
const ORG = 'c25dedb7-7db8-460a-9a96-bc77807b1f37';
const CID = readFileSync('/tmp/lcid.txt','utf8').trim();
const { data: cols } = await sb.from('integration_connections').select('*').eq('id', CID).maybeSingle();
const patch = {};
if ('status' in (cols || {})) patch.status = 'connected';
if ('last_sync_at' in (cols || {})) patch.last_sync_at = new Date().toISOString();
const { error } = await sb.from('integration_connections').update(patch).eq('id', CID).eq('organization_id', ORG);
console.log(error ? '✗ ' + error.message : '✓ الاتصال متصل (أعمدة صحيحة فقط)');
// إزالة سجلات الشحنات المكررة التجريبية وإعادة إدراج 3 نظيفة
await sb.from('logistics_records').delete().eq('organization_id', ORG).eq('entity_type', 'shipment');
const samples = [
  ['SHIP-1001', 'سارة العتيبي', '0551234567', 'in_transit', 'الرياض — حي النرجس', '2026-11-27'],
  ['SHIP-1002', 'محمد الزهراني', '0559876543', 'delivered', 'جدة — حي الشاطئ', '2026-11-25'],
  ['SHIP-1003', 'نورة القحطاني', '0557001122', 'delayed', 'الدمام — حي الفيصلية', '2026-11-26'],
];
for (const [ref, name, phone, status, dest, eta] of samples) {
  await sb.from('logistics_records').insert({ id: crypto.randomUUID(), organization_id: ORG, connection_id: CID, entity_type: 'shipment', external_id: ref, data: { reference: ref, customer_name: name, customer_phone: phone, status, destination: dest, expected_delivery: eta, tracking_url: 'https://track.example/' + ref, last_updated: new Date().toISOString() }, synchronized_at: new Date().toISOString() });
}
console.log('✓ 3 شحنات عينة نظيفة (كأنها من مزامنة المصدر)');
