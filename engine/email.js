/**
 * إرسال البريد — عبر Resend (HTTP API) عند وجود RESEND_API_KEY.
 * عند غياب المفتاح لا يدّعي الإرسال: يعيد { sent:false, reason:'not_configured' }
 * وتُعرض للمستخدم رابط الدعوة لنسخه يدوياً.
 */
const RESEND_ENDPOINT = 'https://api.resend.com/emails';

export function isEmailConfigured() {
  return Boolean(process.env.RESEND_API_KEY);
}

export async function sendEmail({ to, subject, text, html, replyTo } = {}) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { sent: false, reason: 'not_configured' };
  if (!to || !subject) return { sent: false, reason: 'invalid_input' };
  const from = process.env.EMAIL_FROM || 'ZION <onboarding@resend.dev>';
  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        text: text || undefined,
        html: html || undefined,
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { sent: false, reason: 'provider_error', error: data?.message || `HTTP ${res.status}` };
    return { sent: true, id: data?.id || null };
  } catch (err) {
    return { sent: false, reason: 'network_error', error: err.message };
  }
}

const ROLE_LABELS = { owner: 'مالك', admin: 'مسؤول', member: 'عضو' };

export function buildInviteEmail({ organizationName, inviterName, role, inviteUrl, expiresAt }) {
  const org = organizationName || 'الشركة';
  const roleLabel = ROLE_LABELS[role] || 'عضو';
  const expires = expiresAt ? new Date(expiresAt).toLocaleDateString('ar-SA') : null;
  const subject = `دعوة للانضمام إلى ${org} على ZION`;
  const lines = [
    `مرحباً،`,
    ``,
    `${inviterName || 'أحد المسؤولين'} دعاك للانضمام إلى «${org}» على منصة ZION بصلاحية: ${roleLabel}.`,
    `لقبول الدعوة أو رفضها افتح الرابط التالي:`,
    inviteUrl,
    expires ? `تنتهي صلاحية الدعوة في: ${expires}` : '',
    ``,
    `إذا لم تكن تتوقع هذه الدعوة فتجاهل هذه الرسالة.`,
  ].filter((l) => l !== '');
  const text = lines.join('\n');
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;line-height:1.8">
    <p>مرحباً،</p>
    <p><strong>${escapeHtml(inviterName || 'أحد المسؤولين')}</strong> دعاك للانضمام إلى <strong>${escapeHtml(org)}</strong> على منصة ZION بصلاحية: ${escapeHtml(roleLabel)}.</p>
    <p><a href="${escapeHtml(inviteUrl)}" style="display:inline-block;padding:10px 18px;background:#10b981;color:#04120c;border-radius:8px;text-decoration:none;font-weight:bold">قبول الدعوة</a></p>
    <p style="font-size:12px;color:#666">أو انسخ الرابط: ${escapeHtml(inviteUrl)}</p>
    ${expires ? `<p style="font-size:12px;color:#666">تنتهي صلاحية الدعوة في: ${escapeHtml(expires)}</p>` : ''}
    <p style="font-size:12px;color:#666">إذا لم تكن تتوقع هذه الدعوة فتجاهل هذه الرسالة.</p>
  </div>`;
  return { subject, text, html };
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export default { isEmailConfigured, sendEmail, buildInviteEmail };
