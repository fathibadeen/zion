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
    let sample = (mantissa << (exponent + 3)) + BIAS;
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

export default { decodeMulaw, resample, pcmToWav, ensureSttAudio };
