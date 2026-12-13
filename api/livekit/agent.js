import { startAgent, stopAgent, livekitConfig } from '../../engine/livekit-room.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};
  const action = String(body.action || 'start').toLowerCase();
  const roomName = String(body.roomName || '').trim();
  if (!roomName) return res.status(400).json({ error: 'roomName مطلوب' });

  if (!livekitConfig()) return res.status(503).json({ error: 'LiveKit غير مهيّأ' });

  if (action === 'stop') {
    const result = await stopAgent(roomName);
    return res.status(200).json({ ok: true, stopped: result.stopped });
  }

  const agentId = String(body.agentId || body.agent_id || '').trim();
  const organizationId = String(body.organizationId || body.organization_id || '').trim();

  try {
    const result = await startAgent({ roomName, agentId, organizationId });
    if (result.already) return res.status(200).json({ ok: true, already: true, roomName });
    return res.status(200).json({ ok: true, started: true, roomName, call_id: result.callId || null });
  } catch (e) {
    return res.status(500).json({ error: String((e && e.message) || e).slice(0, 200) });
  }
}
