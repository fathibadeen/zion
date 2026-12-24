/**
 * OAuth API — بدء واستكمال OAuth لـGoogle Sheets / Microsoft Excel Online.
 *
 * الجذر الذي يصلحه هذا الملف:
 *   استدعاء Microsoft (ومنهج Google) يعيد إرسال المتصفح إلى
 *   /api/integrations/oauth?code=…&state=… — بلا معامل provider إطلاقاً.
 *   فكان الكود يقرأ provider من الاستعلام (فارغ) ويقارنه بالمعاملة المخزنة
 *   (excel_online) → «مزوّد الاستدعاء لا يطابق معاملة التفويض» لكل ربط حقيقي.
 *
 * الحل:
 *   المعاملة تُسترد بـstate أولاً، ثم يُؤخذ المزوّد من السجل الخادمي —
 *   لا من معاملات الاستدعاء غير الموثوقة (متطلب 7). المعرف القانوني الموحّد
 *   microsoft_excel (وexcel_online قديم يُقبل كاسم بديل من الواجهة فقط).
 *
 * الأمان محفوظ بلا تخفيف:
 *   - state أحادي الاستخدام (256-bit) بصلاحية 10 دقائق — يبقى إلزامياً.
 *   - المزوّد/المستأجر/المستخدم من سجل state فقط؛ عزل Google وMicrosoft حتى مع
 *     تشابه عنوان الاستدعاء (كل معاملة مربوطة بمزوّدها في السجل).
 *   - redirect URI المسجّل عند المزوّد دون تغيير.
 *   - الرموز تُشفَّر خادمياً ولا تُرجع للعميل.
 */
import { randomBytes } from 'node:crypto';
import supabase from '../db-client.js';
import { requireUser, requireMembership, ApiError } from '../../engine/api-helpers.js';
import { applyCors } from '../../engine/cors.js';
import { enforceRateLimit } from '../../engine/api-rate-limit.js';
import { encryptSecret } from '../../engine/admin-auth.js';
import { PROVIDERS } from '../../engine/integrations/providers.js';
import { logIntegration } from '../../engine/integrations/sync-engine.js';

const STATE_TTL_MS = 10 * 60 * 1000;                       // صلاحية state: 10 دقائق
const STATE_RETENTION_MS = 24 * 60 * 60 * 1000;           // تنظيف المعاملات المنتهية بعد 24 ساعة
const FRONTEND_ORIGIN = process.env.SAWTI_FRONTEND_ORIGIN || 'https://sawti-voice-platform-osyz.arcada.app';

/* ---------- المعرفات القانونية الموحّدة عبر الواجهة والخادم والقاعدة ---------- */
/** المعرف القانوني المعتمد للمنصة. */
export const CANONICAL_PROVIDERS = {
  GOOGLE: 'google_sheets',
  GOOGLE_DRIVE: 'google_drive',
  GOOGLE_CALENDAR: 'google_calendar',
  MICROSOFT_EXCEL: 'microsoft_excel',
  MICROSOFT_CALENDAR: 'microsoft_calendar',
};

/** أسماء بديلة مقبولة من الواجهة/النظام القديم → المعرف القانوني (لا يُقبل غيرها). */
const PROVIDER_ALIASES = {
  google_sheets: CANONICAL_PROVIDERS.GOOGLE,
  'google-sheets': CANONICAL_PROVIDERS.GOOGLE,
  sheets: CANONICAL_PROVIDERS.GOOGLE,
  google_drive: CANONICAL_PROVIDERS.GOOGLE_DRIVE,
  'google-drive': CANONICAL_PROVIDERS.GOOGLE_DRIVE,
  drive: CANONICAL_PROVIDERS.GOOGLE_DRIVE,
  google_calendar: CANONICAL_PROVIDERS.GOOGLE_CALENDAR,
  'google-calendar': CANONICAL_PROVIDERS.GOOGLE_CALENDAR,
  gcal: CANONICAL_PROVIDERS.GOOGLE_CALENDAR,
  microsoft_excel: CANONICAL_PROVIDERS.MICROSOFT_EXCEL,
  ms_excel: CANONICAL_PROVIDERS.MICROSOFT_EXCEL,
  excel_online: CANONICAL_PROVIDERS.MICROSOFT_EXCEL, // اسم سابق — قيد التوافق فقط
  'microsoft-excel': CANONICAL_PROVIDERS.MICROSOFT_EXCEL,
  microsoft_calendar: CANONICAL_PROVIDERS.MICROSOFT_CALENDAR,
  'microsoft-calendar': CANONICAL_PROVIDERS.MICROSOFT_CALENDAR,
  outlook_calendar: CANONICAL_PROVIDERS.MICROSOFT_CALENDAR,
};

