import { Room, RoomEvent, Track, type RemoteTrack } from 'livekit-client';
import { authHeaders } from './api';

export interface LiveKitCallOptions {
  apiBase?: string;
  roomName: string;
  identity: string;
  organizationId: string;
  onState?: (state: string) => void;
  onError?: (msg: string) => void;
}

export class LiveKitCall {
  private room: Room | null = null;
  private opts: LiveKitCallOptions;

  constructor(opts: LiveKitCallOptions) { this.opts = opts; }

  async connect(): Promise<void> {
    const apiBase = this.opts.apiBase || '';
    // الرمز يتطلب جلسة عضوية في الشركة — الغرفة مقيدة باسمها لهذه الشركة فقط
    const res = await fetch(`${apiBase}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
      body: JSON.stringify({
        roomName: this.opts.roomName,
        identity: this.opts.identity,
        organization_id: this.opts.organizationId,
        canPublish: true,
        canSubscribe: true,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'تعذر الحصول على رمز LiveKit');

    this.room = new Room({ adaptiveStream: true, dynacast: true });
    this.room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio) {
        const el = track.attach();
        el.autoplay = true;
        el.volume = 1;
        document.body.appendChild(el);
        void el.play().catch((e) => console.warn('audio play failed', e));
      }
    });
    this.room.on(RoomEvent.Disconnected, () => { this.opts.onState?.('disconnected'); });

    await this.room.connect(data.url, data.token);
    await this.room.localParticipant.setMicrophoneEnabled(true);
    this.opts.onState?.('connected');
  }

  async disconnect(): Promise<void> {
    try { await this.room?.disconnect(); } catch { /* ok */ }
    this.room = null;
  }

  get isConnected(): boolean { return Boolean(this.room && this.room.state === 'connected'); }
}
