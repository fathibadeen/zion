import { readFileSync } from 'fs';
const env = {}; for (const l of readFileSync('.env','utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g,''); }
const sb = (await import('@supabase/supabase-js')).createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY);
const ORG = 'c25dedb7-7db8-460a-9a96-bc77807b1f37';
const { data: members } = await sb.from('organization_members').select('user_id, role').eq('organization_id', ORG);
console.log('أعضاء:', JSON.stringify((members||[]).map(m => ({ uid: String(m.user_id).slice(0, 8), role: m.role }))));