/** توحيد معرّف المزوّد — يعيد المعرف القانوني أو null (لا تبديل صامت أبداً). */
export function canonicalProvider(raw) {
  const key = String(raw || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(PROVIDER_ALIASES, key) ? PROVIDER_ALIASES[key] : null;
}

/** مفتاح عميل المزوّد في محرك التكاملات (لا يغيّر المعرّف المخزن في الاتصالات). */
function engineKey(canonical) {
  if (canonical === CANONICAL_PROVIDERS.GOOGLE) return 'google_sheets';
  if (canonical === CANONICAL_PROVIDERS.MICROSOFT_EXCEL) return 'excel_online';
  return canonical;
}

/** تبويب الواجهة المناسب لكل معرف قانوني. */
function frontendTab(canonical) {
  if (canonical === CANONICAL_PROVIDERS.GOOGLE) return 'google_sheets';
  if (canonical === CANONICAL_PROVIDERS.MICROSOFT_EXCEL) return 'excel_online';
  return canonical;
}

/** بيانات تطبيق المزوّد — لا تُرجع أبداً للعميل. */
async function getClientSettings(canonical) {
  const keys = String(canonical).startsWith('google_')
    ? ['google_oauth_client_id', 'google_oauth_client_secret']
    : ['microsoft_oauth_client_id', 'microsoft_oauth_client_secret'];
  const { data } = await supabase.from('platform_settings').select('key, value').in('key', keys);
  const map = {};
  for (const row of data || []) map[row.key] = row.value;
  return { clientId: map[keys[0]] || '', clientSecret: map[keys[1]] || '', configured: Boolean(map[keys[0]] && map[keys[1]]) };
}

/** redirect_uri المسجّل عند المزوّد — دون تغيير. */
function redirectUri(req) {
  const origin = (process.env.SAWTI_API_ORIGIN || `https://${req.headers.host}`).replace(/\/$/, '');
  if (!/^https:\/\//.test(origin)) throw new ApiError(400, 'يجب أن يكون أصل الـAPI بـHTTPS');
  return `${origin}/api/integrations/oauth`;
}

/** إعادة توجيه المتصفح إلى الواجهة برسالة واضحة. */
function redirectToFrontend(res, { ok, canonical, message, connectionId }) {
  const url = new URL('/app/integrations', FRONTEND_ORIGIN);
  url.searchParams.set('tab', frontendTab(canonical || CANONICAL_PROVIDERS.MICROSOFT_EXCEL));
  url.searchParams.set('oauth', ok ? 'success' : 'error');
  url.searchParams.set('message', String(message || '').slice(0, 300));
  if (connectionId) url.searchParams.set('connection_id', connectionId);
  res.setHeader('Location', url.toString());
  return res.status(302).end();
}

/** تنظيف آمن للمعاملات المنتهية (>24 ساعة) — بلا مساس بالمعلّقة الصالحة. */
export async function cleanupExpiredStates() {
  const cutoff = new Date(Date.now() - STATE_RETENTION_MS).toISOString();
  const { error } = await supabase.from('oauth_states').delete().lt('expires_at', cutoff);
  if (error) console.error('[oauth:cleanup]', error.message);
}

/**
 * استرداد المعاملة الخادمية بـstate — المرجع الوحيد للمزوّد والمستأجر.
 * لا يعتمد على أي معامل من معاملات الاستدعاء.
 */
async function consumeState(state) {
  if (!state || String(state).length < 32 || /[^a-zA-Z0-9_-]/.test(String(state))) {
    throw new ApiError(400, 'معامل state غير صالح — أعد بدء الربط');
  }
  const { data: row } = await supabase
    .from('oauth_states')
    .select('id, organization_id, user_id, user_email, provider, connection_id, status, used, expires_at, redirect_after')
    .eq('state', String(state))
    .maybeSingle();
  if (!row) throw new ApiError(400, 'معاملة التفويض غير موجودة — أعد بدء الربط من Sawti');
  if (row.used) throw new ApiError(400, 'معاملة التفويض مستخدمة مسبقاً — أعد بدء الربط');
  // المعاملات القديمة (excel_online قبل التوحيد) تُقارن كقانوني أيضاً
  const storedCanonical = canonicalProvider(row.provider);
  if (!storedCanonical) throw new ApiError(400, 'معاملة التفويض بمزوّد غير معروف — أعد بدء الربط');
  if (new Date(row.expires_at).getTime() < Date.now()) {
    throw new ApiError(400, 'انتهت صلاحية معاملة التفويض (10 دقائق) — أعد بدء الربط');
  }
  // أحادية الاستخدام فوراً — تمنع CSRF وإعادة التشغيل معاً
  await supabase.from('oauth_states')
    .update({ used: true, used_at: new Date().toISOString(), status: 'consumed' })
    .eq('id', row.id);
  return {
    organizationId: row.organization_id,
    userId: row.user_id,
    userEmail: row.user_email,
    provider: storedCanonical,        // المزوّد من السجل الخادمي فقط
    connectionId: row.connection_id,
    redirectAfter: row.redirect_after,
  };
}

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  enforceRateLimit(req, { scope: 'oauth', limit: 30, windowMs: 60_000 });

  try {
    const queryProvider = String(req.query.provider || (req.body && req.body.provider) || '');
    const code = req.query.code || (req.body && req.body.code);
    const stateParam = req.query.state || (req.body && req.body.state);
    const providerDenied = req.query.error || (req.body && req.body.error);

    /* ================= الاستدعاء (Callback) من المزوّد ================= */
    // المزوّد لا يُقرأ من الاستعلام — يُسترد من معاملة state الخادمية.
    if (code || providerDenied) {
      let txn;
      try {
        txn = await consumeState(stateParam);
      } catch (err) {
        return redirectToFrontend(res, { ok: false, canonical: canonicalProvider(queryProvider) || CANONICAL_PROVIDERS.MICROSOFT_EXCEL, message: err.message });
      }
      const canonical = txn.provider; // من السجل فقط — لا تبديل صامت

      // رفض المستخدم للصلاحيات
      if (providerDenied) {
        const desc = req.query.error_description || (req.body && req.body.error_description) || 'رُفض التفويض';
        return redirectToFrontend(res, { ok: false, canonical, message: `لم يكتمل التفويض: ${String(desc).slice(0, 120)}` });
      }

      const settings = await getClientSettings(canonical);
      if (!settings.configured) {
        return redirectToFrontend(res, { ok: false, canonical, message: 'بيانات تطبيق المزوّد غير مضبوطة من لوحة المدير' });
      }

      // تبادل الرمز خادمياً بمفتاح المزوّد القانوني
      const key = engineKey(canonical);
      let token;
      try {
        token = await PROVIDERS[key].client.exchangeCode({ code, clientId: settings.clientId, clientSecret: settings.clientSecret, redirectUri: redirectUri(req) });
      } catch (err) {
        await logIntegration(supabase, { organizationId: txn.organizationId, connectionId: txn.connectionId, level: 'error', event: 'oauth.exchange_failed', detail: { provider: canonical, error: String(err.message).slice(0, 160) } });
        return redirectToFrontend(res, { ok: false, canonical, message: `فشل تبادل رمز التفويض مع ${PROVIDERS[key].label}: ${String(err.message).slice(0, 120)}` });
      }

      const credentials = {
        access_token: token.access_token,
        refresh_token: token.refresh_token || undefined,
        expires_at: new Date(Date.now() + (token.expires_in || 3600) * 1000).toISOString(),
        provider_user: token.scope || null,
      };

      // ربط الاتصال بالمستأجر الأصلي من سجل state — عزل كامل
      if (txn.connectionId) {
        const { error } = await supabase.from('integration_connections')
          .update({ credentials_encrypted: encryptSecret(JSON.stringify(credentials)), status: 'enabled', last_error: null })
          .eq('id', txn.connectionId)
          .eq('organization_id', txn.organizationId);
        if (error) return redirectToFrontend(res, { ok: false, canonical, message: 'تعذر حفظ الرمز لهذا الاتصال' });
        await logIntegration(supabase, { organizationId: txn.organizationId, connectionId: txn.connectionId, level: 'info', event: 'oauth.connected', detail: { provider: canonical, user: txn.userEmail } });
        return redirectToFrontend(res, { ok: true, canonical, message: `تم ربط حساب ${PROVIDERS[key].label} بنجاح — الرموز مشفّرة داخل الخادم`, connectionId: txn.connectionId });
      }

      const { data: created, error } = await supabase
        .from('integration_connections')
        .insert({
          organization_id: txn.organizationId, // المستأجر من state فقط
          provider: key,                        // مفتاح المحرك — دون تغيير للتكاملات القائمة
          name: `${PROVIDERS[key].label} — ${txn.userEmail || txn.userId}`,
          status: 'enabled',
          config: { _meta: { permissions: ['read'], interval_minutes: 15 } },
          credentials_encrypted: encryptSecret(JSON.stringify(credentials)),
          created_by: txn.userEmail || txn.userId,
        })
        .select()
        .single();
      if (error) return redirectToFrontend(res, { ok: false, canonical, message: 'تعذر إنشاء الاتصال في شركتك' });
      await logIntegration(supabase, { organizationId: txn.organizationId, connectionId: created.id, level: 'info', event: 'oauth.connected', detail: { provider: canonical, user: txn.userEmail } });
      return redirectToFrontend(res, { ok: true, canonical, message: `تم ربط حساب ${PROVIDERS[key].label} بنجاح — الرموز مشفّرة داخل الخادم`, connectionId: created.id });
    }

    /* ================= بدء التفويض (يتطلب مصادقة) ================= */
    const authUser = await requireUser(req);
    const organizationId = req.query.organization_id || (req.body && req.body.organization_id);
    if (!organizationId) throw new ApiError(400, 'معرّف الشركة (organization_id) مطلوب');
    await requireMembership(authUser, organizationId);

    const canonical = canonicalProvider(queryProvider);
    if (!canonical) throw new ApiError(400, 'مزوّد OAuth غير معروف');
    const key = engineKey(canonical);

    const settings = await getClientSettings(canonical);
    if (!settings.configured) {
      return res.status(200).json({
        ok: false, status: 'not_configured', provider: canonical,
        message: `بيانات تطبيق ${PROVIDERS[key].label} غير مضبوطة بعد — أضف Client ID/Secret من لوحة المدير ثم أكمل الربط. لا نجزم بجاهزية الربط قبل ذلك.`,
      });
    }

    // تنظيف آمن للمعاملات المنتهية (>24 ساعة) عند كل بدء — بلا مساس بالمعلّقة
    await cleanupExpiredStates();

    const uri = redirectUri(req);
    const state = randomBytes(32).toString('base64url');
    const { connection_id } = (req.body || {});

    // ربط المزوّد + المستأجر + المستخدم + الاتصال + المهلة بمعاملة state الخادمية
    const { error: stateErr } = await supabase.from('oauth_states').insert({
      state,
      organization_id: organizationId,
      user_id: authUser.id,
      user_email: authUser.email,
      provider: canonical,            // المعرف القانوني الموحّد
      connection_id: connection_id || null,
      redirect_after: FRONTEND_ORIGIN,
      status: 'pending',
      used: false,
      expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
    });
    if (stateErr) throw new ApiError(500, 'تعذر بدء معاملة التفويض: ' + stateErr.message);

    const client = PROVIDERS[key].client;
    const authParams = new URLSearchParams({
      client_id: settings.clientId, redirect_uri: uri, response_type: 'code',
      scope: client.SCOPES, state,
    });
    if (String(canonical).startsWith('google_')) {
      authParams.set('access_type', 'offline');
      authParams.set('prompt', 'consent');
    }
    const authUrl = `${client.OAUTH_AUTH}?${authParams.toString()}`;
    return res.status(200).json({ ok: true, provider: canonical, auth_url: authUrl, state_expires_in_minutes: STATE_TTL_MS / 60000 });
  } catch (err) {
    const status = err && err.statusCode ? err.statusCode : 500;
    console.error('[oauth]', err);
    const isCallback = Boolean(req.query.code || req.query.state || req.query.error);
    if (isCallback) {
      return redirectToFrontend(res, { ok: false, canonical: canonicalProvider(req.query.provider) || CANONICAL_PROVIDERS.MICROSOFT_EXCEL, message: String(err.message || 'خطأ غير متوقع').slice(0, 200) });
    }
    return res.status(status).json({ error: (err && err.message) || 'حدث خطأ غير متوقع' });
  }
}
