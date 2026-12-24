/**
 * @livekit/rtc-node is a native Node addon and cannot run in a Cloudflare Worker.
 * The LiveKit voice agent (a long-lived process) is not available here.
 * Import-time values are stubs; constructing one throws a clear error.
 */
class Unavailable {
  constructor() {
    throw new Error('وكيل LiveKit الصوتي يحتاج خادماً دائماً ولا يعمل داخل عامل الموقع');
  }
}

export const Room = Unavailable;
export const AudioStream = Unavailable;
export const AudioSource = Unavailable;
export const LocalAudioTrack = Unavailable;
export const AudioFrame = Unavailable;
export const RoomEvent = Object.freeze({});
export const TrackKind = Object.freeze({});
export const TrackSource = Object.freeze({});

export default { Room, RoomEvent, TrackKind, TrackSource, AudioStream, AudioSource, LocalAudioTrack, AudioFrame };
