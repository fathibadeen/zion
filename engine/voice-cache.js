/**
 * VoiceCache — كاش صوتي دائم للعبارات المتكررة (الترحيب، «أبشر»، «ثانية واحدة»).
 *
 * لماذا: مع Orpheus (بلا بث) أول مقطع هو أغلى ما في المكالمة (350–600ms).
 * إذا كان الترحيب والعبارات الثابتة مخزّنة مسبقاً فإن أول صوت يصبح 0ms.
 *
 * التصميم:
 *  - طابقان: ذاكرة (سريع، محدود) ثم قرص (يبقى بعد إعادة التشغيل).
 *  - المفتاح = sha1(نص + صوت + سرعة + نموذج + معدل العينة) — لا يصطدم بين الأصوات.
 *  - الكتابة على القرص **لا تُنتظَر** في مسار المكالمة (fire-and-forget) كي لا تضيف زمناً.
 *  - تعطيل كامل بمتغيّر البيئة VOICE_CACHE=off (مفيد في بيئات بلا قرص دائم).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_MAX_MEMORY = 300;

export class VoiceCache {
  /**
   * @param {{dir?: string, maxMemory?: number, enabled?: boolean}} options
   */
  constructor({ dir, maxMemory = DEFAULT_MAX_MEMORY, enabled } = {}) {
    this.dir = dir || process.env.VOICE_CACHE_DIR || path.join(process.cwd(), '.cache', 'voice');
    this.maxMemory = Math.max(1, Number(maxMemory) || DEFAULT_MAX_MEMORY);
    this.enabled = enabled == null ? process.env.VOICE_CACHE !== 'off' : Boolean(enabled);
    /** @type {Map<string, Buffer>} */
    this.memory = new Map();
    this.hits = 0;
    this.misses = 0;
    this.writes = 0;
  }

  /** مفتاح ثابت عبر العمليات — أي خادم يجد نفس الملف. */
  static key({ text, voice = '', speed = 1, model = '', sampleRate = 0 } = {}) {
    const payload = [String(text || '').trim(), voice, String(speed), model, String(sampleRate)].join('|');
    return crypto.createHash('sha1').update(payload).digest('hex');
  }

  /** @returns {Buffer|null} */
  get(key) {
    if (!this.enabled || !key) return null;
    const memoryHit = this.memory.get(key);
    if (memoryHit) {
      this.hits += 1;
      return memoryHit;
    }
    const file = this._file(key);
    try {
      const buffer = fs.readFileSync(file);
      if (buffer && buffer.length) {
        this._remember(key, buffer);
        this.hits += 1;
        return buffer;
      }
    } catch {
      /* لا يوجد على القرص */
    }
    this.misses += 1;
    return null;
  }

  /** يخزّن الصوت؛ لا يُنتظر القرص. */
  set(key, buffer) {
    if (!this.enabled || !key || !buffer || !buffer.length) return false;
    this._remember(key, buffer);
    const file = this._file(key);
    fs.promises.mkdir(this.dir, { recursive: true })
      .then(() => fs.promises.writeFile(file, buffer))
      .then(() => { this.writes += 1; })
      .catch(() => { /* عدّاد بلا مساحة/صلاحيات — الكاش تحسين لا شرط */ });
    return true;
  }

  has(key) {
    return Boolean(this.enabled && key && (this.memory.has(key) || fs.existsSync(this._file(key))));
  }

  stats() {
    return { hits: this.hits, misses: this.misses, writes: this.writes, memory_entries: this.memory.size, dir: this.dir, enabled: this.enabled };
  }

  clear() {
    this.memory.clear();
    try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch { /* ok */ }
  }

  _file(key) {
    return path.join(this.dir, `${key}.audio`);
  }

  _remember(key, buffer) {
    if (this.memory.size >= this.maxMemory) {
      const oldest = this.memory.keys().next().value;
      if (oldest) this.memory.delete(oldest);
    }
    this.memory.set(key, buffer);
  }
}

/** نسخة مشتركة لعملية الخادم الواحدة. */
export const voiceCache = new VoiceCache();

export default { VoiceCache, voiceCache };
