/**
 * turnStream — قارئ NDJSON لمسار الدورة الصوتية `/api/engine/stream`.
 *
 * مشترك بين لوحة المكالمة وشاشة الاختبار: عقد واحد، ومقاطعة واحدة (AbortSignal
 * يُغلق المقبس فيُلغي الخادم التوليد فوراً). لا يخزّن شيئاً ولا يعرف الحالة.
 */

export interface TurnAudioEvent {
  text: string;
  audioBase64: string | null;
  format: string | null;
  sampleRate: number | null;
  firstAudioMs: number | null;
  generationId: string | null;
}

export interface TurnStreamHandlers {
  onSession?: (realtimeSessionId: string | null, state: string | null) => void;
  onAudio?: (audio: TurnAudioEvent) => void;
  onDone?: (reply: string) => void;
  onInterrupted?: () => void;
  onState?: (state: string) => void;
  onEchoIgnored?: () => void;
}

export interface TurnStreamRequest {
  url: string;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
  signal?: AbortSignal;
}

/**
 * يستهلك الدورة المتدفقة. يعيد `unsupported` إذا كان المسار غير منشور (404/405)
 * كي يتحول المستدعي لخطة بديلة بدل اعتبارها خطأً.
 */
export async function streamTurn(
  req: TurnStreamRequest,
  handlers: TurnStreamHandlers
): Promise<'streamed' | 'unsupported'> {
  const res = await fetch(req.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(req.headers || {}) },
    signal: req.signal,
    body: JSON.stringify(req.body),
  });
  if (res.status === 404 || res.status === 405) return 'unsupported';
  if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const handle = (line: string) => {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (event.type) {
      case 'session':
        handlers.onSession?.(
          event.realtime_session_id ? String(event.realtime_session_id) : null,
          event.state ? String(event.state) : null
        );
        break;
      case 'audio':
        handlers.onAudio?.({
          text: String(event.text || ''),
          audioBase64: event.audio_base64 ? String(event.audio_base64) : null,
          format: event.format ? String(event.format) : null,
          sampleRate: event.sample_rate ? Number(event.sample_rate) : null,
          firstAudioMs: event.first_audio_ms != null ? Number(event.first_audio_ms) : null,
          generationId: event.generation_id ? String(event.generation_id) : null,
        });
        break;
      case 'done':
        handlers.onDone?.(String(event.reply || ''));
        break;
      case 'interrupted':
        handlers.onInterrupted?.();
        break;
      case 'state':
        handlers.onState?.(String(event.state || ''));
        break;
      case 'echo_ignored':
        handlers.onEchoIgnored?.();
        break;
      default:
        break;
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (line) handle(line);
    }
  }
  if (buffer.trim()) handle(buffer.trim());
  return 'streamed';
}
