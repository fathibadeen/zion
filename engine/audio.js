/**
 * معالجة الصوت — تحويل codec القادم من Asterisk (G.711 µ-law 8kHz)
 * إلى WAV أحادي القناة 16kHz جاهز لواجهة STT (Groq Whisper).
 */
const MULAW_TABLE = new Int16Array(256);
(function buildTable() {
  const BIAS = 0x84;
  const CLIP = 32635;
  for (let i = 0; i < 256; i++) {
    let u = ~i;
    const sign = u & 0x80;
    let exponent = (u >> 4) & 0x07;
    let mantissa = u & 0x0f;
    // المعادلة المعيارية G.711: ((mantissa<<3)+BIAS)<<exponent − BIAS
    // الصيغة القديمة (mantissa<<(exponent+3))+BIAS كانت تُسقط حدّ BIAS المضروب
    // في الأسّ، فتعود العينة 5000 بالك إلى 1156 — تشويه كبير يضرّ دقة STT.
    let sample = (((mantissa << 3) + BIAS) << exponent) - BIAS;
    if (sample > CLIP) sample = CLIP;
    if (sign) sample = -sample;
    MULAW_TABLE[i] = sample;
  }
})();

export function decodeMulaw(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const out = new Int16Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = MULAW_TABLE[bytes[i]];
  return out;
}

/** إعادة أخذ العينات بالاستيفاء الخطي. */
export function resample(pcm, fromRate, toRate) {
  if (fromRate === toRate) return pcm;
  const ratio = toRate / fromRate;
  const outLength = Math.floor(pcm.length * ratio);
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i / ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = pcm[idx] || 0;
    const b = pcm[idx + 1] || a;
    out[i] = Math.round(a + (b - a) * frac);
  }
  return out;
}

export function pcmToWav(pcm, sampleRate = 16000, channels = 1) {
  const bitsPerSample = 16;
  const dataSize = pcm.length * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * bitsPerSample / 8, 28);
  buffer.writeUInt16LE(channels * bitsPerSample / 8, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < pcm.length; i++) buffer.writeInt16LE(pcm[i], 44 + i * 2);
  return buffer;
}

/**
 * تشفير PCM16 إلى G.711 µ-law — عكس decodeMulaw، مطلوب لإرسال صوت الوكيل
 * إلى قناة هاتف 8kHz.
 */
export function encodeMulaw(pcm) {
  const sample = pcm instanceof Int16Array ? pcm : new Int16Array(pcm);
  const out = Buffer.alloc(sample.length);
  const BIAS = 0x84;
  const CLIP = 32635;
  for (let i = 0; i < sample.length; i++) {
    let value = sample[i];
    let sign = 0;
    if (value < 0) { value = -value; sign = 0x80; }
    if (value > CLIP) value = CLIP;
    value += BIAS;
    let exponent = 7;
    for (let mask = 0x4000; exponent > 0 && (value & mask) === 0; mask >>= 1) exponent -= 1;
    const mantissa = (value >> (exponent + 3)) & 0x0f;
    out[i] = (~(sign | (exponent << 4) | mantissa)) & 0xff;
  }
  return out;
}

/** يقبل WAV أو PCM16 خاماً ويعيد Int16Array (مع تجاهل ترويسة WAV إن وُجدت). */
export function pcm16From(audio, { sampleRate = 16000 } = {}) {
  const buf = Buffer.isBuffer(audio) ? audio : Buffer.from(audio);
  const wav = decodeWav(buf);
  if (wav) return wav.pcm;
  const pcm = new Int16Array(Math.floor(buf.length / 2));
  for (let i = 0; i < pcm.length; i++) pcm[i] = buf.readInt16LE(i * 2);
  return pcm;
}

/** فك ترويسة WAV (PCM) — يعيد {pcm, sampleRate, channels} أو null إن لم تكن WAV. */
export function decodeWav(buffer) {
  if (!buffer || buffer.length < 44) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
  let offset = 12;
  let sampleRate = 0;
  let channels = 1;
  let bits = 16;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      channels = buffer.readUInt16LE(body + 2) || 1;
      sampleRate = buffer.readUInt32LE(body + 4) || 0;
      bits = buffer.readUInt16LE(body + 14) || 16;
    } else if (id === 'data') {
      dataStart = body;
      dataSize = Math.min(size, buffer.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (dataStart < 0 || bits !== 16) return null;
  const count = Math.floor(dataSize / 2);
  const pcm = new Int16Array(count);
  for (let i = 0; i < count; i++) pcm[i] = buffer.readInt16LE(dataStart + i * 2);
  return { pcm, sampleRate, channels };
}

/**
 * تجهيز الصوت الوارد من قناة الهاتف لواجهة STT.
 * @param {Buffer} buffer صوت خام (µ-law 8kHz افتراضياً من External Media)
 */
export function ensureSttAudio(buffer, { inputFormat = 'mulaw', inputRate = 8000 } = {}) {
  let pcm;
  if (inputFormat === 'mulaw' || inputFormat === 'pcma' || inputFormat === 'g711a') {
    pcm = decodeMulaw(buffer);
  } else {
    const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    pcm = new Int16Array(bytes.length / 2);
    for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readInt16LE(i * 2);
  }
  const resampled = resample(pcm, inputRate, 16000);
  return { wav: pcmToWav(resampled, 16000, 1), sampleRate: 16000, channels: 1, durationSeconds: pcm.length / inputRate };
}

export default { decodeMulaw, encodeMulaw, decodeWav, pcm16From, resample, pcmToWav, ensureSttAudio };
