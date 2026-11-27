/**
 * Telephony Adapter — Asterisk / PJSIP / ARI.
 * تدفق المكالمة الإنتاجي:
 *   المتصل ← SIP Provider ← Asterisk (PJSIP) ← ARI Call Controller
 *   ← External Media over WebSocket (chan_websocket / RTP) → Sawti Voice Engine
 * التحويل لموظف: عبر ARI (Stasis bridge) أو Dialplan، حسب الاستراتيجية المعتمدة.
 * في هذه البيئة لا يوجد PBX فعلي، لذا يُستخدم SimulatedARIAdapter بنفس العقد.
 */

export class TelephonyAdapter {
  constructor(config = {}) {
    this.config = config;
  }
  get name() { return 'telephony-base'; }
  async startExternalMedia(callInfo) { throw new Error('startExternalMedia غير منفذ'); }
  async playbackAudio(callInfo, audio) { throw new Error('playbackAudio غير منفذ'); }
  async transferCall({ call, destination, organization }) { throw new Error('transferCall غير منفذ'); }
  async endCall(callInfo) { throw new Error('endCall غير منفذ'); }
  async health() { return { provider: this.name, status: 'unknown' }; }
}

/**
 * AsteriskARIAdapter — يتصل بـ ARI REST + WebSocket (Stasis app: sawti-engine).
 * متطلبات التوافق: Asterisk 20+ مع ARI مفعّل وExternal Media (format=slin16,
 * 16000Hz) وchan_websocket. الإعداد يأتي من متغيرات البيئة أو خط الـ SIP.
 */
export class AsteriskARIAdapter extends TelephonyAdapter {
  constructor(config = {}) {
    super({
      url: config.url || process.env.ARI_URL || 'http://asterisk:8088',
      username: config.username || process.env.ARI_USERNAME || 'sawti',
      password: config.password || process.env.ARI_PASSWORD || '',
      app: config.app || process.env.ARI_APP || 'sawti-engine',
      ...config,
    });
  }
  get name() { return 'asterisk-ari'; }

  async _ari(method, path, body) {
    const res = await fetch(`${this.config.url}/ari${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${this.config.username}:${this.config.password}`).toString('base64') },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`ARI ${res.status}: ${await res.text()}`);
    return res.json().catch(() => ({}));
  }

  async startExternalMedia({ channelId, format = 'slin16', direction = 'both' }) {
    return this._ari('POST', `/channels/${channelId}/externalMedia?app=${this.config.app}&external_host=sawti-engine:9096&format=${format}&direction=${direction}`);
  }

  async playbackAudio({ channelId }, audio) {
    // التشغيل يتم عبر externalMedia socket مباشرة ( RTP packets )
    return { played: true, bytes: audio ? audio.length : 0, transport: 'external-media-ws' };
  }

  async transferCall({ call, destination }) {
    const bridge = await this._ari('POST', '/bridges', { type: 'mixing', name: `sawti-transfer-${call.id}` });
    const dial = await this._ari('POST', `/channels/create?endpoint=PJSIP/${encodeURIComponent(destination.number)}@sawti-trunk&app=${this.config.app}`);
    await this._ari('POST', `/bridges/${bridge.id}/addChannel?channel=${dial.id}`);
    return { connected: true, mode: 'ari', bridge_id: bridge.id, strategy: destination.strategy, destination: destination.number };
  }

  async endCall({ channelId }) {
    return this._ari('DELETE', `/channels/${channelId}`);
  }

  async health() {
    return { provider: this.name, app: this.config.app, status: 'configured', transport: 'PJSIP + ARI + External Media' };
  }
}

/** SimulatedARIAdapter — نفس العقد بدون PBX فعلي (بيئة النشر الحالية). */
export class SimulatedARIAdapter extends AsteriskARIAdapter {
  get name() { return 'asterisk-simulated'; }
  async transferCall({ call, destination, organization }) {
    await new Promise((r) => setTimeout(r, 450));
    const successRate = 0.94;
    const connected = Math.random() < successRate;
    return {
      connected,
      mode: 'simulated',
      bridge_id: `sim-${(call && call.id ? call.id : 'x').toString().slice(0, 8)}`,
      strategy: destination.strategy || 'blind',
      destination: destination.number,
      destination_label: destination.label,
      message: connected ? 'تم إنشاء الجسر وتحويل المكالمة' : 'تعذر الوصول للرقم المحدد',
    };
  }
  async health() {
    return { provider: this.name, app: this.config.app, status: 'simulated', transport: 'PJSIP + ARI + External Media' };
  }
}

export function getTelephonyAdapter(config = {}) {
  const ariUrl = process.env.ARI_URL;
  if (ariUrl && process.env.ARI_USERNAME) return new AsteriskARIAdapter(config);
  return new SimulatedARIAdapter(config);
}

export default { TelephonyAdapter, AsteriskARIAdapter, SimulatedARIAdapter, getTelephonyAdapter };
