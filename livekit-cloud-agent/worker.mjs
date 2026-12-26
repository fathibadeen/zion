/**
 * ZION LiveKit Cloud voice agent worker.
 *
 * Runs on LiveKit Cloud (deployed with `lk agent create`). Registers a named
 * agent worker (`LIVEKIT_AGENT_NAME`, default `zion-voice`). The ZION Worker
 * calls AgentDispatch.createDispatch(room, agentName, { metadata }) when a user
 * starts a LiveKit call; LiveKit Cloud starts this container for that room and
 * passes the metadata to the job entry below.
 *
 * The entry runs the existing `LiveKitAgent` pipeline (Deepgram STT, Groq LLM,
 * Groq Orpheus TTS, VAD + barge-in, booking flow) and records the call in
 * Supabase through `startAgent({ log: true })`, exactly like the old Node host.
 */
import { fileURLToPath } from 'node:url';
import { defineAgent, ServerOptions, cli } from '@livekit/agents';
import { startAgent, stopAgent, isAgentRunning, agentRuntimeAvailable } from '../engine/livekit-room.js';

const AGENT_NAME = process.env.LIVEKIT_AGENT_NAME || 'zion-voice';
const MAX_JOB_MS = 2 * 60 * 60 * 1000;

export default defineAgent({
  entry: async (ctx) => {
    let meta = {};
    try { meta = JSON.parse(ctx.job.metadata || '{}'); } catch { /* empty/invalid metadata */ }
    const roomName = String(meta.roomName || ctx.job.room?.name || '').trim();
    console.log('[zion-agent] job started', JSON.stringify({
      jobId: ctx.job.id, roomName, agentId: meta.agentId || null, organizationId: meta.organizationId || null,
    }));
    if (!roomName) return;

    if (!agentRuntimeAvailable()) {
      console.error('[zion-agent] voice runtime disabled in this container');
      return;
    }

    try {
      await startAgent({
        roomName,
        agentId: meta.agentId || null,
        organizationId: meta.organizationId || null,
        identity: meta.identity || 'visitor',
        source: meta.source || 'agent_test',
        log: true,
      });
    } catch (e) {
      console.error('[zion-agent] startAgent failed', e && e.message);
      return;
    }

    // Keep the job alive while the room call is running; the agent stops after
    // the caller leaves (idle timer) or on job shutdown. Always stop the agent
    // and close the call record before the job exits.
    await new Promise((resolve) => {
      let closing = false;
      const close = async () => {
        if (closing) return;
        closing = true;
        clearInterval(tick);
        clearTimeout(max);
        try { await stopAgent(roomName); } catch (e) { console.error('[zion-agent] stopAgent failed', e && e.message); }
        resolve();
      };
      const tick = setInterval(() => { if (!isAgentRunning(roomName)) void close(); }, 1000);
      const max = setTimeout(() => { void close(); }, MAX_JOB_MS);
      max.unref?.();
      ctx.addShutdownCallback?.(async () => { await close(); });
    });
    console.log('[zion-agent] job finished', JSON.stringify({ roomName }));
  },
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url), agentName: AGENT_NAME }));
}
