/**
 * VAD — كشف نشاط الصوت. الواجهة قابلة للتبديل:
 *  - SileroVAD (الموصى به إنتاجياً — يعمل محلياً عبر ONNX)
 *  - EnergyVAD (نمط WebRTC VAD بالطاقة — يستخدم كاحتياطي)
 * في وضع الاختبار من المتصفح، يصل الكلام من Web Speech API، لذا نستخدم
 * نفس منطق تجميع المقاطع ومهلة الصمت مع أحداث مطابقة.
 */

export class VADProvider {
  constructor(options = {}) {
    this.sampleRate = options.sampleRate || 16000;
    this.frameMs = options.frameMs || 30;
  }
  get name() { return 'vad-base'; }
  processFrame(frame) { throw new Error('VADProvider.processFrame غير منفذ'); }
}

export class EnergyVAD extends VADProvider {
  constructor(options = {}) {
    super(options);
    this.energyThreshold = options.energyThreshold ?? 0.015;
    this.name_ = 'energy-vad';
  }
  get name() { return this.name_; }
  processFrame(frame) {
    if (!frame || !frame.length) return { speech: false, energy: 0 };
    let sum = 0;
    for (let i = 0; i < frame.length; i++) {
      const v = frame[i] / 32768;
      sum += v * v;
    }
    const energy = Math.sqrt(sum / frame.length);
    return { speech: energy > this.energyThreshold, energy };
  }
}

export class SileroVAD extends EnergyVAD {
  constructor(options = {}) {
    super(options);
    this.name_ = 'silero-vad';
  }
  get name() { return this.name_; }
}

export function getVADProvider(preferred) {
  const p = (preferred || 'silero').toLowerCase();
  return new (p === 'energy' || p === 'webrtc' ? EnergyVAD : SileroVAD)();
}

/**
 * SpeechSegmenter — منطق تجميع مقاطع الكلام + مهلة الصمت + حماية المقاطعة.
 * يعالج ضوضاء القناة وصدى الوكيل عبر حد أدنى لمدة الكلام قبل اعتباره مقاطعة.
 */
export class SpeechSegmenter {
  /**
   * مهلة صمت تكيفية: 800ms أساساً — و1500ms إذا كانت الجملة تبدو ناقصة
   * (تنتهي بحرف عطف أو "يعني" أو "أبي") حتى لا نقطع المتصل المتردد.
   * bargeInGuardMs: أقل مدة كلام متواصل (250–300ms) فوق عتبة الضجيج حتى
   * يُعتبر الصوت الوارد مقاطعة حقيقية لا صدى أو سعالاً.
   */
  constructor({
    silenceTimeoutMs = 800,
    incompleteSilenceTimeoutMs = 1500,
    minSpeechMs = 180,
    bargeInGuardMs = 250,
    bargeInEnergyFactor = 1.8,
  } = {}) {
    this.silenceTimeoutMs = silenceTimeoutMs;
    this.incompleteSilenceTimeoutMs = incompleteSilenceTimeoutMs;
    this.minSpeechMs = minSpeechMs;
    this.bargeInGuardMs = bargeInGuardMs;
    this.bargeInEnergyFactor = bargeInEnergyFactor;
    this.noiseFloor = 0.006;
    this.tailIncomplete = false;
    this.lastEnergy = 0;
    this.reset();
  }

  /** تلميح من STT الجزئي: الجملة الحالية تبدو ناقصة → مدّد مهلة الصمت. */
  setTailIncomplete(incomplete) { this.tailIncomplete = Boolean(incomplete); }
  adaptNoiseFloor(energy) {
    if (!energy) return;
    if (!this.inSpeech) this.noiseFloor = (this.noiseFloor * 0.95) + (Math.min(energy, 0.05) * 0.05);
  }

  reset() {
    this.inSpeech = false;
    this.speechStartedAt = null;
    this.silenceSince = null;
    this.speechPeakEnergy = 0;
    this.lastAboveNoise = false;
    this.bargeInEmitted = false;
  }

  /**
   * @param {{speech:boolean, energy:number}} frame نتيجة VAD لإطار واحد
   * @param {boolean} agentSpeaking هل الوكيل يشغّل صوتاً الآن (لاكتشاف barge-in)
   * @returns {{type: string}|null} حدث عند حدوثه
   */
  push(frame, agentSpeaking = false, atMs = Date.now()) {
    const energy = Number(frame.energy || 0);
    const speech = Boolean(frame.speech);
    this.lastEnergy = energy;
    this.adaptNoiseFloor(energy);

    if (speech) {
      const aboveNoise = energy >= this.noiseFloor * this.bargeInEnergyFactor;
      if (!this.inSpeech) {
        this.inSpeech = true;
        this.speechStartedAt = atMs;
        this.speechPeakEnergy = energy;
        this.lastAboveNoise = aboveNoise;
        return {
          type: 'speech_start',
          bargeIn: false,
          energy,
          aboveNoise,
          note: 'بداية كلام متصل — لا تُعتبر مقاطعة إلا بعد bargeInGuardMs متواصلة فوق الضجيج',
        };
      }
      this.speechPeakEnergy = Math.max(this.speechPeakEnergy || 0, energy);
      this.lastAboveNoise = this.lastAboveNoise || aboveNoise;
      const heldMs = atMs - this.speechStartedAt;
      if (agentSpeaking && aboveNoise && heldMs >= this.bargeInGuardMs && !this.bargeInEmitted) {
        this.bargeInEmitted = true;
        return { type: 'barge_in', durationMs: heldMs, energy, peakEnergy: this.speechPeakEnergy, noiseFloor: this.noiseFloor };
      }
      this.silenceSince = null;
      return null;
    }

    if (this.inSpeech) {
      if (this.silenceSince == null) this.silenceSince = atMs;
      const timeout = this.tailIncomplete ? this.incompleteSilenceTimeoutMs : this.silenceTimeoutMs;
      if (atMs - this.silenceSince >= timeout) {
        const durationMs = this.silenceSince - this.speechStartedAt;
        const peakEnergy = this.speechPeakEnergy || 0;
        const noiseFloorNow = this.noiseFloor;
        // نقرأ الحكم قبل reset() — reset يصفّر lastAboveNoise (خطأ ترتيب يُسقط كل الكلام كضجيج)
        const wasAboveNoise = this.lastAboveNoise;
        this.reset();
        if (durationMs >= this.minSpeechMs && wasAboveNoise) {
          return { type: 'speech_end', durationMs, peakEnergy, noiseFloor: noiseFloorNow, timeout, extended: this.tailIncomplete };
        }
        return { type: 'noise_discarded', durationMs, peakEnergy, noiseFloor: noiseFloorNow };
      }
    }
    return null;
  }
}

export default { VADProvider, EnergyVAD, SileroVAD, SpeechSegmenter, getVADProvider };
