import { voiceById } from './voices';

export const speechSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

let voicesCache: SpeechSynthesisVoice[] = [];

function loadVoices(): SpeechSynthesisVoice[] {
  if (!speechSupported) return [];
  voicesCache = window.speechSynthesis.getVoices();
  return voicesCache;
}

if (speechSupported) {
  loadVoices();
  window.speechSynthesis.onvoiceschanged = () => loadVoices();
}

export function pickArabicVoice(): SpeechSynthesisVoice | null {
  const voices = voicesCache.length ? voicesCache : loadVoices();
  if (!voices.length) return null;
  return (
    voices.find((v) => v.lang === 'ar-SA') ||
    voices.find((v) => v.lang && v.lang.startsWith('ar')) ||
    null
  );
}

export interface SpeakOptions {
  voiceId?: string;
  onEnd?: () => void;
  onStart?: () => void;
  rate?: number;
}

/** تشغيل معاينة عربية في المتصفح — يستخدم نفس هوية الصوت (pitch/rate) للتمييز. */
export function speakArabic(text: string, options: SpeakOptions = {}): void {
  if (!speechSupported || !text) return;
  window.speechSynthesis.cancel();
  const profile = voiceById(options.voiceId);
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = pickArabicVoice();
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang;
  } else {
    utterance.lang = 'ar-SA';
  }
  utterance.pitch = profile.pitch;
  utterance.rate = options.rate ?? profile.rate;
  utterance.volume = 1;
  utterance.onstart = () => options.onStart?.();
  utterance.onend = () => options.onEnd?.();
  utterance.onerror = () => options.onEnd?.();
  window.speechSynthesis.speak(utterance);
}

export function stopSpeaking(): void {
  if (speechSupported) window.speechSynthesis.cancel();
}

export function speaking(): boolean {
  return speechSupported && window.speechSynthesis.speaking;
}
