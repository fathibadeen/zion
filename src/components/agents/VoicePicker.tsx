import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Check, Loader2, Mic2, Play, Square, Volume2 } from 'lucide-react';
import { VOICES, VOICE_SAMPLE } from '../../lib/voices';
import { api } from '../../lib/api';
import { useOrg } from '../../contexts/OrgContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../ui';
import { cn } from '../../lib/utils';

interface VoicesStatus {
  voices: { id: string; label: string; gender: string; style: string; testable: boolean }[];
  default_voice: string;
  tts: { configured: boolean; status: string; name: string | null; model: string | null; key_masked: string | null; has_key: boolean; note: string };
  stt: { configured: boolean; status: string; name: string | null; model: string | null; key_masked: string | null; has_key: boolean; note: string };
  engine_mode: string;
}

/** صف حالة مزود واحد — تمييز صريح بين STT وTTS دون كشف المفاتيح */
function ProviderStatusRow({ title, conf, kind }: { title: string; conf: { configured: boolean; status: string; name: string | null; model: string | null; key_masked: string | null; has_key: boolean; note: string }; kind: 'tts' | 'stt' }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-2.5 rounded-xl border px-3.5 py-2.5', conf.configured ? 'border-brand-500/25 bg-brand-500/[0.06]' : 'border-amber-500/25 bg-amber-500/[0.05]')}>
      <span className={cn('flex h-7 w-7 items-center justify-center rounded-lg', kind === 'tts' ? 'bg-brand-500/15 text-brand-300' : 'bg-glow-500/15 text-glow-300')}>
        {kind === 'tts' ? <Volume2 className="h-4 w-4" /> : <Mic2 className="h-4 w-4" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-semibold text-text-main">
          {title}
          <span className="ms-2 font-mono text-[10px] font-normal text-text-secondary">{kind === 'tts' ? 'TTS — توليد الصوت' : 'STT — التعرف على الكلام'}</span>
        </p>
        <p className="mt-0.5 text-[11px] leading-5 text-text-muted">
          {conf.name ? `${conf.name} · ${conf.model || '—'}` : 'لا يوجد مزود'}
          {conf.key_masked ? <span className="ms-1.5 font-mono text-[10px] text-text-secondary" dir="ltr">({conf.key_masked})</span> : null}
          {' · '}
          <span className={conf.configured ? 'text-brand-300' : 'text-amber-300'}>{conf.configured ? `مهيّأ — ${conf.status}` : conf.has_key ? 'مفتاح بلا تفعيل' : 'بدون مفتاح'}</span>
        </p>
      </div>
      {conf.configured ? <span className="brand-dot" /> : <AlertTriangle className="h-4 w-4 text-amber-400" />}
    </div>
  );
}

