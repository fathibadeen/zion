import fs from 'node:fs';
import path from 'node:path';
process.loadEnvFile(path.join(process.cwd(), '.env'));
const { createClient } = await import('@supabase/supabase-js');
const { AccessToken } = await import('livekit-server-sdk');
const { Room, RoomEvent, TrackKind, TrackSource, AudioSource, LocalAudioTrack, AudioStream, AudioFrame } = await import('@livekit/rtc-node');

const BASE = 'https://zion-9am9ey.freebuff.site';
const ORG = '96f853f3-bf56-4af8-85b6-01be52416a59';
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const { data: link } = await admin.auth.admin.generateLink({ type: 'magiclink', email: 'fathibadeen@gmail.com' });
const { data: ver } = await admin.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' });
const token = ver.session.access_token;
const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };

const health = await (await fetch(BASE + '/api/health')).json();
console.log('health runtime:', health.checks.voice_agent_runtime);

const agents = await (await fetch(BASE + `/api/agents?organization_id=${ORG}`, { headers })).json();
const agent = agents.agents[0];
const roomName = `sawti-${ORG}-${agent.id}`;
const { AgentDispatchClient } = await import('livekit-server-sdk'); const dc = new AgentDispatchClient(process.env.LIVEKIT_URL.replace(/^ws/i,'http'), process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET); try { for (const d of await dc.listDispatch(roomName)) await dc.deleteDispatch(d.id, roomName); } catch {} const t0 = Date.now();
const startRes = await fetch(BASE + '/api/livekit/agent', { method: 'POST', headers, body: JSON.stringify({ action: 'start', roomName, agentId: agent.id, organizationId: ORG }) });
const startJson = await startRes.json().catch(() => ({}));
console.log('start:', startRes.status, JSON.stringify(startJson));

const identity = 'visitor-cloud';
const at = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, { identity, name: 'Visitor Cloud', ttl: '10m' });
at.addGrant({ room: roomName, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
const jwt = await at.toJwt();

const pcm = fs.readFileSync(path.join(process.cwd(), '.cache/test-q-48k.pcm'));
const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));

const room = new Room();
let agentAudioFrames = 0;
let agentAudioBytes = 0;
let agentJoinedAt = 0;
const remote = [];
const transcriptsDm = [];
room.on(RoomEvent.ParticipantConnected, (p) => { remote.push(p.identity); if (p.identity === 'sawti-agent' && !agentJoinedAt) agentJoinedAt = Date.now(); });
room.on(RoomEvent.TrackSubscribed, (track, pub, participant) => {
  console.log('track subscribed:', track.kind, 'from', participant.identity, 'after', Date.now() - t0, 'ms');
  if (track.kind !== TrackKind.KIND_AUDIO || participant.identity !== 'sawti-agent') return;
  (async () => {
    try {
      const stream = new AudioStream(track, 48000, 1);
      for await (const frame of stream) {
        agentAudioFrames += 1;
        agentAudioBytes += frame.data.byteLength;
      }
    } catch (e) { console.log('agent audio stream ended', e.message); }
  })();
});
room.on(RoomEvent.DataReceived, (payload, participant) => {
  try { const msg = JSON.parse(new TextDecoder().decode(payload)); if (msg && msg.type === 'transcript') transcriptsDm.push({ speaker: msg.speaker, text: msg.text }); } catch {}
});
await room.connect(process.env.LIVEKIT_URL, jwt, { autoSubscribe: true, dynacast: false });
console.log('caller connected after', Date.now() - t0, 'ms');

const src = new AudioSource(48000, 1);
const localTrack = LocalAudioTrack.createAudioTrack('caller-mic', src);
await room.localParticipant.publishTrack(localTrack, { source: TrackSource.SOURCE_MICROPHONE });

// publish the fake microphone audio in real time for up to 45s (until agent audio arrives + a few turns)
const frameSamples = 960; // 20ms @48k
const sendUntil = Date.now() + 45000;
let pos = 0;
let sending = true;
(async () => {
  while (sending && Date.now() < sendUntil) {
    const end = Math.min(pos + frameSamples, samples.length);
    const frame = AudioFrame.create(48000, 1, end - pos);
    frame.data.set(samples.subarray(pos, end));
    pos = end;
    if (pos >= samples.length) pos = 0;
    try { await src.captureFrame(frame); } catch { break; }
    await new Promise((r) => setTimeout(r, 20));
  }
})();

const waitStart = Date.now();
while (Date.now() - waitStart < 45000) {
  await new Promise((r) => setTimeout(r, 1000));
  const elapsed = Math.round((Date.now() - t0) / 1000);
  if (agentAudioBytes > 0 && transcriptsDm.length >= 3) break;
  if (elapsed % 10 === 0) console.log(`t+${elapsed}s remote=${JSON.stringify(remote)} agentAudioFrames=${agentAudioFrames} dm=${transcriptsDm.length}`);
}
sending = false;
await new Promise((r) => setTimeout(r, 3000));
console.log('RESULT', JSON.stringify({ remote, agentJoined: Boolean(agentJoinedAt), agentJoinMs: agentJoinedAt ? agentJoinedAt - t0 : null, agentAudioFrames, agentAudioBytes, dm: transcriptsDm.slice(0, 6) }));

const stopRes = await fetch(BASE + '/api/livekit/agent', { method: 'POST', headers, body: JSON.stringify({ action: 'stop', roomName, organizationId: ORG }) });
console.log('stop:', stopRes.status, JSON.stringify(await stopRes.json().catch(() => ({}))));
try { await localTrack.close(); } catch {}
try { await room.disconnect(); } catch {}

await new Promise((r) => setTimeout(r, 3000));
const { data: calls } = await admin.from('calls').select('id,status,caller_number,duration_seconds,started_at').eq('organization_id', ORG).order('started_at', { ascending: false }).limit(3);
console.log('calls:', JSON.stringify(calls));
const call = (calls || []).find((c) => c.caller_number === 'WEB-visitor' && new Date(c.started_at).getTime() >= t0 - 5000);
if (call) {
  const { data: tr } = await admin.from('transcripts').select('speaker,content').eq('call_id', call.id).order('id');
  console.log('transcripts:', JSON.stringify(tr));
}
process.exit(0);
