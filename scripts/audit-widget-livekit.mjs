// End-to-end test of the public widget voice call over LiveKit Cloud.
// Uses the same HTTP calls as public/widget.js: GET settings, action 'livekit',
// WebRTC join + Arabic audio, action 'livekit_text', 'livekit_transcripts', 'livekit_stop'.
// Then checks that the call record closes in Supabase.
import fs from 'node:fs';
import path from 'node:path';
process.loadEnvFile(path.join(process.cwd(), '.env'));
const { createClient } = await import('@supabase/supabase-js');
const { Room, RoomEvent, TrackKind, TrackSource, AudioSource, LocalAudioTrack, AudioStream, AudioFrame } = await import('@livekit/rtc-node');

const BASE = process.env.AUDIT_BASE || 'https://zion-9am9ey.freebuff.site';
const ORG = '96f853f3-bf56-4af8-85b6-01be52416a59';
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const { data: ch } = await admin.from('whatsapp_channels').select('verify_token').eq('organization_id', ORG).eq('provider', 'website').maybeSingle();
const token = ch.verify_token;
const post = async (body) => {
  const r = await fetch(BASE + '/api/widget/public', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify({ token, ...body }) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j };
};

// 1) Widget settings
const cfg = await (await fetch(BASE + '/api/widget/public?token=' + encodeURIComponent(token), { headers: { Origin: BASE } })).json();
console.log('GET widget:', JSON.stringify({ ok: cfg.ok, agent: cfg.agent && cfg.agent.name, livekit: cfg.engine && cfg.engine.livekit, error: cfg.error }));

// 2) Start the LiveKit widget call (same body as widget.js startCall)
const t0 = Date.now();
const start = await post({ action: 'livekit', visitor: 'widget' });
console.log('start:', start.status, JSON.stringify({ ok: start.body.ok, room_name: start.body.room_name, call_id: start.body.call_id, hasToken: Boolean(start.body.token), url: start.body.url, error: start.body.error }));
if (!start.body.token) { console.log('FAILED: no LiveKit token'); process.exit(1); }
const roomName = start.body.room_name;
const callId = start.body.call_id || null;

// 3) Visitor joins the room and speaks Arabic PCM (fake microphone)
const pcm = fs.readFileSync(path.join(process.cwd(), '.cache/test-q-48k.pcm'));
const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
const room = new Room();
let agentJoinedAt = 0, audioFrames = 0, audioBytes = 0;
const remote = [];
const dm = [];
room.on(RoomEvent.ParticipantConnected, (p) => { remote.push(p.identity); if (p.identity === 'sawti-agent' && !agentJoinedAt) agentJoinedAt = Date.now(); });
room.on(RoomEvent.TrackSubscribed, (track, pub, p) => {
  if (track.kind !== TrackKind.KIND_AUDIO || p.identity !== 'sawti-agent') return;
  (async () => { try { for await (const f of new AudioStream(track, 48000, 1)) { audioFrames += 1; audioBytes += f.data.byteLength; } } catch {} })();
});
room.on(RoomEvent.DataReceived, (payload) => {
  try { const m = JSON.parse(new TextDecoder().decode(payload)); if (m && m.type === 'transcript') dm.push({ speaker: m.speaker, text: m.text }); } catch {}
});
await room.connect(start.body.url, start.body.token, { autoSubscribe: true, dynacast: false });
console.log('visitor connected after', Date.now() - t0, 'ms');
const src = new AudioSource(48000, 1);
const localTrack = LocalAudioTrack.createAudioTrack('caller-mic', src);
await room.localParticipant.publishTrack(localTrack, { source: TrackSource.SOURCE_MICROPHONE });
const frameSamples = 960;
let pos = 0, sending = true;
(async () => {
  while (sending) {
    const end = Math.min(pos + frameSamples, samples.length);
    const frame = AudioFrame.create(48000, 1, end - pos);
    frame.data.set(samples.subarray(pos, end));
    pos = end; if (pos >= samples.length) pos = 0;
    try { await src.captureFrame(frame); } catch { break; }
    await new Promise((r) => setTimeout(r, 20));
  }
})();

// 4) Wait for greeting audio + one caller/agent exchange
const waitStart = Date.now();
while (Date.now() - waitStart < 45000) {
  await new Promise((r) => setTimeout(r, 1000));
  if (audioBytes > 0 && dm.some((m) => m.speaker === 'agent') && dm.some((m) => m.speaker === 'caller') && dm.filter((m) => m.speaker === 'agent').length >= 2) break;
}
sending = false;
await new Promise((r) => setTimeout(r, 1500));
console.log('RESULT', JSON.stringify({ remote, agentJoinMs: agentJoinedAt ? agentJoinedAt - t0 : null, audioFrames, audioBytes, dm }));

// 5) Text message inside the call (widget input box → action 'livekit_text')
const before = dm.length;
const textRes = await post({ action: 'livekit_text', room_name: roomName, text: 'وش ساعات العمل في العيادة؟' });
console.log('livekit_text:', textRes.status, JSON.stringify(textRes.body));
let textReply = null;
const tWait = Date.now();
while (Date.now() - tWait < 20000) {
  await new Promise((r) => setTimeout(r, 1000));
  if (dm.length > before && dm.slice(before).some((m) => m.speaker === 'agent')) { textReply = dm.slice(before); break; }
}
console.log('TEXT_REPLY', JSON.stringify(textReply));

// 6) Transcripts endpoint (the widget polls it every 2.5s)
if (callId) {
  const tr = await post({ action: 'livekit_transcripts', call_id: callId });
  console.log('livekit_transcripts:', tr.status, JSON.stringify({ ok: tr.body.ok, count: (tr.body.transcripts || []).length, error: tr.body.error }));
} else {
  console.log('livekit_transcripts: SKIPPED — start returned call_id=null');
}

// 7) End the call like the widget end button: disconnect + livekit_stop
try { await localTrack.close(); } catch {}
try { await room.disconnect(); } catch {}
const stopAt = Date.now();
const stop = await post({ action: 'livekit_stop', room_name: roomName });
console.log('stop:', stop.status, JSON.stringify(stop.body));

// 8) Call record must close
let rec = null;
const leftAt = Date.now();
for (let i = 0; i < 12; i++) {
  await new Promise((r) => setTimeout(r, 2500));
  const { data } = await admin.from('calls').select('id,status,duration_seconds,started_at,ended_at,hangup_cause,caller_number,source').eq('organization_id', ORG).order('started_at', { ascending: false }).limit(3);
  rec = (data || []).find((c) => String(c.caller_number || '').startsWith('WEB-visitor-widget')) || null;
  if (rec && rec.status !== 'active') break;
  console.log(`+${Math.round((Date.now() - leftAt) / 1000)}s record=${rec ? rec.status : 'none'}`);
}
console.log('CALL_RECORD', JSON.stringify(rec), 'closedAfterStopMs', rec && rec.ended_at ? new Date(rec.ended_at).getTime() - stopAt : null);
if (rec) {
  const { data: tr } = await admin.from('transcripts').select('speaker,content').eq('call_id', rec.id).order('id');
  console.log('db transcripts:', JSON.stringify(tr));
  // Give the container a moment to finish the session.ended event insert after the calls update.
  await new Promise((r) => setTimeout(r, 2000));
  const { data: ev } = await admin.from('call_events').select('event_type').eq('call_id', rec.id).order('sequence');
  const types = (ev || []).map((e) => e.event_type);
  console.log('db events:', JSON.stringify(types), 'session.ended:', types.includes('session.ended'));
}
process.exit(0);
