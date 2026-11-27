import { readFileSync } from 'fs';
const env = {}; for (const l of readFileSync('.env','utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g,''); }
const sb = (await import('@supabase/supabase-js')).createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY);
const { error } = await sb.from('sector_templates').update({ extensions: ['logistics', 'tickets', 'human_handover'] }).eq('code', 'logistics-tracking');
console.log(error ? '✗ ' + error.message : '✓ قالب اللوجستيات يفعّل: logistics + tickets + human_handover');
