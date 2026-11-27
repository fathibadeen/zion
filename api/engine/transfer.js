/**
 * التحويل لموظف بشري — عبر Asterisk ARI (أو المحاكي بنفس العقد).
 * الرقم يجب أن يكون مصرحاً به مسبقاً من لوحة التحكم.
 */
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../../engine/api-helpers.js';
import { CallSession } from '../../engine/session.js';

export default withApi(async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'استخدم POST للتحويل' });
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  const { call_id, destination_id } = req.body || {};
  if (!call_id || !destination_id) throw new ApiError(400, 'معرّف الجلسة وجهة التحويل مطلوبان');

  let session;
  try {
    session = await CallSession.load({ organizationId, callId: call_id });
  } catch (err) {
    throw new ApiError(400, err.message);
  }

  let result;
  try {
    result = await session.requestTransfer({ destinationId: destination_id });
  } catch (err) {
    throw new ApiError(400, err.message);
  }
  await audit(organizationId, authUser, 'engine.transfer_requested', 'call', call_id, {
    destination: result.destination ? result.destination.number : destination_id,
    connected: result.connected,
  });
  return res.status(200).json({
    connected: result.connected,
    mode: result.mode,
    bridge_id: result.bridge_id,
    destination: { label: result.destination_label || (result.destination && result.destination.label), number: result.destination ? result.destination.number : null },
    message: result.message,
  });
});
