#!/usr/bin/env node
/**
 * تدوير مفتاح تشفير الأسرار.
 *
 * الخطوات:
 *   1) ولّد مفتاحاً جديداً قوياً (32 بايت hex) وضعه في SAWTI_ENCRYPTION_KEY.
 *   2) انسخ المفتاح القديم إلى SAWTI_ENCRYPTION_KEYS_OLD (مفصولة بفواصل إن تعدد).
 *   3) شغّل: node scripts/rotate-encryption-key.mjs
 *      (أضف --dry-run للمعاينة بلا كتابة).
 *   4) بعد نجاح التدوير أزل المفتاح القديم من SAWTI_ENCRYPTION_KEYS_OLD.
 *
 * يغطي الأعمدة المشفّرة المعروفة: تكاملات، مزودو AI، قنوات واتساب،
 * ويبهوكس المطوّرين، وأسرار الإضافات داخل extension_settings.config.__secrets.
 * لا يطبع أي قيمة سرية.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
for (const file of ['.env.local', '.env']) {
  try {
    process.loadEnvFile(path.join(root, file));
  } catch {
    /* الملف غير موجود */
  }
}

// الاستيراد الديناميكي بعد تحميل .env — db-client ينشئ العميل عند الاستيراد.
const { encryptSecret, decryptSecret, secretNeedsRotation } = await import('../engine/admin-auth.js');

const DRY_RUN = process.argv.includes('--dry-run');
const BASE = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

if (!BASE || !KEY) {
  console.error('SUPABASE_URL أو SUPABASE_SERVICE_ROLE_KEY غير موجود');
  process.exit(1);
}
if (!process.env.SAWTI_ENCRYPTION_KEY && !process.env.ENCRYPTION_KEY) {
  console.error('اضبط SAWTI_ENCRYPTION_KEY أولاً (المفتاح الجديد)');
  process.exit(1);
}

const headers = { apikey: KEY, authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };

async function api(pathname, options = {}) {
  const res = await fetch(`${BASE}/rest/v1/${pathname}`, { ...options, headers: { ...headers, ...(options.headers || {}) } });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { ok: res.ok, status: res.status, body };
}

const COLUMNS = [
  { table: 'integration_connections', column: 'credentials_encrypted' },
  { table: 'ai_providers', column: 'api_key_encrypted' },
  { table: 'whatsapp_channels', column: 'access_token_encrypted' },
  { table: 'whatsapp_channels', column: 'app_secret_encrypted' },
  { table: 'developer_webhooks', column: 'secret_encrypted' },
];

let rotated = 0;
let skipped = 0;
let failed = 0;

for (const { table, column } of COLUMNS) {
  const { ok, status, body } = await api(`${table}?select=id,${column}&${column}=not.is.null`);
  if (!ok) {
    console.warn(`⚠ ${table}.${column}: تعذّرت القراءة (HTTP ${status}) — يُتجاوز`);
    continue;
  }
  for (const row of body || []) {
    const current = row[column];
    if (!current) continue;
    if (!secretNeedsRotation(current)) { skipped += 1; continue; }
    const plain = decryptSecret(current);
    if (plain === null) {
      failed += 1;
      console.warn(`⚠ ${table}#${row.id}.${column}: فك التشفير فشل — تحقق من SAWTI_ENCRYPTION_KEYS_OLD`);
      continue;
    }
    if (DRY_RUN) { rotated += 1; continue; }
    const next = encryptSecret(plain);
    const upd = await api(`${table}?id=eq.${encodeURIComponent(row.id)}`, {
      method: 'PATCH',
      headers: { prefer: 'return=minimal' },
      body: JSON.stringify({ [column]: next }),
    });
    if (!upd.ok) { failed += 1; console.warn(`⚠ ${table}#${row.id}.${column}: فشل التحديث (HTTP ${upd.status})`); }
    else rotated += 1;
  }
}

// أسرار الإضافات: extension_settings.config.__secrets.<key>
{
  const { ok, status, body } = await api('extension_settings?select=id,config');
  if (!ok) {
    console.warn(`⚠ extension_settings: تعذّرت القراءة (HTTP ${status}) — يُتجاوز`);
  } else {
    for (const row of body || []) {
      const config = row.config && typeof row.config === 'object' ? row.config : null;
      const secrets = config && config.__secrets && typeof config.__secrets === 'object' ? config.__secrets : null;
      if (!secrets) continue;
      let changed = false;
      const nextSecrets = { ...secrets };
      for (const [k, value] of Object.entries(secrets)) {
        if (!value || !secretNeedsRotation(value)) continue;
        const plain = decryptSecret(value);
        if (plain === null) { failed += 1; console.warn(`⚠ extension_settings#${row.id}.__secrets.${k}: فك التشفير فشل`); continue; }
        nextSecrets[k] = DRY_RUN ? value : encryptSecret(plain);
        changed = true;
        rotated += 1;
      }
      if (!changed || DRY_RUN) continue;
      const upd = await api(`extension_settings?id=eq.${encodeURIComponent(row.id)}`, {
        method: 'PATCH',
        headers: { prefer: 'return=minimal' },
        body: JSON.stringify({ config: { ...config, __secrets: nextSecrets } }),
      });
      if (!upd.ok) { failed += 1; console.warn(`⚠ extension_settings#${row.id}: فشل التحديث (HTTP ${upd.status})`); }
    }
  }
}

console.log(`${DRY_RUN ? '[معاينة] ' : ''}تم التدوير: ${rotated} — مُتجاوز (بالمفتاح الحالي): ${skipped} — فشل: ${failed}`);
process.exit(failed ? 1 : 0);
