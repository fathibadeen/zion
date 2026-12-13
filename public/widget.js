/* ============================================================
   SAWTI — Website Call Widget (v4: UI/UX & Performance Recovery)
   هوية Zion · طابع سعودي · مستوى منصات الاتصالات العالمية
   ------------------------------------------------------------
   • تجربة مكالمة هاتفية حقيقية: Connecting → Connected → أزرار موحدة
   • ميكروفون مستمر (لا Push-to-Talk) + كتم + إنهاء — كلها في شريط واحد
   • حماية من الجلسات المزدوجة + إدارة MediaTracks + cleanup كامل
   • إعادة اتصال عند الفشل + مؤقت حي + حالات كتابة/استماع/تفكير
   • يعمل عبر نفس محرك المنصة (/api/widget/public) — لا تغيير في APIs
   ============================================================ */
(function () {
  'use strict';

  var script = document.currentScript || (function () { var s = document.getElementsByTagName('script'); return s[s.length - 1]; })();
  // التوكن من data-token (التضمين) أو ?token= (الرابط المباشر القابل للمشاركة)
  var __urlToken = new URLSearchParams(window.location.search).get('token');
  var token = __urlToken || (script && script.getAttribute('data-token'));
  if (!token) { console.error('[sawti-widget] data-token أو ?token= مطلوب'); return; }

  var BASE = (script.src || '').replace(/\/widget\.js.*$/, '') || '';
  var strings = {
    title: 'مكالمة زيونة', connecting: 'جارٍ الاتصال…', connected: 'متصل',
    listening: 'أستمع إليك…', thinking: 'يفكر في رد…', speaking: 'يتحدث…',
    ready: 'اضغط للاتصال', end: 'إنهاء', ended: 'انتهت المكالمة',
    mute: 'كتم', unmute: 'إلغاء الكتم', close: 'إغلاق',
    welcome: 'مرحباً! أنا وكيلك الزيون — تحدث مباشرة.',
    error: 'تعذر الاتصال', retry: 'إعادة المحاولة',
    locked: 'المتصفح منع الميكروفون — اسمح بالوصول',
    offline: 'انقطع الاتصال — أعد المحاولة',
  };

  /* ================= حالة موحدة (single source of truth) ================= */
  var state = {
    callId: null, phase: 'closed', busy: false, speaking: false, muted: false, ended: false,
    audioEl: null, mediaStream: null, recognition: null, recognitionActive: false,
    startedAt: 0, timerId: null, reconnectAttempts: 0,
    _playCtx: null, _rtSession: null,
    // حماية الصدى: وقت انتهاء نطق الوكيل + آخر ما نطقه (لمقارنة النص الوارد)
    lastAgentSpeechEnd: 0, lastAgentText: '',
    // تعرّف الكلام: متصفح (Web Speech) أو خادم (Deepgram متدفق ثم Groq Whisper)
    sttMode: 'browser', _capture: null, _captureLastVoice: 0,
    sttAvailable: false, sttStreaming: false, _sttStream: null,
    // مكالمة LiveKit WebRTC (المسار الافتراضي): الغرفة نفسها تنقل الصوت
    live: false, liveRoom: null, lkRoom: null, lkAudio: [],
  };

  /* نافذة صمت بعد نطق الوكيل قبل إعادة فتح الميكروفون — تمنع تفسير ذيل صوته
     من السماعة (صدى/ارتداد) كلاماً للمتصل */
  /* 350ms (كانت 1000): إلغاء الصدى مفعّل في المتصفح + طبقة نصية على الخادم،
     فالثانية الكاملة كانت صمتاً ميتاً بعد كل رد. */
  var ECHO_GUARD_MS = 350;
  /* 120ms بعد «نهاية الدور» الحقيقية (UtteranceEnd = صمت ~1s منذ آخر كلمة).
     speech_final وحده لا يُنهي الدور: قد يكون فاصلاً داخل الجملة. */
  var STREAM_END_GRACE_MS = 120;
  var STREAM_END_GRACE_INCOMPLETE_MS = 250;
  /* كل الصوت يُرسل للخادم بـ16kHz: ثلث الحجم، ونفس دقة Deepgram الداخلية. */
  var CAPTURE_RATE = 16000;

  /* ================= مشغل صوت مدرج بلا فواصل (Web Audio) =================
     كل مقطع يُجدوَل على ساعة الصوت عند نهاية سابقه مباشرة — لا انتظار لحدث
     ended ثم إعادة فك ترميز (فواصل الاستماع المزعجة في النسخة السابقة). */
  var player = {
    nextAt: 0, sources: [],
    ctx: function () {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!state._playCtx) { try { state._playCtx = new AC(); } catch (e) { return null; } }
      if (state._playCtx.state === 'suspended') { try { state._playCtx.resume(); } catch (e) {} }
      return state._playCtx;
    },
    /* PCM16 خام (من الخادم) → AudioBuffer بلا فك ترميز WAV ولا حاوية */
    _pcm16Buffer: function (ctx, base64, sampleRate) {
      var bin = atob(base64);
      var count = Math.floor(bin.length / 2);
      if (!count) return null;
      var buf = ctx.createBuffer(1, count, sampleRate || 24000);
      var ch = buf.getChannelData(0);
      for (var j = 0; j < count; j++) {
        var v = (bin.charCodeAt(j * 2 + 1) << 8) | bin.charCodeAt(j * 2);
        if (v >= 0x8000) v -= 0x10000;
        ch[j] = v / 32768;
      }
      return buf;
    },
    /* جدولة متصلة على ساعة الصوت: المقطع يبدأ عند نهاية سابقه تماماً */
    _schedule: function (ctx, audioBuf) {
      var self = this;
      var src = ctx.createBufferSource();
      src.buffer = audioBuf;
      // تدرّج 8ms في البداية والنهاية: يمنع النقرات وقطع الصوت بين المقاطع
      var gain = ctx.createGain();
      var at = Math.max(ctx.currentTime + 0.03, self.nextAt);
      var dur = audioBuf.duration;
      var fade = Math.min(0.008, dur / 8);
      try {
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(1, at + fade);
        gain.gain.setValueAtTime(1, Math.max(at + fade, at + dur - fade));
        gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      } catch (e) { /* بيئة قديمة */ }
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(at);
      self.nextAt = at + dur;
      self.sources.push(src);
      return new Promise(function (resolve) {
        src.onended = function () {
          self.sources = self.sources.filter(function (s) { return s !== src; });
          resolve();
        };
      });
    },
    push: function (base64, format, sampleRate) {
      var ctx = this.ctx();
      if (!ctx || !base64) return Promise.resolve();
      if (format === 'pcm16') {
        try {
          var pcmBuf = this._pcm16Buffer(ctx, base64, sampleRate);
          if (pcmBuf) return this._schedule(ctx, pcmBuf);
        } catch (e) { /* نعود لمسار WAV */ }
      }
      var bin = atob(base64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var self = this;
      return new Promise(function (resolve) {
        try {
          ctx.decodeAudioData(bytes.buffer, function (audioBuf) {
            self._schedule(ctx, audioBuf).then(resolve, resolve);
          }, function () { resolve(); });
        } catch (e) { resolve(); }
      });
    },
    stop: function () {
      this.sources.forEach(function (s) { try { s.onended = null; s.stop(); } catch (e) {} });
      this.sources = [];
      this.nextAt = 0;
    },
    waitIdle: function () {
      var ctx = state._playCtx;
      if (!ctx) return Promise.resolve();
      var remain = this.nextAt - ctx.currentTime;
      if (remain <= 0.03 && !this.sources.length) return Promise.resolve();
      return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, remain * 1000) + 60); });
    },
    /* هل يوجد صوت مجدول أو يُشغَّل الآن؟ — أساس حجب الميكروفون */
    isActive: function () {
      var ctx = state._playCtx;
      if (!ctx) return false;
      return this.sources.length > 0 || this.nextAt - ctx.currentTime > 0.05;
    },
  };

  /* ================= فلترة الصدى (نص + زمن) ================= */
  var AR_DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
  function normalizeArabic(text) {
    return String(text || '').toLowerCase()
      .replace(AR_DIACRITICS, '')
      .replace(/[إأآٱا]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
      .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  }
  /* أي كلام وارد أثناء نطق الوكيل أو قبل انتهاء نافذة الصمت = صدى يُهمل */
  function echoGuardActive() {
    if (state.agentSpeaking) return true;
    if (Date.now() - (state.lastAgentSpeechEnd || 0) < ECHO_GUARD_MS) return true;
    return player.isActive();
  }
  /* كلام المتصل يشبه آخر رد للوكيل → صدى (حتى لو لم يُكتشف زمنيًا) */
  function isEchoText(text) {
    var caller = normalizeArabic(text);
    if (!caller) return false;
    var spoken = normalizeArabic(state.lastAgentText);
    if (!spoken) return false;
    if (caller.length >= 12 && spoken.indexOf(caller) >= 0) return true;
    var ct = caller.split(' ');
    if (ct.length < 4) return false;
    var left = {}, right = {}, i, shared = 0;
    for (i = 0; i < ct.length; i++) left[ct[i]] = 1;
    var at = spoken.split(' ');
    for (i = 0; i < at.length; i++) right[at[i]] = 1;
    var ln = Object.keys(left).length, rn = Object.keys(right).length;
    for (var k in left) if (right[k]) shared++;
    return shared / Math.max(1, ln + rn - shared) >= 0.78;
  }

  /* ================= CSS — مضغوط ومتوازن ================= */
  var css = document.createElement('style');
  css.textContent = [
    '.sw{position:fixed;bottom:16px;left:16px;z-index:2147483000;font-family:"IBM Plex Sans Arabic",system-ui,sans-serif;direction:rtl;--bg:#0C1220;--sf:#141F35;--sf2:#18253F;--ln:#24334F;--tx:#EEF2FA;--tx2:#B4C2D8;--pr:#2ED3A5;--ac:#38C9E8;--ok:#2ED3A5;--wn:#E0B45C;--dg:#E07C7C}',
    '.sw *{box-sizing:border-box;margin:0;padding:0}',
    // زر التشغيل
    '.sw-btn{width:54px;height:54px;border-radius:50%;background:linear-gradient(135deg,var(--pr),var(--ac));border:none;cursor:pointer;box-shadow:0 6px 16px rgba(46,211,165,.35);display:flex;align-items:center;justify-content:center;transition:transform .18s,box-shadow .18s}',
    '.sw-btn:hover{transform:scale(1.05);box-shadow:0 8px 22px rgba(46,211,165,.45)}',
    '.sw-btn svg{width:22px;height:22px;fill:#06121F}',
    '.sw-btn.on{animation:swpulse 1.8s infinite}',
    '@keyframes swpulse{0%,100%{box-shadow:0 0 0 0 rgba(46,211,165,.4)}50%{box-shadow:0 0 0 12px rgba(46,211,165,0)}}',
    // اللوحة
    '.sw-panel{position:absolute;bottom:66px;left:0;width:min(360px,calc(100vw - 24px));background:var(--sf);border:1px solid var(--ln);border-radius:16px;box-shadow:0 14px 40px rgba(0,0,0,.4);overflow:hidden;opacity:0;transform:translateY(10px) scale(.98);transition:opacity .2s,transform .2s;pointer-events:none;display:flex;flex-direction:column;max-height:min(520px,calc(100vh - 100px))}',
    '.sw-panel.open{opacity:1;transform:none;pointer-events:auto}',
    // الرأس — هوية الوكيل
    '.sw-head{position:relative;display:flex;align-items:center;gap:10px;padding:12px 38px 12px 14px;background:var(--sf2);border-bottom:1px solid var(--ln);min-height:60px}',
    '.sw-close{position:absolute;top:8px;inset-inline-start:8px;width:24px;height:24px;border-radius:7px;border:none;background:transparent;color:var(--tx2);cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s,color .15s}',
    '.sw-close:hover{background:var(--ln);color:var(--tx)}',
    '.sw-close svg{width:13px;height:13px}',
    '.sw-av .sw-dot{position:absolute;bottom:-1px;inset-inline-end:-1px;width:9px;height:9px;border:2px solid var(--sf2);border-radius:50%;background:var(--tx2);transition:background .2s}',
    '.sw-av .sw-dot.on{background:var(--ok);animation:swblink 1.8s infinite}',
    '@keyframes swblink{50%{opacity:.4}}',
    '.sw-name{color:var(--tx);font-size:13px;font-weight:600;line-height:1.2}',
    '.sw-sub{color:var(--tx2);font-size:10px;line-height:1.3}',
    // منطقة المكالمة (تظهر عند الاتصال)
    '.sw-call{display:none;flex-direction:column;align-items:center;padding:14px 16px 10px;background:linear-gradient(180deg,rgba(46,211,165,.04),transparent);border-bottom:1px solid var(--ln)}',
    '.sw-call.on{display:flex}',
    '.sw-timer{font-family:"IBM Plex Mono",monospace;font-size:20px;font-weight:600;color:var(--tx);letter-spacing:1px;line-height:1;margin:2px 0}',
    '.sw-phase{color:var(--pr);font-size:10.5px;font-weight:500;line-height:1.4}',
    '.sw-wave{display:flex;align-items:center;justify-content:center;gap:2px;height:28px;margin-top:8px}',
    '.sw-wave span{width:2px;height:4px;border-radius:1px;background:linear-gradient(to top,rgba(46,211,165,.3),var(--pr));transition:height .25s}',
    '.sw-wave.on span{animation:swv 1s infinite}',
    '@keyframes swv{0%,100%{height:4px}50%{height:18px}}',
    // المحادثة
    '.sw-body{flex:1;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:7px;min-height:120px;max-height:220px;scrollbar-width:thin;scrollbar-color:var(--ln) transparent}',
    '.sw-body::-webkit-scrollbar{width:4px}',
    '.sw-body::-webkit-scrollbar-thumb{background:var(--ln);border-radius:4px}',
    '.sw-msg{max-width:88%;padding:7px 11px;border-radius:12px;font-size:12.5px;line-height:1.65;color:var(--tx)}',
    '.sw-msg.agent{background:rgba(46,211,165,.13);border:1px solid rgba(46,211,165,.28);border-start-start-radius:4px;align-self:flex-start}',
    '.sw-msg.user{background:rgba(124,143,232,.14);border:1px solid rgba(124,143,232,.28);border-start-end-radius:4px;align-self:flex-end}',
    '.sw-msg.sys{align-self:center;color:var(--tx2);font-size:10px;background:none;border:none;padding:2px}',
    // مؤشر الكتابة/التفكير
    '.sw-typing{display:none;align-self:flex-start;gap:3px;padding:8px 12px;border-radius:12px;border-start-start-radius:4px;background:rgba(46,211,165,.1);border:1px solid rgba(46,211,165,.22)}',
    '.sw-typing.on{display:flex}',
    '.sw-typing i{width:4px;height:4px;border-radius:50%;background:var(--pr);animation:swt 1.2s infinite}',
    '.sw-typing i:nth-child(2){animation-delay:.15s}',
    '.sw-typing i:nth-child(3){animation-delay:.3s}',
    '@keyframes swt{0%,60%,100%{opacity:.3;transform:translateY(0)}30%{opacity:1;transform:translateY(-3px)}}',
    // شريط التحكم الموحد
    '.sw-ctrl{display:flex;align-items:center;gap:6px;padding:10px 12px;background:var(--sf2);border-top:1px solid var(--ln)}',
    '.sw-input{flex:1;height:38px;border:1px solid var(--ln);border-radius:10px;background:var(--bg);color:var(--tx);font-size:12px;padding:0 11px;outline:none;font-family:inherit;transition:border-color .18s;min-width:0}',
    '.sw-input:focus{border-color:rgba(46,211,165,.5)}',
    '.sw-input::placeholder{color:#64748b}',
    '.sw-mic{width:38px;height:38px;border-radius:50%;border:1px solid rgba(46,211,165,.35);background:rgba(46,211,165,.1);cursor:pointer;display:flex;align-items:center;justify-content:center;transition:all .18s;flex-shrink:0}',
    '.sw-mic svg{width:15px;height:15px;fill:var(--pr)}',
    '.sw-mic.on{border-color:rgba(46,211,165,.6);background:rgba(46,211,165,.18);animation:swpulse 1.6s infinite}',
    '.sw-mic.off{border-color:rgba(224,180,92,.4);background:rgba(224,180,92,.1)}',
    '.sw-mic.off svg{fill:var(--wn)}',
    '.sw-mute{width:38px;height:38px;border-radius:50%;border:1px solid var(--ln);background:var(--bg);cursor:pointer;display:flex;align-items:center;justify-content:center;transition:all .18s;flex-shrink:0}',
    '.sw-mute svg{width:15px;height:15px;fill:var(--tx2)}',
    '.sw-mute.on{border-color:rgba(224,180,92,.45);background:rgba(224,180,92,.12)}',
    '.sw-mute.on svg{fill:var(--wn)}',
    '.sw-end{width:42px;height:42px;border-radius:50%;border:none;background:var(--dg);cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(224,124,124,.3);transition:transform .18s;flex-shrink:0}',
    '.sw-end:hover{transform:scale(1.06)}',
    '.sw-end svg{width:16px;height:16px;fill:#fff}',
    // حالة الاتصال الحر (قبل البدء)
    '.sw-start{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px 16px;flex:1;min-height:180px}',
    '.sw-start-btn{height:48px;border-radius:12px;border:none;background:linear-gradient(135deg,var(--pr),var(--ac));color:#06121F;font-size:14px;font-weight:600;cursor:pointer;padding:0 28px;display:flex;align-items:center;gap:8px;font-family:inherit;transition:transform .18s,box-shadow .18s;box-shadow:0 6px 18px rgba(46,211,165,.35)}',
    '.sw-start-btn:hover{transform:scale(1.03);box-shadow:0 8px 24px rgba(46,211,165,.45)}',
    '.sw-start-btn svg{width:18px;height:18px;fill:#06121F}',
    '.sw-start-hint{color:var(--tx2);font-size:11px;text-align:center;line-height:1.6;max-width:240px}',
    // شريط الخطأ
    '.sw-err{display:none;align-items:center;gap:8px;padding:8px 12px;background:rgba(224,124,124,.1);border-top:1px solid rgba(224,124,124,.25);color:var(--dg);font-size:11px}',
    '.sw-err.on{display:flex}',
    '.sw-credit{display:block;text-align:center;padding:5px;font-size:8.5px;color:#64748b;text-decoration:none;border-top:1px solid var(--ln)}',
    // توحيد عرض الوكيل — صورة رمزية بحرف الاسم (كما في التطبيق)
    '.sw-av{position:relative;width:40px;height:40px;border-radius:50%;background:linear-gradient(135deg,var(--pr),var(--ac));display:flex;align-items:center;justify-content:center;flex-shrink:0}',
    '.sw-av-txt{color:#06121F;font-size:15px;font-weight:700}',
    '.sw-msg-row{display:flex;gap:7px;align-items:flex-start;width:100%}',
    '.sw-msg-row.user{flex-direction:row-reverse}',
    '.sw-msg-av{width:22px;height:22px;border-radius:50%;background:linear-gradient(135deg,var(--pr),var(--ac));color:#06121F;font-size:10.5px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:2px}',
    '.sw-msg-name{font-size:9.5px;font-weight:600;color:var(--tx2);margin-bottom:2px}',
  ].join('');
  document.head.appendChild(css);

  /* ================= DOM ================= */
  var root = document.createElement('div');
  root.className = 'sw';
  root.innerHTML =
    '<button class="sw-btn" aria-label="' + strings.title + '">' +
    '<svg viewBox="0 0 24 24"><path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24 11.36 11.36 0 0 0 3.57.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1 11.36 11.36 0 0 0 .57 3.57 1 1 0 0 1-.25 1.02z"/></svg></button>' +
    '<div class="sw-panel">' +
    // الرأس
    '<div class="sw-head">' +
    '<button class="sw-close" aria-label="' + strings.close + '" title="' + strings.close + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>' +
    '<div class="sw-av"><span class="sw-av-txt" id="sw-av-txt">و</span><span class="sw-dot" id="sw-dot"></span></div>' +
    '<div><div class="sw-name" id="sw-name">وكيل زيون</div><div class="sw-sub" id="sw-sub">جاهز للخدمة</div></div>' +
    '</div>' +
    // منطقة المكالمة
    '<div class="sw-call" id="sw-call">' +
    '<div class="sw-timer" id="sw-timer">00:00</div>' +
    '<div class="sw-phase" id="sw-phase">' + strings.connected + '</div>' +
    '<div class="sw-wave" id="sw-wave">' + Array(20).fill(0).map(function (_, i) { return '<span style="animation-delay:' + (i % 6) * 0.12 + 's"></span>'; }).join('') + '</div>' +
    '</div>' +
    // المحادثة
    '<div class="sw-body" id="sw-body"></div>' +
    '<div class="sw-typing" id="sw-typing"><i></i><i></i><i></i></div>' +
    // شريط التحكم الموحد
    '<div class="sw-ctrl" id="sw-ctrl" style="display:none">' +
    '<input class="sw-input" id="sw-input" placeholder="اكتب رسالتك…" />' +
    '<button class="sw-mic" id="sw-mic" aria-label="تحدث" title="تحدث مباشرة"><svg viewBox="0 0 24 24"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2z"/></svg></button>' +
    '<button class="sw-mute" id="sw-mute" aria-label="' + strings.mute + '" title="' + strings.mute + '"><svg viewBox="0 0 24 24"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2z"/></svg></button>' +
    '<button class="sw-end" id="sw-end" aria-label="' + strings.end + '" title="' + strings.end + '"><svg viewBox="0 0 24 24"><path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24 11.36 11.36 0 0 0 3.57.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1 11.36 11.36 0 0 0 .57 3.57 1 1 0 0 1-.25 1.02z"/></svg></button>' +
    '</div>' +
    // شاشة البدء
    '<div class="sw-start" id="sw-start">' +
    '<button class="sw-start-btn" id="sw-start-btn"><svg viewBox="0 0 24 24"><path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24 11.36 11.36 0 0 0 3.57.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1 11.36 11.36 0 0 0 .57 3.57 1 1 0 0 1-.25 1.02z"/></svg>ابدأ المكالمة</button>' +
    '<p class="sw-start-hint">تحدث مباشرة بدون الضغط — أو اكتب رسالتك<br/>وكيل زيون سعودي يفهم لهجتك</p>' +
    '</div>' +
    // شريط الخطأ
    '<div class="sw-err" id="sw-err"><span id="sw-err-text"></span><button id="sw-retry" style="background:none;border:none;color:var(--dg);font-size:10px;cursor:pointer;text-decoration:underline;font-family:inherit">' + strings.retry + '</button></div>' +
    '<a class="sw-credit" href="https://sawti.app" target="_blank" rel="noopener">مدعوم بـ Zion</a>' +
    '</div>';
  document.body.appendChild(root);

  /* ================= عناصر ================= */
  var $ = function (id) { return root.querySelector('#' + id); };
  var panel = root.querySelector('.sw-panel');
  var btn = root.querySelector('.sw-btn');
  var el = {
    dot: $('sw-dot'), avText: $('sw-av-txt'), name: $('sw-name'), sub: $('sw-sub'), call: $('sw-call'),
    timer: $('sw-timer'), phase: $('sw-phase'), wave: $('sw-wave'), body: $('sw-body'),
    typing: $('sw-typing'), ctrl: $('sw-ctrl'), input: $('sw-input'),
    mic: $('sw-mic'), mute: $('sw-mute'), end: $('sw-end'), start: $('sw-start'),
    startBtn: $('sw-start-btn'), err: $('sw-err'), errText: $('sw-err-text'),
    retry: $('sw-retry'), close: root.querySelector('.sw-close'),
  };

  /* ================= أدوات ================= */
  function api(path, body) {
    return fetch(BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then(function (r) { return r.json(); });
  }
  function msg(kind, text) {
    var row = document.createElement('div');
    row.className = 'sw-msg-row ' + kind;
    // توحيد عرض الوكيل: كل رد بصورة رمزية (أول حرف) واسم الوكيل الفعلي — كبقية المنصة
    if (kind === 'agent') {
      var av = document.createElement('span');
      av.className = 'sw-msg-av';
      av.textContent = (state.agentName || 'و').trim().charAt(0);
      row.appendChild(av);
    }
    var d = document.createElement('div');
    d.className = 'sw-msg ' + kind;
    if (kind === 'agent' && state.agentName) {
      var lbl = document.createElement('div');
      lbl.className = 'sw-msg-name';
      lbl.textContent = state.agentName;
      d.appendChild(lbl);
    }
    var body = document.createElement('div');
    body.textContent = text;
    d.appendChild(body);
    row.appendChild(d);
    el.body.appendChild(row);
    el.body.scrollTop = el.body.scrollHeight;
    return body; // يُستخدم لتحديث نص الوكيل أثناء البث جملةً جملة
  }
  function appendText(node, text) {
    if (!node || !text) return;
    node.textContent = (node.textContent ? node.textContent + ' ' : '') + text;
    el.body.scrollTop = el.body.scrollHeight;
  }
  function setPhase(p, text) {
    state.phase = p;
    el.phase.textContent = text;
    el.wave.classList.toggle('on', p === 'listening' || p === 'speaking');
    el.mic.classList.toggle('on', p === 'listening');
    el.dot.classList.toggle('on', p === 'connected' || p === 'listening' || p === 'speaking');
  }
  function showError(text) { el.errText.textContent = text; el.err.classList.add('on'); }
  function hideError() { el.err.classList.remove('on'); }
  function startTimer() {
    state.startedAt = Date.now();
    stopTimer();
    state.timerId = setInterval(function () {
      var s = Math.floor((Date.now() - state.startedAt) / 1000);
      var m = Math.floor(s / 60);
      el.timer.textContent = String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    }, 1000);
  }
  function stopTimer() { if (state.timerId) { clearInterval(state.timerId); state.timerId = null; } }

  /* ================= إدارة الموارد (منع التسريب) ================= */
  function cleanup() {
    // الصوت
    player.stop();
    // التقاط PCM (تعرّف سحابي)
    if (state._capture) {
      try {
        state._capture.proc.onaudioprocess = null;
        state._capture.src.disconnect();
        state._capture.proc.disconnect();
        state._capture.sink.disconnect();
      } catch (e) {}
      state._capture = null;
    }
    sttStreamReset(); // إغلاق جلسة Deepgram على الخادم (لا نتركها حتى انتهاء الـTTL)
    state.sttMode = 'browser';
    state._sttRetries = 0;
    state._turnAbort = null;
    state._bargeStreak = 0;
    state._agentAudioStart = 0;
    state._sttStream = null;
    state.sttStreaming = false;
    state._captureLastVoice = 0;
    if (state.audioEl) { try { state.audioEl.pause(); state.audioEl.src = ''; } catch (e) {} state.audioEl = null; }
    // MediaStream — إيقاف كل track
    if (state.mediaStream) {
      state.mediaStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
      state.mediaStream = null;
    }
    // Recognition — إزالة كل المستمعات ثم الإيقاف
    if (state.recognition) {
      try {
        state.recognition.onresult = null; state.recognition.onerror = null; state.recognition.onend = null;
        state.recognition.stop();
      } catch (e) {}
      state.recognition = null;
    }
    state.recognitionActive = false;
    stopTimer();
    state.callId = null; state.busy = false; state.speaking = false; state.ended = true;
    state.reconnectAttempts = 0; state.ended = false;
    state._rtSession = null;
    state.lastAgentSpeechEnd = 0; state.lastAgentText = '';
  }

  /* ================= الميكروفون المستمر (getUserMedia + VAD) ================= */
  function initMic() {
    if (state.mediaStream) return Promise.resolve(state.mediaStream);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(new Error('no-media'));
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }).then(function (stream) {
      state.mediaStream = stream;
      // مؤشر مستوى الصوت الحقيقي (AnalyserNode) — للموجة
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          var ctx = new AC();
          var src = ctx.createMediaStreamSource(stream);
          var analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          var data = new Uint8Array(analyser.frequencyBinCount);
          state._analyser = analyser; state._audioCtx = ctx; state._micData = data;
          try { if (ctx.state === 'suspended') ctx.resume(); } catch (e) {}
        }
      } catch (e) { /* تحليل المستوى اختياري */ }
      return stream;
    });
  }

  /* ================= Speech Recognition (مستمر) ================= */
  function initRecognition() {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return null;
    if (state.recognition) return state.recognition;
    var r = new SR();
    r.lang = 'ar-SA';
    r.continuous = true;   // ← مستمر: لا حاجة للضغط
    r.interimResults = false;
    state.recognition = r;
    r.onresult = function (e) {
      if (state.muted) return; // مكتوم: تجاهل
      // نصف-مزدوج: لا استماع أثناء نطق الوكيل ولا قبله مباشرة — منع سماعه لنفسه
      if (echoGuardActive()) return;
      var final = '';
      for (var i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) final += e.results[i][0].transcript;
      }
      if (!final.trim() || !state.callId) return;
      if (isEchoText(final)) return; // طبقة ثانية: تشابه النص مع آخر رد
      // مدة كلام المتصل منذ أول لفظ مُكتشف — أساس التحقق من المقاطعة (>=250ms)
      var now = Date.now();
      var duration = state._lastSpeechStart ? now - state._lastSpeechStart : 300;
      state._lastSpeechStart = null;
      // أثناء نطق الوكيل: أرسلها كطلب مقاطعة يُحقَّق خادمياً (وليس تصريحاً أعمى)
      if (state.agentSpeaking || !state.busy) {
        turn(final.trim(), { speechDurationMs: duration, energy: micEnergy() });
      }
    };
    r.onspeechstart = function () { if (!state._lastSpeechStart) state._lastSpeechStart = Date.now(); };
    r.onerror = function (e) {
      if (e.error === 'not-allowed') {
        showError(strings.locked + ' — استخدم الكتابة النصية بالأسفل');
        el.mic.style.display = 'none';
        return;
      }
      if (e.error === 'service-not-allowed' || e.error === 'language-not-supported' || e.error === 'network') {
        useServerStt(); // خدمة تعرّف المتصفح محجوبة — تعرّف حقيقي على الخادم
        return;
      }
      if (e.error === 'no-speech' || e.error === 'aborted') return; // طبيعي — أعد المحاولة
      // إعادة تشغيل تلقائية عند انقطاع
      if (state.callId) setTimeout(startListening, 400);
    };
    r.onend = function () {
      state.recognitionActive = false;
      // إعادة تلقائية أثناء المكالمة فقط حين لا يوجد صوت للوكيل ولا نافذة صدى
      if (state.callId && !state.muted && !echoGuardActive()) setTimeout(startListening, 250);
    };
    return r;
  }
  function startListening() {
    if (state.muted || !state.callId || echoGuardActive()) return;
    if (state.sttMode === 'server') {
      ensureCapture();
      state.recognitionActive = false;
      if (state.sttStreaming) sttStreamEnsure();
      if (!state.agentSpeaking) setPhase('listening', strings.listening);
      return;
    }
    var r = initRecognition();
    if (!r) return;
    if (state.recognitionActive) return;
    try { r.start(); state.recognitionActive = true; if (!state.agentSpeaking) setPhase('listening', strings.listening); } catch (e) { /* already */ }
  }

  /* ================= تعرّف سحابي (Groq Whisper) — خطة بديلة =================
     يعمل بنفس الميكروفون المفتوح ويرسل مقطعاً PCM16 بعد نهاية الكلام فقط.
     لا يُسجَّل شيء أثناء نطق الوكيل (echoGuardActive) أو التفكير (busy). */
  function ensureCapture() {
    if (state._capture) return state._capture;
    if (!state._audioCtx || !state.mediaStream) return null;
    var ctx = state._audioCtx;
    try { if (ctx.state === 'suspended') ctx.resume(); } catch (e) {}
    try {
      var src = ctx.createMediaStreamSource(state.mediaStream);
      var proc = ctx.createScriptProcessor(4096, 1, 1);
      var sink = ctx.createGain();
      sink.gain.value = 0; // يبقى المعالج حياً بلا إعادة الصوت للسماعة
      var cap = {
        src: src, proc: proc, sink: sink, chunks: [],
        sampleRate: CAPTURE_RATE, srcRate: ctx.sampleRate, recording: false, startedAt: 0,
        preroll: [], prerollOn: false, prerollMs: 1200, pendingPcm: null,
      };
      proc.onaudioprocess = function (ev) {
        var frame = new Float32Array(ev.inputBuffer.getChannelData(0));
        if (cap.recording) {
          cap.chunks.push(frame);
          if (cap.chunks.length > 1200) cap.chunks.shift();
        } else if (cap.prerollOn) {
          // حلقة ما قبل الكلام: آخر ~1.2s جاهزة للحظة المقاطعة
          cap.preroll.push(frame);
          var capSamples = Math.round((cap.prerollMs / 1000) * ctx.sampleRate);
          var total = 0, i;
          for (i = 0; i < cap.preroll.length; i++) total += cap.preroll[i].length;
          while (total > capSamples && cap.preroll.length > 1) total -= cap.preroll.shift().length;
        }
      };
      src.connect(proc); proc.connect(sink); sink.connect(ctx.destination);
      state._capture = cap;
      return cap;
    } catch (e) { return null; }
  }

  function captureStart() {
    var cap = ensureCapture();
    if (!cap || cap.recording) return;
    cap.chunks = []; cap.recording = true; cap.startedAt = Date.now();
  }

  function captureReset() {
    var cap = state._capture;
    if (!cap) return;
    cap.recording = false; cap.chunks = []; cap.startedAt = 0;
  }

  function captureStop() {
    var cap = state._capture;
    if (!cap || !cap.recording) return null;
    cap.recording = false;
    var durationMs = Date.now() - cap.startedAt;
    var chunks = cap.chunks; cap.chunks = []; cap.startedAt = 0;
    var total = 0, i;
    for (i = 0; i < chunks.length; i++) total += chunks[i].length;
    if (!total) return null;
    var merged = new Float32Array(total);
    var o = 0;
    for (i = 0; i < chunks.length; i++) { merged.set(chunks[i], o); o += chunks[i].length; }
    return { pcm: downsamplePcm(merged, cap.srcRate || cap.sampleRate), sampleRate: CAPTURE_RATE, durationMs: durationMs };
  }

  /* ما قبل الكلام: يُجمع أثناء نطق الوكيل، ويُستهلك عند المقاطعة */
  function capturePrerollStart(ms) {
    var cap = ensureCapture();
    if (!cap) return;
    cap.prerollOn = true;
    cap.prerollMs = ms || 1400;
    cap.preroll = [];
  }

  function capturePrerollStop() {
    var cap = state._capture;
    if (!cap) return;
    cap.prerollOn = false;
    cap.preroll = [];
  }

  function captureTakePreroll(ms) {
    var cap = state._capture;
    if (!cap || !cap.preroll.length) return null;
    var want = Math.round(((ms || 700) / 1000) * (cap.srcRate || cap.sampleRate));
    var chunks = cap.preroll;
    var total = 0, i;
    for (i = 0; i < chunks.length; i++) total += chunks[i].length;
    var take = Math.min(want, total);
    if (!take) return null;
    // آخر `take` عينة بالترتيب الزمني
    var merged = new Float32Array(take);
    var written = take;
    for (i = chunks.length - 1; i >= 0 && written > 0; i--) {
      var c = chunks[i];
      var use = Math.min(c.length, written);
      written -= use;
      merged.set(c.subarray(c.length - use), written);
    }
    cap.preroll = [];
    return downsamplePcm(merged, cap.srcRate || cap.sampleRate);
  }

  function pcmToBase64(pcm) {
    var bytes = new Uint8Array(pcm.buffer);
    var bin = '';
    var CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(bin);
  }

  /* التحويل للمسار السحابي عند حجب/غياب تعرّف المتصفح */
  function useServerStt() {
    if (state.sttMode !== 'server') {
      state.sttMode = 'server';
      stopListening();
      if (state.recognition) {
        try {
          state.recognition.onresult = null; state.recognition.onerror = null; state.recognition.onend = null;
          state.recognition.abort();
        } catch (e) {}
        state.recognition = null;
      }
      msg('sys', 'التعرف الصوتي عبر الخادم — تحدث بشكل طبيعي');
    }
    // Deepgram متدفق إن أعلن الخادم توفره، وإلا مسار المقاطع (Whisper)
    if (state.callId) startListening();
  }

  /* ============ STT متدفق (Deepgram Nova-3 عبر الخادم) ============
     إطار صوت كل ~120ms؛ الخادم يعيد الوسيط/النهائي و«نهاية الكلام» بعد
     ~300ms صمت — بدل مؤقّت الصمت 750ms الذي كان يُبنى في المتصفح.
     المفتاح على الخادم فقط. أي فشل ← رجوع تلقائي إلى مسار المقاطع. */
  /* Float32@معدل الجهاز → Int16@16kHz بمتوسط نافذة (يمنع التعرّج) */
  function downsamplePcm(samples, srcRate) {
    var target = CAPTURE_RATE;
    var rate = srcRate || target;
    if (rate === target || !samples.length) return floatToPcm16(samples);
    var ratio = rate / target;
    var count = Math.max(1, Math.floor(samples.length / ratio));
    var out = new Int16Array(count);
    for (var i = 0; i < count; i++) {
      var from = Math.floor(i * ratio);
      var to = Math.min(samples.length, Math.max(from + 1, Math.floor((i + 1) * ratio)));
      var sum = 0;
      for (var j = from; j < to; j++) sum += samples[j];
      var v = sum / (to - from);
      v = Math.max(-1, Math.min(1, v));
      out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    return out;
  }

  function floatToPcm16(samples) {
    var out = new Int16Array(samples.length);
    for (var i = 0; i < samples.length; i++) {
      var s = Math.max(-1, Math.min(1, samples[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  function flushCapturePcm() {
    var cap = state._capture;
    if (!cap) return null;
    var chunks = cap.chunks;
    cap.chunks = [];
    var total = 0, i;
    for (i = 0; i < chunks.length; i++) total += chunks[i].length;
    var pcm = null;
    if (total) {
      var merged = new Float32Array(total);
      var o = 0;
      for (i = 0; i < chunks.length; i++) { merged.set(chunks[i], o); o += chunks[i].length; }
      pcm = downsamplePcm(merged, cap.srcRate || cap.sampleRate);
    }
    /* صوت ما قبل المقاطعة يُلحق بأول مقطع بعدها — لا تُفقد أول كلمة */
    if (cap.pendingPcm && cap.pendingPcm.length) {
      var pre = cap.pendingPcm;
      cap.pendingPcm = null;
      var joined = new Int16Array(pre.length + (pcm ? pcm.length : 0));
      joined.set(pre, 0);
      if (pcm) joined.set(pcm, pre.length);
      pcm = joined;
    }
    return pcm && pcm.length ? pcm : null;
  }

  function sttStreamReset() {
    var stream = state._sttStream;
    state._sttStream = null;
    if (!stream) return;
    api('/api/widget/public', { token: token, action: 'stt_close', stream_id: stream.id }).catch(function () {});
  }

  function sttStreamEnsure() {
    if (!state.sttStreaming) return;
    var cap = ensureCapture();
    if (!cap) { state.sttStreaming = false; return; }
    // جلسة مفتوحة من دور سابق → استئناف فوري بلا stt_open جديد
    if (state._sttStream) {
      if (!cap.recording) { cap.chunks = []; cap.recording = true; cap.startedAt = Date.now(); }
      return;
    }
    cap.chunks = []; cap.recording = true; cap.startedAt = Date.now();
    api('/api/widget/public', { token: token, action: 'stt_open', sample_rate: CAPTURE_RATE, language: 'ar-SA' })
      .then(function (res) {
        if (!res || !res.stream_id) throw new Error((res && res.error) || 'stt_open مرفوض');
        state._sttStream = {
          id: res.stream_id, rate: res.sample_rate || cap.sampleRate,
          text: '', heard: false, lastHeardAt: 0, startedAt: Date.now(), inFlight: false,
        };
        if (!state.agentSpeaking) setPhase('listening', strings.listening);
      })
      .catch(function (err) {
        console.warn('[sawti] STT متدفق غير متاح — تحويل المقاطع', err && err.message);
        state.sttStreaming = false;
        captureReset();
        startListening();
      });
  }

  function finishStream(stream) {
    if (!stream || state._sttStream !== stream) return;
    var durationMs = Date.now() - stream.startedAt;
    var text = String(stream.text || '').trim();
    captureReset();
    // الجلسة تبقى مفتوحة للدور التالي: إغلاقها وإعادة فتحها كان يكلّف
    // 100–300ms قبل أول نص في كل دورة. الخادم يرسل KeepAlive فلا يغلقها الصمت.
    stream.text = ''; stream.partial = ''; stream.heard = false;
    stream.endedAt = 0; stream.lastHeardAt = 0; stream.startedAt = Date.now();
    if (!text || text.length < 2 || durationMs < 250) { startListening(); return; }
    if (isEchoText(text)) { startListening(); return; }
    turn(text, { speechDurationMs: durationMs, energy: micEnergy() });
  }

  /* هل يبدو النص الناقص محتاجاً مهلة أطول؟ (نفس قاعدة الخادم) */
  var INCOMPLETE_TAILS = ['و', 'او', 'ثم', 'بس', 'يعني', 'ابي', 'ابغى', 'ابغي', 'بغيت', 'ودي', 'كنت', 'عن', 'في', 'من', 'على', 'ان', 'لكن', 'حتى', 'الا', 'يا', 'هو', 'هي', 'مع'];
  function streamGraceMs(stream) {
    var tail = String((stream && stream.partial) || '')
      .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    var last = tail ? tail.split(' ').pop() : '';
    return INCOMPLETE_TAILS.indexOf(last) >= 0 ? STREAM_END_GRACE_INCOMPLETE_MS : STREAM_END_GRACE_MS;
  }

  function sttStreamTick() {
    var stream = state._sttStream;
    if (!stream) return;
    // نصف-مزدوج: لا صوت للخادم أثناء نطق الوكيل أو نافذة الصدى (وكذلك قبل دور جديد)
    if (echoGuardActive() || state.busy) {
      flushCapturePcm();
      if (stream.heard) { finishStream(stream); return; }
      stream.startedAt = Date.now();
      return;
    }
    var now = Date.now();
    // نهاية كلام أعلنها المزود + مهلة متكيّفة → أرسل الجملة (والجلسة تبقى)
    if (stream.endedAt && now - stream.endedAt > streamGraceMs(stream)) { finishStream(stream); return; }
    if (stream.inFlight) return;
    // صمت طويل بعد كلام وبلا إشارة نهاية من المزود → أنهِ الكلام (شبكة/تقطيع)
    if (stream.heard && now - (stream.lastHeardAt || 0) > 1400) { finishStream(stream); return; }
    var pcm = flushCapturePcm();
    var awaitingFinal = (stream.heard && now - (stream.lastHeardAt || 0) < 900) || (stream.endedAt && now - stream.endedAt < 900);
    // بلا صوت ولا انتظار لنص نهائي → لا طلب شبكة إطلاقاً (كان ~8 طلبات/ثانية في الصمت)
    if (!pcm && !awaitingFinal) return;
    if (!pcm && now - (stream.lastPollAt || 0) < 120) return;
    var body = { token: token, action: 'stt_chunk', stream_id: stream.id };
    if (pcm && pcm.length) body.audio_base64 = pcmToBase64(pcm);
    stream.inFlight = true;
    stream.lastPollAt = now;
    api('/api/widget/public', body).then(function (res) {
      stream.inFlight = false;
      if (!res || res.error || res.expired || res.closed) {
        state._sttStream = null;
        captureReset();
        // إعادة فتح واحدة قبل التحويل للمسار الاحتياطي — جلسة منتهية ليست فشلاً دائماً
        state._sttRetries = (state._sttRetries || 0) + 1;
        if (state._sttRetries <= 2) {
          setTimeout(function () { if (state.callId && !state.ended && !state.muted) startListening(); }, 250);
        } else {
          console.warn('[sawti] تحويل STT للمسار الاحتياطي بعد فشل الجلسة');
          state.sttStreaming = false;
          startListening();
        }
        return;
      }
      state._sttRetries = 0;
      if (res.finals && res.finals.length) {
        stream.text = ((stream.text ? stream.text + ' ' : '') + res.finals.join(' ')).replace(/\s+/g, ' ').trim();
        stream.heard = true;
        stream.lastHeardAt = Date.now();
        stream.endedAt = 0; // كلام جديد بعد نهاية مزعومة → نفس الجملة تكمل
      }
      if (res.partial) {
        stream.partial = String(res.partial);
        stream.heard = true;
        stream.lastHeardAt = Date.now();
        stream.endedAt = 0;
      }
      if (res.utterance_end) stream.endedAt = Date.now();
    }).catch(function (err) {
      stream.inFlight = false;
      console.warn('[sawti] stt chunk فشل', err && err.message);
    });
  }

  // VAD للتعرّف السحابي — يرسل عند نهاية الكلام فقط (بلا صوت للوكيل)
  setInterval(function () {
    if (state.sttMode !== 'server' || !state.callId || state.muted || state.ended) return;
    if (state.sttStreaming) { if (!state.busy && !echoGuardActive()) sttStreamTick(); return; }
    if (state.busy) return;
    if (echoGuardActive()) { captureReset(); return; }
    var cap = state._capture;
    if (!cap) return;
    var energy = micEnergy();
    var threshold = Math.max(0.07, Math.min(0.16, (state._noiseFloor || 0.08) * 1.5));
    var now = Date.now();
    if (energy >= threshold) {
      state._captureLastVoice = now;
      if (!cap.recording) captureStart();
    } else if (cap.recording && now - (state._captureLastVoice || 0) > 750) {
      var captured = captureStop();
      if (!captured || captured.durationMs < 400 || captured.pcm.length < 6400) { startListening(); return; }
      state.busy = true;
      setPhase('thinking', strings.thinking);
      el.typing.classList.add('on');
      fetch(BASE + '/api/widget/public', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token, action: 'stt', audio_base64: pcmToBase64(captured.pcm), sample_rate: captured.sampleRate }),
      }).then(function (r) { return r.json(); }).then(function (res) {
        el.typing.classList.remove('on');
        var text = String((res && res.text) || '').trim();
        state.busy = false;
        if (!text || text.length < 2) { startListening(); return; }
        turn(text, { speechDurationMs: captured.durationMs, energy: energy });
      }).catch(function () {
        el.typing.classList.remove('on');
        state.busy = false;
        startListening();
      });
    }
  }, 120);

  /* ============ مقاطعة صوتية حقيقية (Barge-in) ============
     طاقة متصاعدة ≥3 إطارات بعد 380ms من بدء صوت الوكيل = المتصل يتكلم.
     نُسكت الصوت، نُلغي دورة الخادم، ونُرسل آخر 700ms من صوته مع أول مقطع —
     فلا تُبتر أول كلمة. نفس سلوك لوحة المكالمة وشاشة الاختبار. */
  setInterval(function () {
    if (!state.callId || !state.agentSpeaking || state.muted || state.ended) return;
    if (Date.now() - (state._agentAudioStart || 0) < 380) return;
    var e = micEnergy();
    // فوق أرضية الضجيج المتعلمة أيضاً — لا مقاطعة من مروحة/شارع
    var threshold = Math.max(0.22, (state._noiseFloor || 0.08) * 2.2);
    if (e > threshold) state._bargeStreak = (state._bargeStreak || 0) + 1;
    else state._bargeStreak = 0;
    if (state._bargeStreak < 3) return;
    state._bargeStreak = 0;
    bargeIn();
  }, 60);

  function bargeIn() {
    if (!state.agentSpeaking) return;
    var prime = captureTakePreroll(700);
    if (state._turnAbort) { try { state._turnAbort.abort(); } catch (e) {} state._turnAbort = null; }
    player.stop();
    state.agentSpeaking = false;
    state.busy = false;
    state._agentAudioStart = 0;
    state.lastAgentSpeechEnd = 0;
    state._bargeStreak = 0;
    var cap = state._capture;
    if (cap && prime && prime.length) cap.pendingPcm = prime;
    setPhase('listening', strings.listening);
    startListening();
  }

  /* مراقب الاستماع: إذا انطفأ التعرف بلا سبب أثناء مكالمة نشطة، أعده خلال 1.5s
     — هذا يصلح «لا يستمع أحياناً» بعد فشل onend أو نطق طويل */
  setInterval(function () {
    if (!state.callId || state.muted || state.busy || echoGuardActive()) return;
    if (!state.recognitionActive) startListening();
  }, 1500);
  // تعلم أرضية الضجيج باستمرار — المقاطعة يجب أن تعلوها (عامل >= 1.8 خادمياً)
  setInterval(function () {
    if (!state._analyser) return;
    adaptNoiseFloor(micEnergy());
  }, 400);
  function stopListening() {
    if (state.recognition) { try { state.recognition.stop(); } catch (e) {} }
    state.recognitionActive = false;
    // الجلسة لا تُغلق هنا: نوقف الإرسال فقط ونستأنف فور انتهاء نطق الوكيل
    if (state.sttMode === 'server') { captureReset(); }
  }

  /* ================= دورة المحادثة ================= */
  /* قياس طاقة الميكروفون اللحظية — للتحقق من المقاطعة (فوق عتبة الضجيج) */
  function micEnergy() {
    try {
      if (!state._analyser || !state._micData) return 0;
      state._analyser.getByteFrequencyData(state._micData);
      var sum = 0;
      for (var i = 0; i < state._micData.length; i++) sum += state._micData[i];
      return (sum / state._micData.length) / 255; // 0..1
    } catch (e) { return 0; }
  }
  state._noiseFloor = 0.08;
  function adaptNoiseFloor(e) {
    if (state.agentSpeaking) return; // لا نتعلم أرضية الضجيج أثناء نطق الوكيل
    state._noiseFloor = state._noiseFloor * 0.97 + Math.min(e, 0.3) * 0.03;
  }

  function turn(text, opts) {
    opts = opts || {};
    if (!state.callId) return;
    // (5) رد واحد فقط: أثناء نطق الوكيل، الكلام الوارد = طلب مقاطعة يُحقَّق في المحرك
    if (state.busy && !state.agentSpeaking) return;
    state.busy = true;
    state._turnAbort = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var interrupted = Boolean(state.agentSpeaking);
    // دور متصل جديد: لم يعد نص الرد السابق مرجعاً للصدى
    if (!interrupted) state.lastAgentText = '';
    var durationMs = opts.speechDurationMs || 300;
    var energy = opts.energy || micEnergy();
    if (!interrupted) msg('user', text); // في المقاطعة، يظهر كلام المتصل بعد قرار المحرك
    el.typing.classList.add('on');
    setPhase(interrupted ? 'connected' : 'thinking', interrupted ? strings.listening : strings.thinking);
    stopListening(); // أوقف الاستماع أثناء التفكير (يُفك عند بدء النطق)

    // مقاطعة مؤكدة محلياً: أوقف ما يُنطق الآن قبل إرسال الطلب
    if (interrupted) {
      player.stop();
      if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch (e) {} }
    }

    // المسار المتدفق أولاً: أول جملة تُنطَق فور اكتمالها لا بعد الرد كامل
    streamTurn(text, { interrupted: interrupted, durationMs: durationMs, energy: energy, retry: opts.retry })
      .catch(function (err) {
        el.typing.classList.remove('on');
        state.busy = false;
        // مقاطعة متعمدة (لا خطأ شبكة): لا نعيد الإرسال ولا نُظهر رسالة
        if (err && (err.name === 'AbortError' || err.code === 20)) return;
        // إعادة اتصال: محاولتان ثم رسالة
        state.reconnectAttempts++;
        if (state.reconnectAttempts <= 2) {
          setPhase('connected', 'إعادة المحاولة…');
          // إعادة المحاولة بلا تكرار رسالة المتصل في السجل (هو مكتوب مرة واحدة)
          setTimeout(function () { turn(text, { retry: true }); }, 1200);
        } else {
          showError(strings.offline + ' — يمكنك الكتابة في الحقل بالأسفل');
          setPhase('connected', strings.connected);
          state.busy = false;
          state.reconnectAttempts = 0; state.ended = false;
          startListening(); // نستمر بالاستماع بلا انهيار الجلسة
        }
      });
  }

  /* ================= دورة متدفقة NDJSON (صوت + نص جملةً جملة) ================= */
  function streamTurn(text, o) {
    var payload = {
      token: token, action: 'stream', call_id: state.callId, utterance: text,
      realtime_session_id: state._rtSession,
      audio_format: 'pcm16',
      interrupted: Boolean(o.interrupted),
      speech_duration_ms: o.durationMs,
      energy: o.energy,
      is_final: true,
      noise_floor: state._noiseFloor,
      stt_source: 'website-widget',
    };
    return fetch(BASE + '/api/widget/public', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      signal: state._turnAbort ? state._turnAbort.signal : undefined,
    }).then(function (res) {
      // خادم لا يعرف البث (نشر قديم/خطأ طلب) → الدورة الدفعية الاحتياطية
      if (res.status === 400 || res.status === 404 || res.status === 405 || !res.body) return batchTurn(text, o);
      if (!res.ok) throw new Error('stream ' + res.status);
      var reader = res.body.getReader();
      var dec = new TextDecoder();
      var buf = '';
      var live = null;      // عنصر نص الرد الجاري — يُحدَّث مع كل جملة
      var sawAudio = false;
      var errored = null;
      var interrupted = false;

      function handle(ev) {
        if (ev.type === 'session') { if (ev.realtime_session_id) state._rtSession = ev.realtime_session_id; return; }
        if (ev.type === 'state' || ev.type === 'metrics' || ev.type === 'pipeline' || ev.type === 'segment') return;
        if (ev.type === 'audio') {
          sawAudio = true;
          // أقف الميكروفون قبل جدولة الصوت — لا لحظة استماع واحدة لصوت الوكيل
          state.agentSpeaking = true;
          state.lastAgentSpeechEnd = 0;
          state._agentAudioStart = Date.now();
          stopListening();
          capturePrerollStart(1400);
          if (ev.text) {
            state.lastAgentText = (state.lastAgentText ? state.lastAgentText + ' ' : '') + ev.text;
            if (!live) {
              live = msg('agent', ev.text);
              el.typing.classList.remove('on');
              setPhase('speaking', strings.speaking);
            } else appendText(live, ev.text);
          }
          if (ev.audio_base64) player.push(ev.audio_base64, ev.format, ev.sample_rate);
        } else if (ev.type === 'done') {
          if (ev.error) errored = ev.error;
          if (ev.reply) state.lastAgentText = (state.lastAgentText ? state.lastAgentText + ' ' : '') + ev.reply;
          if (!live && ev.reply) { msg('agent', ev.reply); }
        } else if (ev.type === 'interrupted') {
          interrupted = true;
          player.stop();
        } else if (ev.type === 'error') {
          errored = ev.message || 'خطأ في المحرك';
        }
      }

      function pump() {
        return reader.read().then(function (r) {
          if (r.done) return;
          buf += dec.decode(r.value, { stream: true });
          var i;
          while ((i = buf.indexOf('\n')) >= 0) {
            var line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            try { handle(JSON.parse(line)); } catch (e) { /* سطر غير مكتمل */ }
          }
          return pump();
        });
      }

      return pump().then(function () {
        state._turnAbort = null;
        el.typing.classList.remove('on');
        if (errored) showError(String(errored).slice(0, 140));
        return player.waitIdle(); // لا نفتح الميكروفون قبل انتهاء آخر مقطع فعلياً
      }).then(function () {
        state.reconnectAttempts = 0;
        if (!sawAudio && !live) { state.busy = false; startListening(); }
        afterAgentSpeech();
      });
    }).catch(function (err) {
      // فشل شبكي قبل بدء البث → ارمه للأعلى (يعيد turn المحاولة)
      el.typing.classList.remove('on');
      state.busy = false;
      throw err;
    });
  }

  /* ================= دورة دفعية احتياطية (عقد /api/widget/public القديم) ================= */
  function batchTurn(text, o) {
    return api('/api/widget/public', {
      token: token, action: 'turn', call_id: state.callId, utterance: text,
      interrupted: Boolean(o.interrupted),
      speech_duration_ms: o.durationMs,
      energy: o.energy,
      is_final: true,
      noise_floor: state._noiseFloor,
    }).then(function (res) {
      el.typing.classList.remove('on');
      state.busy = false;
      if (res.error) { showError(res.error); startListening(); return; }
      if (res.dropped) {
        if (o.interrupted) msg('user', text + ' — تجاهلها المحرك (' + (res.reason || '') + ')');
        startListening();
        return;
      }
      if (o.interrupted && window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch (e) {} }
      msg('agent', res.reply);
      state.agentSpeaking = true;
      state.lastAgentText = res.reply || '';
      setPhase('speaking', strings.speaking);
      stopListening();
      var chunks = (res.chunks && res.chunks.length) ? res.chunks : [res.reply];
      var chain = Promise.resolve();
      chunks.forEach(function (c) { chain = chain.then(function () { return speak(c); }); });
      return chain.then(function () { afterAgentSpeech(); });
    });
  }

  /* استئناف الاستماع بعد نطق الوكيل — بتأخير 350ms يقصّ الذيل الزيون للـTTS
     (نفس نافذة منع الصدى 300ms التي يفرضها محرك الخادم) */
  function afterAgentSpeech() {
    state.agentSpeaking = false;
    state.lastAgentSpeechEnd = Date.now();
    state.busy = false;
    state._agentAudioStart = 0;
    state._bargeStreak = 0;
    capturePrerollStop();
    if (!state.callId || state.ended) return;
    setPhase('listening', strings.listening);
    // 120ms فقط (كانت 320): نافذة الصدى صارت 350ms وتُحسب من نهاية الصوت
    setTimeout(function () { if (!state.agentSpeaking && !state.busy) startListening(); }, 120);
  }

  /* ================= TTS (المزود + fallback للمتصفح) ================= */
  function speak(text) {
    if (!text || !text.trim()) return Promise.resolve();
    return fetch(BASE + '/api/voices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token, text: text }),
    }).then(function (r) { return r.json(); }).then(function (v) {
      if (v.audio_base64 && v.audio_base64.length > 500) {
        // صوت حقيقي من Groq — جدولة بلا فواصل وحفظ المراجع للتنظيف
        return player.push(v.audio_base64, v.format);
      }
      // fallback: صوت المتصفح (Speech Synthesis ar-SA)
      return browserSpeak(text);
    }).catch(function () {
      return browserSpeak(text);
    });
  }

  /** صوت المتصفح الاحتياطي — يعمل دائماً حتى عند فشل Groq (rate limit) */
  function browserSpeak(text) {
    return new Promise(function (resolve) {
      if (!window.speechSynthesis) { resolve(); return; }
      try {
        window.speechSynthesis.cancel();
        var u = new SpeechSynthesisUtterance(text);
        u.lang = 'ar-SA';
        u.rate = 0.95;
        var voices = window.speechSynthesis.getVoices() || [];
        var ar = voices.filter(function (v) { return (v.lang || '').indexOf('ar') === 0; });
        if (ar.length) u.voice = ar[0];
        u.onend = resolve;
        u.onerror = resolve;
        window.speechSynthesis.speak(u);
        // مؤقت أمان: resolve بعد مدة تقديرية (بلا نهاية أحياناً)
        var est = Math.min(30000, 1200 + text.length * 90);
        setTimeout(resolve, est);
      } catch (e) { resolve(); }
    });
  }

  /* ================= المسار القديم (معطّل) =================
     محرك الأدوار عبر HTTP/STT في المتصفح. استُبدل بمكالمة LiveKit WebRTC
     أدناه — يبقى الكود للرجوع إليه فقط ولا يُستدعى. */
  function startCallLegacy() {
    if (state.callId || state.busy) return; // منع الجلسات المزدوجة
    // متصفح بلا Web Speech (مثل Firefox) → تعرّف حقيقي على الخادم من البداية
    if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) state.sttMode = 'server';
    state.busy = true;
    hideError();
    el.start.style.display = 'none';
    el.call.classList.add('on');
    el.ctrl.style.display = 'flex';
    setPhase('connecting', strings.connecting);
    el.timer.textContent = '00:00';
    msg('sys', strings.connecting);

    // 1) الميكروفون أولاً (إذن المستخدم)
    initMic().catch(function (err) {
      // متصفح بلا ميكروفون أو رفض الإذن — الكتابة النصية متاحة دائماً
      var hasSR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!hasSR) {
        msg('sys', 'متصفحك لا يدعم التعرف الزيون — اكتب رسالتك في الحقل بالأسفل');
        el.mic.style.display = 'none';
      } else if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        showError(strings.locked + ' — استخدم الكتابة النصية');
        el.mic.style.display = 'none';
      }
    });

    // 2) بيانات الوكيل + بدء الجلسة
    fetch(BASE + '/api/widget/public?token=' + encodeURIComponent(token))
      .then(function (r) { return r.json(); })
      .then(function (info) {
        if (info.error) throw new Error(info.error);
        if (info.agent && info.agent.name) {
          state.agentName = info.agent.name;
          el.name.textContent = info.agent.name;
          // الصورة الرمزية في الرأس تحمل أول حرف اسم الوكيل — عرض موحّد مع التطبيق
          if (el.avText) el.avText.textContent = info.agent.name.trim().charAt(0);
          el.sub.textContent = 'وكيل زيون · ' + (info.agent.dialect === 'saudi' ? 'لهجة سعودية' : 'متاح الآن');
        }
        // الخادم يعلن توفّر Deepgram المتدفق → هو المسار الافتراضي للسمع
        // (نص أفضل للهجة الخليجية + نهاية كلام 300ms بدل مؤقّت 750ms محلياً).
        if (info.engine && info.engine.stt === 'deepgram-stream') {
          state.sttAvailable = true;
          state.sttMode = 'server';
          state.sttStreaming = true;
          if (state.recognition) {
            try { state.recognition.abort(); } catch (e) {}
            state.recognition = null;
          }
        }
        return api('/api/widget/public', { token: token, action: 'start', visitor: 'widget' });
      })
      .then(function (res) {
        if (res.error || !res.call_id) throw new Error(res.error || 'فشل البدء');
        state.callId = res.call_id;
        state._rtSession = res.realtime_session_id || null; // جلسة محرك مُهيأة مسبقًا
        state.busy = false;
        startTimer();
        setPhase('connected', strings.connected);
        // فتح جلسة Deepgram بينما يُسلّم الوكيل الترحيب: أول كلمة لا تدفع ثمن الاتصال
        if (state.sttStreaming) sttStreamEnsure();
        // ترحيب واحد فقط — الميكروفون مقفل حتى ينتهي صوته ونافذة الصدى
        var greeting = res.greeting || strings.welcome;
        state.agentSpeaking = true;
        state._agentAudioStart = Date.now();
        capturePrerollStart(1400);
        state.lastAgentText = greeting;
        msg('agent', greeting);
        stopListening();
        speak(greeting).then(function () { return player.waitIdle(); }).then(function () { afterAgentSpeech(); }).catch(function () { afterAgentSpeech(); });
      })
      .catch(function (err) {
        state.busy = false;
        showError(err.message || strings.error);
        resetUI();
      });
  }

  /* ================= إنهاء المكالمة (المسار القديم) ================= */
  function endCallLegacy() {
    var id = state.callId;
    cleanup();
    resetUI();
    msg('sys', strings.ended);
    if (id) api('/api/widget/public', { token: token, action: 'end', call_id: id, outcome: 'resolved' }).catch(function () {});
  }

  function resetUI() {
    el.call.classList.remove('on');
    el.ctrl.style.display = 'flex'; // شريط التحكم دائماً مرئي (الحقل النصي + زر البدء)
    el.start.style.display = 'flex';
    el.input.style.display = '';
    el.mic.style.display = '';
    el.timer.textContent = '00:00';
    el.typing.classList.remove('on');
    el.wave.classList.remove('on');
    el.mic.classList.remove('on');
    el.mute.classList.remove('on');
    el.dot.classList.remove('on');
    el.sub.textContent = 'جاهز للخدمة';
  }

  /* ================= مكالمة LiveKit WebRTC (المسار الافتراضي) =================
     المتصفح ينشر الميكروفون إلى غرفة LiveKit، والوكيل على الخادم يسمع ويتكلم
     داخل الغرفة نفسها. لا دورات HTTP ولا تعرّف كلام في المتصفح. */
  function loadLiveKitSdk() {
    return new Promise(function (resolve, reject) {
      if (window.LivekitClient) return resolve(window.LivekitClient);
      var s = document.createElement('script');
      s.src = BASE + '/livekit-client.umd.js';
      s.onload = function () {
        if (window.LivekitClient) resolve(window.LivekitClient);
        else reject(new Error('تعذر تحميل مكوّن الصوت المباشر'));
      };
      s.onerror = function () { reject(new Error('تعذر تحميل مكوّن الصوت المباشر')); };
      document.head.appendChild(s);
    });
  }

  /* إغلاق الغرفة وإيقاف الوكيل على الخادم */
  function liveStop(silent) {
    var roomName = state.liveRoom;
    var room = state.lkRoom;
    state.live = false;
    state.liveRoom = null;
    state.lkRoom = null;
    state.busy = false;
    state.agentSpeaking = false;
    state._agentAudioStart = 0;
    state.liveCallId = null;
    stopTranscriptPolling();
    if (room) { try { room.disconnect(); } catch (e) {} }
    (state.lkAudio || []).forEach(function (node) { try { node.remove(); } catch (e) {} });
    state.lkAudio = [];
    stopTimer();
    player.stop();
    if (!silent && roomName) {
      api('/api/widget/public', { token: token, action: 'livekit_stop', room_name: roomName }).catch(function () {});
    }
  }

  /* عرض نص المحادثة مرة واحدة (قناة البيانات الفورية + سجل المكالمة) */
  function pushTranscript(speaker, text, key) {
    var content = String(text || '').trim();
    if (!content) return;
    var k = key || (speaker + '|' + content);
    state._trSeen = state._trSeen || {};
    if (state._trSeen[k]) return;
    state._trSeen[k] = 1;
    msg(speaker === 'agent' ? 'agent' : 'user', content);
  }

  /* نص المحادثة يصل من الوكيل عبر قناة بيانات LiveKit */
  function handleLiveData(payload) {
    try {
      var text = new TextDecoder().decode(payload);
      var data = JSON.parse(text);
      if (!data || data.type !== 'transcript' || !data.text) return;
      pushTranscript(data.speaker, data.text);
    } catch (e) { /* ليست رسالة نصية */ }
  }

  /* نصوص المحادثة تُقرأ من سجل المكالمة كل 2.5s (يعمل مع الصوت والمكتوب) */
  function startTranscriptPolling(callId) {
    stopTranscriptPolling();
    if (!callId) return;
    state._trTimer = setInterval(function () {
      if (!state.live) return;
      api('/api/widget/public', { token: token, action: 'livekit_transcripts', call_id: callId })
        .then(function (res) {
          if (!res || !res.transcripts) return;
          res.transcripts.forEach(function (t) {
            if (!t || !t.id) return;
            // مفتاح النص نفسه (لا المعرّف) حتى لا يتكرر مع قناة البيانات
            pushTranscript(t.speaker, t.content);
          });
        })
        .catch(function () {});
    }, 2500);
  }

  function stopTranscriptPolling() {
    if (state._trTimer) { clearInterval(state._trTimer); state._trTimer = null; }
  }

  function joinRoom(LK, res) {
    var room = new LK.Room({ adaptiveStream: true, dynacast: true });
    state.lkRoom = room;
    state.lkAudio = [];
    room.on(LK.RoomEvent.TrackSubscribed, function (track) {
      if (track.kind !== LK.Track.Kind.Audio) return;
      var node = track.attach();
      node.autoplay = true;
      node.setAttribute('playsinline', '');
      document.body.appendChild(node);
      state.lkAudio.push(node);
      try { node.play().catch(function () {}); } catch (e) {}
    });
    room.on(LK.RoomEvent.TrackUnsubscribed, function (track) {
      try { track.detach().forEach(function (n) { n.remove(); }); } catch (e) {}
    });
    room.on(LK.RoomEvent.DataReceived, handleLiveData);
    room.on(LK.RoomEvent.ActiveSpeakersChanged, function (speakers) {
      var me = room.localParticipant.identity;
      var remote = false, local = false;
      (speakers || []).forEach(function (p) {
        if (p.identity === me) local = true; else remote = true;
      });
      if (remote) { state.agentSpeaking = true; setPhase('speaking', strings.speaking); return; }
      state.agentSpeaking = false;
      if (local && !state.muted) setPhase('listening', strings.listening);
      else setPhase('connected', state.muted ? 'الميكروفون مكتوم' : strings.connected);
    });
    room.on(LK.RoomEvent.Reconnecting, function () { setPhase('connecting', 'إعادة الاتصال…'); });
    room.on(LK.RoomEvent.Reconnected, function () { setPhase('connected', strings.connected); });
    room.on(LK.RoomEvent.Disconnected, function () {
      if (!state.live) return;
      liveStop(true);
      resetUI();
      showError(strings.offline);
    });
    return room.connect(res.url, res.token).then(function () {
      return room.localParticipant.setMicrophoneEnabled(true);
    }).catch(function (err) {
      try { room.disconnect(); } catch (e) {}
      if (state.lkRoom === room) state.lkRoom = null;
      if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        throw new Error(strings.locked);
      }
      throw new Error((err && err.message) || strings.error);
    });
  }

  /* بدء المكالمة: رمز الغرفة من الخادم + تشغيل الوكيل + نشر الميكروفون */
  function startCall() {
    if (state.live || state.busy) return;
    state.busy = true;
    hideError();
    el.start.style.display = 'none';
    el.call.classList.add('on');
    el.ctrl.style.display = 'flex';
    el.mic.style.display = 'none';
    state._trSeen = {};
    setPhase('connecting', strings.connecting);
    el.timer.textContent = '00:00';
    msg('sys', 'جارٍ الاتصال الصوتي المباشر…');

    api('/api/widget/public', { token: token, action: 'livekit', visitor: 'widget' })
      .then(function (res) {
        if (!res || res.error) throw new Error((res && res.error) || strings.error);
        if (!res.url || !res.token) throw new Error(strings.error);
        state.liveRoom = res.room_name;
        state.liveCallId = res.call_id || null;
        if (res.agent && res.agent.name) {
          state.agentName = res.agent.name;
          el.name.textContent = res.agent.name;
          if (el.avText) el.avText.textContent = res.agent.name.trim().charAt(0);
          el.sub.textContent = 'وكيل زيون · ' + (res.agent.dialect === 'saudi' ? 'لهجة سعودية' : 'متاح الآن');
        }
        return loadLiveKitSdk().then(function (LK) { return joinRoom(LK, res); });
      })
      .then(function () {
        state.live = true;
        state.busy = false;
        startTimer();
        setPhase('connected', strings.connected);
        msg('sys', 'متصل — تحدث مباشرة وسيرد الوكيل بصوته');
        startTranscriptPolling(state.liveCallId);
      })
      .catch(function (err) {
        state.busy = false;
        liveStop(false);
        resetUI();
        showError((err && err.message) || strings.error);
      });
  }

  function endCall() {
    var had = state.live;
    liveStop(false);
    cleanup();
    resetUI();
    if (had) msg('sys', strings.ended);
  }

  /* ================= الأحداث ================= */
  btn.addEventListener('click', function () {
    var open = panel.classList.toggle('open');
    btn.classList.toggle('on', open);
  });
  el.close.addEventListener('click', function () {
    if (state.callId || state.live) endCall();
    else { panel.classList.remove('open'); btn.classList.remove('on'); }
  });
  el.startBtn.addEventListener('click', startCall);
  el.end.addEventListener('click', endCall);

  // الكتم: يوقف مسار الميكروفون في غرفة LiveKit (لا يُرسل صوت للوكيل)
  el.mute.addEventListener('click', function () {
    state.muted = !state.muted;
    el.mute.classList.toggle('on', state.muted);
    if (state.lkRoom) {
      state.lkRoom.localParticipant.setMicrophoneEnabled(!state.muted).catch(function () {});
      setPhase(state.muted ? 'connected' : 'listening', state.muted ? 'الميكروفون مكتوم' : strings.listening);
    }
    if (state.mediaStream) {
      state.mediaStream.getAudioTracks().forEach(function (t) { t.enabled = !state.muted; });
    }
    if (state.muted) { stopListening(); if (!state.lkRoom) setPhase('connected', 'الميكروفون مكتوم'); }
    else if (state.callId) { startListening(); }
  });

  // زر الميكروفون: حالة الاستماع (إيقاف/تشغيل يدوي للاستماع)
  el.mic.addEventListener('click', function () {
    if (!state.callId) { startCall(); return; }
    if (state.recognitionActive) { stopListening(); setPhase('connected', strings.connected); }
    else startListening();
  });

  // إرسال نصي — في مكالمة LiveKit يُرسل عبر قناة البيانات إلى الوكيل نفسه
  el.input.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var v = el.input.value.trim();
    if (!v) return;
    el.input.value = '';
    if (state.live && state.liveRoom) {
      api('/api/widget/public', { token: token, action: 'livekit_text', room_name: state.liveRoom, text: v })
        .then(function (res) {
          if (res && res.error) showError(res.error);
        })
        .catch(function () { showError(strings.offline); });
      return;
    }
    turn(v);
  });

  // إعادة المحاولة
  el.retry.addEventListener('click', function () { hideError(); if (!state.callId) startCall(); });

  // إيقاف كامل عند مغادرة الصفحة
  window.addEventListener('beforeunload', function () { if (state.callId || state.live) endCall(); });
  // تنظيف عند إخفاء التبويب (توفير CPU)
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && state.callId && state.muted) stopListening();
  });
})();
