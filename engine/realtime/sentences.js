/**
 * SentenceAssembler — تحويل بث الرموز (tokens) إلى مقاطع كلام جاهزة لـTTS
 * أثناء التوليد، لا بعد اكتماله.
 *
 * قيود Orpheus العربية السعودية:
 *  - حد 200 حرف لكل طلب (نقصّه هامشاً افتراضياً 180 لتجنّب 400 من المزود).
 *  - لا يوجد بث صوتي أصلي ⇒ التقسيم هنا هو الذي يجعل «أول صوت» يبدأ مبكراً.
 *
 * القواعد:
 *  - يُصدر مقطعاً عند علامة نهاية (.!?؟۔) أو عند فاصلة مع تجاوز minChars.
 *  - يقصّ الحدود بحد أقصى maxChars عند حدود الكلمات (لا يقطع كلمة).
 *  - flush() يُصدر الباقي عند نهاية البث أو قبل الإلغاء.
 *  - ترتيب المقاطع مضمون لأنه مصفوفة تخرج بالتسلسل.
 */

const STRONG_END = /[.!?؟۔\n]/;
const SOFT_END = /[،,;؛:]/;

export function trimSegment(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function splitAtWordBoundary(text, maxChars) {
  const out = [];
  let rest = text;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(' ', maxChars);
    if (cut < Math.floor(maxChars * 0.5)) cut = maxChars;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

export class SentenceAssembler {
  /**
   * @param {{maxChars?: number, minChars?: number, firstMinChars?: number}} options
   * firstMinChars: حد أدنى أقصر للمقطع **الأول** فقط — يسمح بنطق مقدمة قصيرة
   * («أبشر»، «ولا يهمك») قبل اكتمال بقية الرد، فيتقدّم أول صوت مئات الأجزاء من الثانية.
   */
  constructor({ maxChars = 180, minChars = 12, firstMinChars, firstMaxChars, mergeFirstUnder = 0 } = {}) {
    this.maxChars = maxChars;
    this.minChars = minChars;
    this.firstMinChars = Number.isFinite(firstMinChars) ? Math.max(1, firstMinChars) : minChars;
    // دمج المقطع الأول إن كان أقصر من هذا الحد مع ما بعده: «أبشر.» وحدها
    // تُسمع كأنها الرد كامل. الدمج يجعل أول مقطع جملة كاملة. الافتراضي 0 = بلا دمج.
    this.mergeFirstUnder = Number.isFinite(mergeFirstUnder) && mergeFirstUnder > 0 ? Math.floor(mergeFirstUnder) : 0;
    // سقف طول المقطع الأول: جملة طويلة بلا فاصلة كانت تؤجّل أول صوت حتى
    // اكتمال 180 حرفاً + توليدها. قصّها عند أول كلمة بعد 56 حرفاً يُسمع الوكيل
    // أسرع بلا أن يُقطع في منتصف كلمة، وبقيّة الجملة تكمل في المقطع التالي.
    this.firstMaxChars = Number.isFinite(firstMaxChars) && firstMaxChars > 0 ? Math.floor(firstMaxChars) : null;
    this.buffer = '';
    this.index = 0;
    this.closed = false;
  }

  /**
   * حدّ قصّ مبكّر للمقطع الأول فقط (عند مسافة، لا داخل كلمة).
   * يعيد -1 إن لم يكن القصّ ممكناً الآن.
   */
  _firstCutBoundary(offset = 0) {
    if (this.index !== 0 || !this.firstMaxChars) return -1;
    if (this.buffer.length <= this.firstMaxChars) return -1;
    const minPiece = Math.max(12, this.firstMinChars, offset);
    const before = this.buffer.lastIndexOf(' ', this.firstMaxChars);
    if (before >= minPiece) return before;
    if (offset > 0) return -1; // لا نُعيد نفس الحد مرتين (حلقة لا نهائية)
    const after = this.buffer.indexOf(' ', this.firstMaxChars);
    if (after > 0 && after <= this.maxChars) return after;
    return -1;
  }

  /**
   * يضيف رمزاً ويعيد المقاطع الجاهزة (قد تكون فارغة).
   * المقطع الأقصر من minChars لا يُصدر — نمتد لما بعده، والبحث يبدأ بعد الحد
   * السابق كي لا نعيد اكتشاف نفس علامة الوقف (حلقة لا نهائية).
   */
  push(token) {
    if (this.closed) return [];
    this.buffer += String(token == null ? '' : token);
    const ready = [];
    let searchFrom = 0;
    for (;;) {
      let boundary = this._boundary(searchFrom);
      if (boundary < 0) {
        boundary = this._firstCutBoundary(searchFrom);
        if (boundary < 0) break;
      }
      const piece = trimSegment(this.buffer.slice(0, boundary + 1));
      const rest = this.buffer.slice(boundary + 1);
      const minAllowed = this.index === 0 ? this.firstMinChars : this.minChars;
      if (this.index === 0 && this.mergeFirstUnder && piece.length < this.mergeFirstUnder && rest.trim()) {
        // مقدمة قصيرة («أبشر.») — نمتد لحد الجملة التالي كي يُسمع الرد كاملاً
        searchFrom = boundary + 1;
        continue;
      }
      if (piece.length >= minAllowed && piece.length <= this.maxChars) {
        this.buffer = rest;
        if (piece) ready.push({ index: this.index++, text: piece });
        searchFrom = 0;
        if (!this.buffer) break;
      } else {
        if (!rest.trim()) break; // لا نص بعد علامة الوقف — انتظر مزيداً من البث
        searchFrom = boundary + 1;
      }
    }
    // تجاوز الحد دون علامة: اقصص عند حدود الكلمات الآن
    while (this.buffer.length > this.maxChars) {
      const parts = splitAtWordBoundary(this.buffer, this.maxChars);
      const first = parts.shift();
      this.buffer = parts.join(' ');
      if (first) ready.push({ index: this.index++, text: first });
      searchFrom = 0;
    }
    return ready;
  }

  /** موضع أول حد جملة مسموح بدءاً من offset، أو -1. */
  _boundary(offset = 0) {
    const minAllowed = this.index === 0 ? this.firstMinChars : this.minChars;
    for (let i = offset; i < this.buffer.length; i += 1) {
      const ch = this.buffer[i];
      const next = this.buffer[i + 1];
      if (STRONG_END.test(ch)) return i;
      if (SOFT_END.test(ch) && i + 1 >= minAllowed && next === ' ') return i;
    }
    return -1;
  }

  /** يُصدر الباقي (نهاية البث). لا يُصدر نصاً أقصر من 2 أحرف. */
  flush() {
    this.closed = true;
    const rest = trimSegment(this.buffer);
    this.buffer = '';
    if (!rest || rest.length < 2) return [];
    const ready = splitAtWordBoundary(rest, this.maxChars).map((text) => ({ index: this.index++, text }));
    return ready;
  }
}

/** مساعد: تحويل نص كامل إلى مقاطع فورية (يستخدمه مسار الأدوات والتسجيل). */
export function assembleFromText(text, options = {}) {
  const assembler = new SentenceAssembler(options);
  const ready = assembler.push(text);
  return [...ready, ...assembler.flush()];
}

export default { SentenceAssembler, assembleFromText, trimSegment };
