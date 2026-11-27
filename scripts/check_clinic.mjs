import { readFileSync } from 'fs';
const env = {}; for (const l of readFileSync('.env','utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g,''); }
const sb = (await import('@supabase/supabase-js')).createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY);
const C = readFileSync('/tmp/cid.txt','utf8').trim();
const { data } = await sb.from('clinic_appointments').select('branch_id, doctor_id, status').eq('clinic_id', C);
console.log('المواعيد:', JSON.stringify(data));
const { data: brs } = await sb.from('clinic_branches').select('id, name').eq('clinic_id', C);
console.log('الفروع:', JSON.stringify(brs?.map(b => b.name)));
const { data: docs } = await sb.from('clinic_doctors').select('name').eq('clinic_id', C);
console.log('الأطباء:', JSON.stringify(docs?.map(d => d.name)));
