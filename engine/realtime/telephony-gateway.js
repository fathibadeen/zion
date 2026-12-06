/**
 * TelephonyMediaSession — جسر الوسائط ثنائي الاتجاه للمكالمة الهاتفية.
 *
 * يبقى منفصلاً تماماً عن المحرك المشترك: المحرك لا يعرف Asterisk ولا µ-law،
 * وهذا الملف هو الوحيد الذي يعرف 8kHz و20ms والإطارات.
 *
 *  - داخلي: إطارات µ-law 8kHz → PCM16 → إعادة أخذ العينات 16kHz → VAD/مقطع كلام
 *    → نص النهاية إلى نفس Conversation Engine.
 *  - خارجي: صوت 16kHz → إعادة أخذ العينات 8kHz → µ-law → إطارات 20ms بمعرّف تسلسل
 *    وختم زمني → sink (مقبس الوسائط/ARI).
 *  - الطابور محدود: عند انسداد الشبكة نُسقط الأقدم ونعدّ الإسقاط (لا نُجمّد المكالمة).
 */
import { decodeMulaw, encodeMulaw, resample, pcm16From } from '../audio.js';
import { EnergyVAD, SpeechSegmenter } from '../providers/vad.js';

export class TelephonyMediaSession {
  /**
   * @param {{callId: string, organizationId: string, codec?: 'mulaw'|'pcm16', inputRate?: number,
   *   outputRate?: number, frameMs?: number, sink?: (frame: {data: Buffer, seq: number, at: number}) => void,
   *   maxQueue?: number, onUtterance?: (u: {text?: string, durationMs: number, energy: number}) => void,
   *   onBargeIn?: (b: {durationMs: number, energy: number}) => void, onEvent?: (e: object) => void,
   *   vad?: object, segmenter?: object, sampleRateInternal?: number}} options
   */
  constructor({ callId, organizationId, codec = 'mulaw', inputRate = 8000, outputRate = 8000, frameMs = 20, sink = null, maxQueue = 50, onUtterance, onBargeIn, onEvent, vad, segmenter, sampleRateInternal = 16000 } = {}) {
    this.callId = callId;
    this.organizationId = organizationId;
    this.codec = codec;
    this.inputRate = inputRate;
    this.outputRate = outputRate;
    this.frameMs = frameMs;
    this.sink = sink;
    this.maxQueue = maxQueue;
    this.onUtterance = onUtterance;
    this.onBargeIn = onBargeIn;
    this.onEvent = onEvent || (() => {});
    this.vad = vad || new EnergyVAD({ sampleRate: sampleRateInternal });
    this.segmenter = segmenter || new SpeechSegmenter({});
    this.internalRate = sampleRateInternal;

    this.agentSpeaking = false;
    this.outbound = [];
    this.delivered = 0;
    this.dropped = 0;
    this.inboundBytes = 0;
    this.outboundBytes = 0;
    this.closed = false;
    this.startedAt = Date.now();
    this.seq = 0;
  }

  /** وصول وسائط من Asteroid/ARI — إطار µ-law أو PCM16. */
  pushInbound(buffer) {
    if (this.closed || !buffer || !buffer.length) return null;
    this.inboundBytes += buffer.length;
    const pcm8k = this.codec === 'mulaw' ? decodeMulaw(buffer) : pcm16From(buffer);
    const pcm16k = resample(pcm8k, this.inputRate, this.internalRate);
    const samplesPerFrame = Math.floor((this.internalRate * this.frameMs) / 1000);
    let lastEvent = null;
    for (let offset = 0; offset < pcm16k.length; offset += samplesPerFrame) {
      const frame = pcm16k.subarray(offset, Math.min(offset + samplesPerFrame, pcm16k.length));
      const verdict = this.vad.processFrame(frame);
      const event = this.segmenter.push(verdict, this.agentSpeaking);
      if (event) { lastEvent = event; this._handleEvent(event); }
    }
    return lastEvent;
  }

  _handleEvent(event) {
    this.onEvent({ type: `telephony.${event.type}`, ...event });
    if (event.type === 'barge_in' && typeof this.onBargeIn === 'function') {
      this.onBargeIn({ durationMs: event.durationMs, energy: event.energy });
    }
    if (event.type === 'speech_end' && typeof this.onUtterance === 'function') {
      this.onUtterance({ durationMs: event.durationMs, energy: event.peakEnergy });
    }
  }

  /** الوكيل بدأ النطق — يُفعّل حماية المقاطعة داخل VAD. */
  setAgentSpeaking(active) {
    this.agentSpeaking = Boolean(active);
  }

  /** إرسال صوت صادر (WAV/PCM16 بأي معدل) إلى المتصل بإطارات مرتبة. */
  writeOutbound(audio, { sampleRate = 16000 } = {}) {
    if (this.closed || !audio) return { frames: 0 };
    const pcm = pcm16From(audio, { sampleRate });
    const pcm8k = resample(pcm, sampleRate, this.outputRate);
    const samplesPerFrame = Math.floor((this.outputRate * this.frameMs) / 1000);
    let frames = 0;
    for (let offset = 0; offset < pcm8k.length; offset += samplesPerFrame) {
      const slice = pcm8k.subarray(offset, Math.min(offset + samplesPerFrame, pcm8k.length));
      const data = this.codec === 'mulaw' ? encodeMulaw(slice) : Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength);
      this._enqueue({ data, seq: this.seq++, at: Date.now() });
      frames += 1;
    }
    return { frames, queued: this.outbound.length, dropped: this.dropped };
  }

  _enqueue(frame) {
    if (this.sink) {
      this.sink(frame);
      this.delivered += 1;
      this.outboundBytes += frame.data.length;
      return;
    }
    if (this.outbound.length >= this.maxQueue) {
      this.outbound.shift();
      this.dropped += 1;
    }
    this.outbound.push(frame);
    this.outboundBytes += frame.data.length;
  }

  /** تفريغ الطابور — يُستدعى من حلقة الوسائط أو الاختبار. */
  drain() {
    const items = this.outbound;
    this.outbound = [];
    for (const frame of items) this.delivered += 1;
    return items;
  }

  /** إيقاف فوري للصوت الصادر (مقاطعة). */
  flushOutbound(reason = 'barge-in') {
    const dropped = this.outbound.length;
    this.outbound = [];
    this.dropped += dropped;
    this.onEvent({ type: 'telephony.playback_flushed', reason, dropped });
    return dropped;
  }

  close(reason = 'hangup') {
    if (this.closed) return;
    this.closed = true;
    this.flushOutbound(reason);
    this.onEvent({ type: 'telephony.media_closed', reason, inbound_bytes: this.inboundBytes, outbound_bytes: this.outboundBytes });
  }

  stats() {
    return {
      call_id: this.callId,
      organization_id: this.organizationId,
      codec: this.codec,
      input_rate: this.inputRate,
      output_rate: this.outputRate,
      frame_ms: this.frameMs,
      frames_delivered: this.delivered,
      frames_dropped: this.dropped,
      inbound_bytes: this.inboundBytes,
      outbound_bytes: this.outboundBytes,
      uptime_ms: Date.now() - this.startedAt,
    };
  }
}

export default { TelephonyMediaSession };
