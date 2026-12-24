/**
 * دورة محادثة واحدة في جلسة الاختبار:
 * كلام المتصل → (مقاطعة barge-in محقَّقة) → STT نهائي → نية/كيانات → LLM → تقسيم → طابور TTS.
 * لا تُقبل دورتان متزامنتان لنفس المكالمة: قفل لكل call_id — ومقاطعة مثبتة
 * تُجهض الدورة الجارية أولاً (barge-in) قبل البدء.
 */
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { CallSession } from '../../engine/session.js';
import { assertCallAllowed } from '../../engine/usage-limits.js';

/** أقفال الدورات لكل مكالمة — تمنع ردّين متزامنين (مصدر شائع لـ«يتخبط» و«يردد»). */
const callTurnLocks = new Map();

async function acquireCallLock(callId, { bargeIn = false } = {}) {
  const existing = callTurnLocks.get(callId);
  if (!existing) {
    const entry = { busy: true, abort: null, waiters: [] };
    callTurnLocks.set(callId, entry);
    return entry;
  }
  if (bargeIn && existing.abort) {
    // مقاطعة: أجهض الدورة الجارية وانتظر فكها (بحد أقصى 1.2s)
    existing.abort(`barge-in on call ${callId}`);
  }
  // انتظر فك القفل
  await new Promise((resolve) => {
    const timeout = setTimeout(resolve, 1200);
    const poll = setInterval(() => {
      if (!existing.busy) { clearTimeout(timeout); clearInterval(poll); resolve(); }
    }, 30);
  });
  const entry = { busy: true, abort: null, waiters: [] };
  callTurnLocks.set(callId, entry);
  return entry;
}

function releaseCallLock(callId) {
  const entry = callTurnLocks.get(callId);
  if (entry) { entry.busy = false; entry.abort = null; }
  // نظف القفل إذا لم يعد هناك انتظار
  setTimeout(() => { if (entry && !entry.busy) callTurnLocks.delete(callId); }, 5000);
}

export default withApi(async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'استخدم POST لإرسال دورة' });
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  // فرض حصة الخطة على كل دورة (المكالمة الجارية تتوقف عند نفاد الدقائق)
  await assertCallAllowed(organizationId);

  const { call_id, utterance, interrupted, stt_source, speech_duration_ms, energy, is_final, noise_floor } = req.body || {};
  if (!call_id) throw new ApiError(400, 'معرّف الجلسة (call_id) مطلوب');
  if (!utterance || !String(utterance).trim()) throw new ApiError(400, 'اكتب كلام المتصل أولاً');

  let session;
  try {
    session = await CallSession.load({ organizationId, callId: call_id });
  } catch (err) {
    throw new ApiError(400, err.message);
  }

  const declaredBargeIn = Boolean(interrupted);
  const lock = await acquireCallLock(call_id, { bargeIn: declaredBargeIn });
  if (session.currentAbort && !lock.abort) lock.abort = (reason) => session.currentAbort?.abort?.(reason);

  try {
    const result = await session.handleCallerUtterance({
      text: String(utterance).trim(),
      interrupted: declaredBargeIn,
      sttSource: stt_source === 'browser-speech' ? 'browser-speech' : (stt_source === 'website-widget' ? 'website-widget' : 'text'),
      speechDurationMs: Number(speech_duration_ms) || 0,
      energy: Number(energy) || 0,
      isFinal: is_final !== false,
      noiseFloor: Number(noise_floor) || 0.006,
    });
    return res.status(200).json(result);
  } finally {
    releaseCallLock(call_id);
  }
});
