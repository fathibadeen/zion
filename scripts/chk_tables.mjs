import { readFileSync } from 'fs';
const env = {}; for (const l of readFileSync('.env','utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g,''); }
const sb = (await import('@supabase/supabase-js')).createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY);
for (const t of ['integration_connections','integration_mappings','logistics_records','logistics_settings','integration_sync_jobs','webhook_events','extension_logs','operation_executions']) {
  const { error } = await sb.from(t).select('id').limit(1);
  console.log(t.padEnd(22), error ? '✗' : '✓');
}