export default function VoicePicker({ value, onChange }: { value: string; onChange: (voiceId: string) => void }) {
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<'provider' | 'browser' | null>(null);
  const { activeOrg } = useOrg();
  const { push } = useToast();

  const status = useQuery<VoicesStatus>({
    queryKey: ['voices-status', activeOrg?.id],
    queryFn: () => api<VoicesStatus>(`/api/voices?organization_id=${activeOrg?.id}`),
    enabled: Boolean(activeOrg),
  });

  const stopAudio = () => {
    const el = document.getElementById('sawti-voice-preview') as HTMLAudioElement | null;
    if (el) { el.pause(); el.remove(); }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setPreviewing(null);
    setPreviewMode(null);
  };

  const playProviderAudio = (base64: string, format: string) => {
    stopAudio();
    const audio = document.createElement('audio');
    audio.id = 'sawti-voice-preview';
    audio.src = `data:audio/${format === 'wav' ? 'wav' : 'mpeg'};base64,${base64}`;
    audio.onended = () => { setPreviewing(null); setPreviewMode(null); };
    audio.onerror = () => { setPreviewing(null); setPreviewMode(null); setPreviewError('تعذر تشغيل الصوت في المتصفح'); };
    audio.play().catch(() => { setPreviewing(null); setPreviewMode(null); setPreviewError('المتصفح منع التشغيل التلقائي — اضغط زر التشغيل مرة أخرى'); });
    setPreviewMode('provider');
  };

  const preview = async (voiceId: string) => {
    setPreviewError(null);
    if (previewing === voiceId) { stopAudio(); return; }
    setPreviewing(voiceId);
    const conf = status.data?.tts;

    if (conf?.configured) {
      // المعاينة عبر مزود توليد الصوت المهيّأ فعلياً (المفتاح يبقى في الخادم)
      try {
        const result = await api<{ audio_base64: string; format: string; provider: string; message: string }>('/api/voices', {
          method: 'POST',
          body: { organization_id: activeOrg?.id, text: VOICE_SAMPLE, voice_id: voiceId },
        });
        playProviderAudio(result.audio_base64, result.format);
        return;
      } catch (err) {
        setPreviewError(err instanceof Error ? err.message : 'تعذر توليد المعاينة من المزود');
        setPreviewing(null);
        return;
      }
    }

    // لا يوجد مفتاح TTS مهيّأ — توضيح صريح مع بدائل واضحة (بدون كتم صامت)
    setPreviewing(null);
    setPreviewError(
      'لا يوجد مفتاح لمزود توليد الصوت (TTS) مهيّأ بعد — المعاينة الحقيقية تحتاج إضافته من لوحة الإدارة ← مزودو AI (فئة TTS). ملاحظة: مفتاح التعرف على الكلام (STT) لا يُستخدم لتوليد الصوت.'
    );
  };

  const conf = status.data;

  return (
    <div className="space-y-3">
      {/* حالة المزودين — تمييز STT عن TTS */}
      <Card className="space-y-2.5 p-4">
        {status.isLoading ? (
          <div className="flex items-center gap-2 text-[12px] text-text-secondary"><Loader2 className="h-4 w-4 animate-spin" />جارٍ التحقق من المزودين المهيّئين…</div>
        ) : status.isError ? (
          <div className="flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/[0.05] px-3.5 py-2.5 text-[11.5px] leading-6 text-red-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            تعذر التحقق من حالة المزودين — {(status.error as Error)?.message || 'تحقق من الاتصال'}
          </div>
        ) : conf ? (
          <>
            <ProviderStatusRow title="مزود توليد الصوت (الأصوات)" conf={conf.tts} kind="tts" />
            <ProviderStatusRow title="مزود التعرف على الكلام (المحادثة)" conf={conf.stt} kind="stt" />
            <p className="text-[10.5px] leading-5 text-text-secondary">
              {conf.tts.note} · المفاتيح مشفّرة AES-256 في الخادم وتُعرض مقنّنة فقط ولا تُعاد للمتصفح.
            </p>
          </>
        ) : null}
      </Card>

      {previewError && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3 text-[12px] leading-6 text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {previewError}
        </div>
      )}

      {/* الأصوات */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {VOICES.map((voice) => {
          const selected = value === voice.id;
          const testable = conf?.tts?.configured;
          return (
            <Card
              key={voice.id}
              onClick={() => onChange(voice.id)}
              className={cn(
                'relative cursor-pointer p-4 transition-all duration-200',
                selected
                  ? 'border-brand-500/50 bg-brand-500/[0.07] shadow-[0_0_0_1px_rgba(16,185,129,0.25)]'
                  : 'hover:border-line-strong hover:bg-ink-800/70'
              )}
            >
              {selected && (
                <span className="absolute end-3 top-3 flex h-5 w-5 items-center justify-center rounded-full bg-brand-500 text-ink-950">
                  <Check className="h-3.5 w-3.5" strokeWidth={3} />
                </span>
              )}
              <div className="flex items-center gap-3">
                <div
                  className={cn(
                    'flex h-10 w-10 items-center justify-center rounded-full border text-[13px] font-bold',
                    voice.gender === 'male'
                      ? 'border-brand-500/30 bg-brand-500/10 text-brand-300'
                      : 'border-glow-500/30 bg-glow-500/10 text-glow-300'
                  )}
                >
                  {voice.label.slice(0, 2)}
                </div>
                <div>
                  <p className="text-[14px] font-semibold text-text-main">{voice.label}</p>
                  <p className="text-[11px] text-text-secondary">{voice.style}</p>
                </div>
              </div>
              <div className="mt-3 flex items-center justify-between">
                <div className="flex gap-1.5">
                  <span className="rounded-full border border-line px-2 py-0.5 text-[10.5px] text-text-muted">{voice.gender === 'male' ? 'رجالي' : 'نسائي'}</span>
                  {voice.isDefault && <span className="rounded-full border border-brand-500/30 bg-brand-500/10 px-2 py-0.5 text-[10.5px] text-brand-300">الافتراضي</span>}
                  {testable === false && <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] text-amber-300">بحاجة لمفتاح TTS</span>}
                </div>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); preview(voice.id); }}
                  disabled={previewing === voice.id && !previewMode}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition',
                    testable
                      ? 'border-brand-500/40 text-brand-300 hover:bg-brand-500/10'
                      : 'border-white/10 text-text-main hover:border-line-strong'
                  )}
                >
                  {previewing === voice.id && !previewMode ? (
                    <><Loader2 className="h-3 w-3 animate-spin" /> جارٍ التوليد…</>
                  ) : previewing === voice.id ? (
                    <><Square className="h-3 w-3" /> إيقاف</>
                  ) : (
                    <><Play className="h-3 w-3" /> معاينة</>
                  )}
                </button>
              </div>
            </Card>
          );
        })}
      </div>

      <p className="rounded-xl border border-line/60 bg-secondary/40 p-3 text-[11.5px] leading-6 text-text-secondary">
        الأصوات الستة من نموذج <span className="text-text-main">canopylabs/orpheus-arabic-saudi</span> لدى Groq Orpheus.
        {conf?.tts?.configured
          ? ' المعاينة تعمل الآن عبر المزود المهيّأ فعلياً بمفتاحه المشفّر — التشغيل الإنتاجي على مستوى الجملة (≤200 حرف).'
          : ' عند تهيئة مفتاح TTS من لوحة الإدارة تصبح المعاينة حقيقية عبر المزود مباشرة.'}
        {!('speechSynthesis' in window) ? ' متصفحك لا يدعم المعاينة الاحتياطية.' : ''}
      </p>
    </div>
  );
}
