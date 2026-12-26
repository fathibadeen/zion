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
 *
 * Lifecycle: `startAgent` returns a `done` promise. It resolves after the agent
 * stops (caller left → idle timer, room disconnected, or stopAgent was called)
 * and the call record is closed. The entry registers a handler on `done` that
 * ends the LiveKit job with `ctx.shutdown()`, then returns at once. The job
 * stays open until the call ends, and a shutdown request from LiveKit runs the
 * shutdown callback (stopAgent) without waiting for an entry timeout.
 */
import { fileURLToPath } from 'node:url';
import { defineAgent, ServerOptions, cli } from '@livekit/agents';
import { startAgent, stopAgent } from '../engine/livekit-room.js';

const AGENT_NAME = process.env.LIVEKIT_AGENT_NAME || 'zion-voice';

function parseMetadata(raw) {
  try {
    const meta = JSON.parse(raw || '{}');
    return meta && typeof meta === 'object' ? meta : {};
  } catch {
    return {};
  }
}

export default defineAgent({
  entry: async (ctx) => {
    const meta = parseMetadata(ctx.job.metadata);
    const roomName = String(meta.roomName || ctx.job.room?.name || '').trim();
    if (roomName) {
      console.log('[zion-agent] job started', JSON.stringify({
        jobId: ctx.job.id, roomName, agentId: meta.agentId || null, organizationId: meta.organizationId || null,
      }));
      try {
        const handle = await startAgent({
          roomName,
          agentId: meta.agentId || null,
          organizationId: meta.organizationId || null,
          identity: meta.identity || 'visitor',
          source: meta.source || 'agent_test',
          callId: meta.callId || null,
          log: true,
        });
        // If LiveKit stops this job before the call ends, stop the agent and close the call record.
        ctx.addShutdownCallback(async () => { await stopAgent(roomName); });
        // When the call ends by itself, end the job after the call record is closed.
        if (!handle.already) void handle.done.then(() => ctx.shutdown('call_ended'));
        console.log('[zion-agent] job ready', JSON.stringify({ roomName }));
        return;
      } catch (e) {
        console.error('[zion-agent] call failed', e && e.message);
      }
    } else {
      console.error('[zion-agent] job skipped: no roomName in metadata');
    }
    ctx.shutdown('call_failed');
  },
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url), agentName: AGENT_NAME }));
}
