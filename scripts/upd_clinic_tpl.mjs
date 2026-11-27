import { readFileSync } from 'fs';
const env = {}; for (const l of readFileSync('.env','utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g,''); }
const sb = (await import('@supabase/supabase-js')).createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY);
const { error } = await sb.from('sector_templates').update({ extensions: ['clinic', 'complaints', 'human_handover', 'feedback'] }).eq('code', 'healthcare-clinic');
console.log(error ? '✗ ' + error.message : '✓ قالب العيادة يفعّل: clinic + complaints + human_handover + feedback (سجل مواعيد موحد واحد)');
