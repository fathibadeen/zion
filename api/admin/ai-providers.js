import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError, encryptSecret, decryptSecret, maskSecret } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin', 'technical_operator'];
const CATEGORIES = ['llm', 'stt', 'tts', 'telephony', 'storage'];

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  const q = req.query || {};

  if (req.method === 'GET' && q.id) {
    const { data: row } = await supabase.from('ai_providers').select('*').eq('id', q.id).maybeSingle();
    if (!row) throw new AdminApiError(404, 'المزود غير موجود');
    return res.status(200).json({ ...row, api_key_masked: maskSecret(row.api_key_encrypted), api_key_encrypted: undefined });
  }

  if (req.method === 'GET') {
    const { data, error } = await supabase.from('ai_providers').select('*').order('category', { ascending: true }).order('is_default', { ascending: false });
    if (error) throw new AdminApiError(500, error.message);
    return res.status(200).json({
      providers: (data || []).map((p) => ({ ...p, api_key_masked: maskSecret(p.api_key_encrypted), api_key_encrypted: undefined })),
      categories: CATEGORIES,
      secret_store: { note: 'المفاتيح مشفّرة AES-256-GCM في خزنة أسرار الخادم ولا تُرجع قيمها للمتصفح — يُعرض مقنن فقط' },
    });
  }


  const id = q.id || (req.body && req.body.id);
  const body = req.body || {};
  if (body.action && !id) throw new AdminApiError(400, 'معرّف المزود مطلوب لتنفيذ الإجراء');

  if (body.action === 'test') {
    const { data: row } = await supabase.from('ai_providers').select('*').eq('id', id).maybeSingle();
    if (!row) throw new AdminApiError(404, 'المزود غير موجود');
    const started = Date.now();
    let status = 'unreachable';
    let latency = null;
    let detail = '';
    try {
      if (row.category === 'llm' || row.category === 'stt' || row.category === 'tts') {
        if (!process.env.GROQ_API_KEY && !row.api_key_encrypted) {
          status = 'missing_key';
          detail = 'لا يوجد مفتاح API محفوظ لهذا المزود ولا GROQ_API_KEY في الخادم';
        } else {
          const res = await fetch('https://api.groq.com/openai/v1/models', {
            headers: { Authorization: `Bearer ${row.api_key_encrypted ? decryptSecret(row.api_key_encrypted) : process.env.GROQ_API_KEY}` },
            signal: AbortSignal.timeout(8000),
          });
          latency = Date.now() - started;
          status = res.ok ? 'connected' : 'error';
          detail = res.ok ? 'الاتصال بـ Groq ناجح' : `استجابة ${res.status}`;
        }
      } else {
        status = 'not_applicable';
        detail = 'فئة لا تحتاج فحص اتصال خارجي';
        latency = Date.now() - started;
      }
    } catch (err) {
      latency = Date.now() - started;
      detail = err.message;
    }
    const now = new Date().toISOString();
    const patch = { status, last_check_at: now, last_check_latency_ms: latency, last_check_detail: detail, success_rate: status === 'connected' ? 100 : status === 'missing_key' ? null : 0 };
    await supabase.from('ai_providers').update(patch).eq('id', id);
    await adminAudit(staff, 'ai_provider.tested', 'ai_provider', id, { status, latency });
    return res.status(200).json({ ok: true, ...patch });
  }

  if (body.action === 'set_default') {
    await supabase.from('ai_providers').update({ is_default: false }).eq('category', body.category || 'llm');
    await supabase.from('ai_providers').update({ is_default: true, is_fallback: false }).eq('id', id);
    await adminAudit(staff, 'ai_provider.set_default', 'ai_provider', id, { category: body.category });
    return res.status(200).json({ ok: true });
  }

  if (body.action === 'disable' || body.action === 'enable') {
    const enabled = body.action === 'enable';
    await supabase.from('ai_providers').update({ is_active: enabled }).eq('id', id);
    await adminAudit(staff, 'ai_provider.toggled', 'ai_provider', id, { enabled });
    return res.status(200).json({ ok: true, enabled });
  }

  if (body.action === 'rotate_key') {
    if (!body.api_key || String(body.api_key).trim().length < 10) throw new AdminApiError(400, 'المفتاح الجديد مطلوب (10 أحرف على الأقل)');
    const encrypted = encryptSecret(String(body.api_key).trim());
    if (!encrypted) throw new AdminApiError(500, 'تعذر تشفير المفتاح — أعد المحاولة');
    const { error: rotateError } = await supabase.from('ai_providers').update({ api_key_encrypted: encrypted, status: 'not_checked', last_check_detail: 'تم تدوير المفتاح — بحاجة لإعادة الفحص' }).eq('id', id);
    if (rotateError) throw new AdminApiError(500, 'تعذر حفظ المفتاح الجديد: ' + rotateError.message);
    await adminAudit(staff, 'ai_provider.key_rotated', 'ai_provider', id, null);
    return res.status(200).json({ ok: true, api_key_masked: maskSecret(encrypted), message: 'تم حفظ المفتاح الجديد مشفّراً — القيمة الأصلية لن تُعرض مجدداً' });
  }

  // إنشاء مزود جديد (فقط عندما لا يكون الطلب إجراءً على مزود قائم)
  if (req.method === 'POST' && !body.action) {
    if (!CATEGORIES.includes(body.category)) throw new AdminApiError(400, 'فئة غير صحيحة — اختر LLM أو STT أو TTS أو Telephony أو Storage');
    if (!body.name || !body.provider) throw new AdminApiError(400, 'اسم المزود والمعرّف مطلوبان');
    if (body.is_default) {
      const { error: resetError } = await supabase.from('ai_providers').update({ is_default: false }).eq('category', body.category);
      if (resetError) throw new AdminApiError(500, 'تعذر إعادة تعيين الافتراضي: ' + resetError.message);
    }
    const payload = {
      category: body.category,
      provider: String(body.provider).trim(),
      name: String(body.name).trim(),
      model: body.model ? String(body.model).trim() : null,
      is_default: Boolean(body.is_default),
      is_fallback: Boolean(body.is_fallback),
      status: 'not_checked',
      api_key_encrypted: body.api_key ? encryptSecret(String(body.api_key)) : null,
      rate_limit_per_min: Number(body.rate_limit_per_min) || 60,
      pricing: body.pricing || {},
    };
    const { data, error } = await supabase.from('ai_providers').insert(payload).select().single();
    if (error) throw new AdminApiError(500, 'تعذر إضافة المزود: ' + error.message);
    await adminAudit(staff, 'ai_provider.created', 'ai_provider', data.id, { name: data.name, category: data.category, key_saved: Boolean(body.api_key) });
    return res.status(201).json({
      ...data,
      api_key_masked: maskSecret(data.api_key_encrypted),
      api_key_encrypted: undefined,
      key_saved: Boolean(payload.api_key_encrypted),
      message: payload.api_key_encrypted ? 'تم حفظ المفتاح مشفّراً (AES-256-GCM) — يُعرض مقنّعاً فقط ولن يُعاد للقيمة الأصلية' : 'تمت إضافة المزود بدون مفتاح',
    });
  }

  if (req.method === 'PUT') {
    const patch = {};
    for (const key of ['name', 'model']) if (body[key] != null) patch[key] = String(body[key]).trim();
    if (body.rate_limit_per_min != null) patch.rate_limit_per_min = Number(body.rate_limit_per_min);
    if (body.pricing != null) patch.pricing = body.pricing;
    if (body.is_fallback != null) patch.is_fallback = Boolean(body.is_fallback);
    if (body.api_key) patch.api_key_encrypted = encryptSecret(String(body.api_key));
    const { data, error } = await supabase.from('ai_providers').update(patch).eq('id', id).select().single();
    if (error || !data) throw new AdminApiError(500, 'تعذر تحديث المزود');
    await adminAudit(staff, 'ai_provider.updated', 'ai_provider', id, { keys: Object.keys(patch) });
    return res.status(200).json({ ...data, api_key_masked: maskSecret(data.api_key_encrypted), api_key_encrypted: undefined });
  }

  if (req.method === 'DELETE') {
    await supabase.from('ai_providers').delete().eq('id', id);
    await adminAudit(staff, 'ai_provider.deleted', 'ai_provider', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
