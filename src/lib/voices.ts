/**
 * الأصوات الستة لـ Groq Orpheus Arabic Saudi (canopylabs/orpheus-arabic-saudi).
 * pitch/rate تستخدم فقط في معاينة المتصفح — الصوت الإنتاجي من Groq.
 */
export interface SawtiVoice {
  id: string;
  label: string;
  gender: 'male' | 'female';
  style: string;
  pitch: number;
  rate: number;
  isDefault?: boolean;
}

export const VOICES: SawtiVoice[] = [
  { id: 'abdullah', label: 'عبدالله', gender: 'male', style: 'رسمي ومطمئن — الافتراضي', pitch: 0.95, rate: 0.97, isDefault: true },
  { id: 'fahad', label: 'فهد', gender: 'male', style: 'ودود وحيوي', pitch: 1.04, rate: 1.02 },
  { id: 'sultan', label: 'سلطان', gender: 'male', style: 'عميق وهادئ', pitch: 0.82, rate: 0.93 },
  { id: 'lulwa', label: 'لولوة', gender: 'female', style: 'لطيفة واحترافية', pitch: 1.2, rate: 1.0 },
  { id: 'noura', label: 'نورة', gender: 'female', style: 'مرحّبة وواضحة', pitch: 1.3, rate: 1.03 },
  { id: 'aisha', label: 'عائشة', gender: 'female', style: 'شبابية وسريعة', pitch: 1.42, rate: 1.07 },
];

export const DEFAULT_VOICE_ID = 'abdullah';

export function voiceById(id: string | null | undefined): SawtiVoice {
  return VOICES.find((v) => v.id === id) || VOICES[0];
}

export function voiceLabel(id: string | null | undefined): string {
  return voiceById(id).label;
}

export const VOICE_SAMPLE = 'هلا وغلا فيك، أنا وكيلك الصوتي من صوتي. كيف أقدر خدمك اليوم؟';
