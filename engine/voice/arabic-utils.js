/**
 * أدوات نص عربي لمكالمة صوتية: تحويل الأرقام المنطوقة، استخراج رقم الجوال،
 * كشف التحية وطلب الموظف، ورفض النص المشوّش.
 *
 * السبب: المتصل السعودي يقول «صفر خمسة واحد وثلاثين...» أو «خمسة وثلاثين».
 * بدون تحويل، يفشل الوكيل في تسجيل رقم الجوال ويعيد السؤال.
 */

const ARABIC_INDIC = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

/** حروف عربية موحّدة + أرقام لاتينية، بلا تشكيل ولا علامات. */
export function normalizeArabicText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[٠-٩]/g, (d) => ARABIC_INDIC[d] || d)
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** كلمات الأرقام المفردة (مذكّر ومؤنّث). */
const DIGIT_WORDS = {
  صفر: 0, زيرو: 0, واحد: 1, وحده: 1, واحدة: 1, احد: 1, احدى: 1,
  اثنين: 2, اثنان: 2, اثنتين: 2, ثنتين: 2, ثلاثه: 3, ثلاث: 3,
  اربعه: 4, اربع: 4, خمسه: 5, خمس: 5, سته: 6, ست: 6,
  سبعه: 7, سبع: 7, ثمانيه: 8, ثمان: 8, تسعه: 9, تسع: 9,
};

/** أرقام أكبر من 9. */
const NUMBER_WORDS = {
  عشره: 10, عشر: 10,
  احدعشر: 11, 'احد عشر': 11, اثناعشر: 12, 'اثنا عشر': 12,
  ثلاثهعشر: 13, اربعهعشر: 14, خمسهعشر: 15, ستهعشر: 16, سبعهعشر: 17, ثمانيهعشر: 18, تسعهعشر: 19,
  عشرين: 20, ثلاثين: 30, اربعين: 40, خمسين: 50, ستين: 60, سبعين: 70, ثمانين: 80, تسعين: 90,
  ميه: 100, مئه: 100, مايه: 100, ميتين: 200, مئتين: 200,
  ثلاثميه: 300, اربعميه: 400, خمسميه: 500, ستميه: 600, سبعميه: 700, ثمانميه: 800, تسعميه: 900,
  الف: 1000, الفين: 2000,
};

/** يحوّل كلمة إلى رقم، أو null. */
function wordToNumber(token) {
  const word = String(token || '').replace(/^و/, '');
  if (!word) return null;
  if (Object.prototype.hasOwnProperty.call(DIGIT_WORDS, word)) return DIGIT_WORDS[word];
  if (Object.prototype.hasOwnProperty.call(NUMBER_WORDS, word)) return NUMBER_WORDS[word];
  if (/^\d+$/.test(word)) return Number(word);
  return null;
}

/**
 * كل الأرقام في النص بالترتيب، مدموجة كسلسلة أرقام.
 * «صفر خمسة واحد وثلاثين 4» → "051304"
 */
export function digitsFromSpeech(text) {
  const norm = normalizeArabicText(text);
  if (!norm) return '';
  const tokens = norm.split(' ');
  const parts = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    // أرقام مكتوبة: نحفظها كما هي (لا نضيّع الصفر في البداية)
    if (/^\d+$/.test(token)) { parts.push(token); continue; }
    // «احد عشر» مكتوبة كلمتين
    if (Object.prototype.hasOwnProperty.call(NUMBER_WORDS, `${token} ${tokens[i + 1] || ''}`)) {
      parts.push(String(NUMBER_WORDS[`${token} ${tokens[i + 1]}`]));
      i += 1;
      continue;
    }
    const value = wordToNumber(token);
    if (value == null) continue;
    parts.push(String(value));
  }
  return parts.join('');
}

/** يوحّد رقم جوال سعودي إلى 05XXXXXXXX، أو null إن لم يكن صالحاً. */
export function normalizeSaudiPhone(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('00966')) digits = digits.slice(5);
  else if (digits.startsWith('966')) digits = digits.slice(3);
  if (/^5\d{8}$/.test(digits)) return `0${digits}`;
  if (/^05\d{8}$/.test(digits)) return digits;
  return null;
}

/**
 * يستخرج رقم جوال من كلام منطوق أو مكتوب.
 * يجرّب كل نافذة رقمية صالحة (05… أو 9665…): جملة مثل «الخميس الساعة 7
 * ورقمي 0531243001» تحتوي رقمين، فلا يصح تحويل الجملة كلها إلى رقم واحد.
 */
export function extractSaudiPhone(text) {
  const direct = normalizeSaudiPhone(text);
  if (direct) return direct;
  const stream = `${String(text || '').replace(/\D/g, '')} ${digitsFromSpeech(text)}`;
  // نفحص كل موضع بداية: مطابقة غير متداخلة كانت تأخذ «505312430» (9 أرقام)
  // وتترك «0531243001» الصحيح خلفها.
  const candidates = [];
  for (let i = 0; i < stream.length; i++) {
    const window = stream.slice(i).match(/^(?:00966|966)?(?:0)?5\d{8}/);
    if (window) candidates.push(window[0]);
  }
  // الأرجح: الأطول ثم الأحدث في الكلام
  candidates.sort((a, b) => b.length - a.length);
  for (const candidate of candidates) {
    const phone = normalizeSaudiPhone(candidate);
    if (phone) return phone;
  }
  return null;
}

const SPOKEN_DIGITS = ['صفر', 'واحد', 'اثنين', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'];

/** يقرأ رقم الجوال كلمات، لتأكيده على المتصل بلا لبس: '05' → 'صفر خمسة'. */
export function phoneToSpeech(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.split('').map((d) => SPOKEN_DIGITS[Number(d)] || '').filter(Boolean).join(' ');
}

const YES_WORDS = /^(نعم|نعمه|ايوه|ايوا|ايه|اجل|بلى|صح|صحيح|اكيد|مؤكد|موافق|تمام|اوكي|اوك|yes|yeah|yep)(?=\s|$)/;
const NO_WORDS = /^(لا|لأ|كلا|غلط|خطا|مو|مب|مش|انتظر|اصبر|عدل|تعدل|اعدل)(?=\s|$)/;

/** جواب المتصل على سؤال التأكيد: 'yes' أو 'no' أو null إن لم يكن جواباً واضحاً. */
export function detectConfirmation(text) {
  const norm = normalizeArabicText(text);
  if (!norm) return null;
  if (NO_WORDS.test(norm)) return 'no';
  if (YES_WORDS.test(norm)) return 'yes';
  // «مو صح» و«مب صحيح» تصل بصور مختلفة بعد التطبيع
  if (/^مو\s+(صح|صحيح|كذا)/.test(norm)) return 'no';
  if (/^مب\s+(صح|صحيح|كذا)/.test(norm)) return 'no';
  return null;
}

/** نص مشوّش أو ضجيج: بلا حروف، أو حرف واحد مكرر، أو كلمة واحدة قصيرة. */
export function looksLikeNoise(text) {
  const norm = normalizeArabicText(text);
  if (!norm) return true;
  if (!/\p{L}/u.test(norm)) return true;
  if (/(\p{L})\1{3,}/u.test(norm)) return true;
  const words = norm.split(' ').filter(Boolean);
  if (words.length === 1 && words[0].length <= 1) return true;
  return false;
}

const GREETING_START = /^(السلام عليكم|سلام عليكم|السلام|سلام|هلا والله|هلا|حياك الله|حياكم الله|اهلا وسهلا|اهلا|اهلين|مرحبا|صباح الخير|مساء الخير|كيف حالك|كيف الحال|كيفك|شلونك|عساك بخير|طاب يومك)(?=\s|$)/;

/** تحية وحدها أو تحية + سؤال حال — لا تحتاج ردّاً كاملاً من النموذج. */
export function isGreetingOnly(text) {
  const norm = normalizeArabicText(text);
  if (!norm) return false;
  if (!GREETING_START.test(norm)) return false;
  const words = norm.split(' ').filter(Boolean);
  if (words.length > 6) return false;
  // «كم» داخل «عليكم» ليست سؤالاً — نطابقها كلمة مستقلة
  return !/حجز|موعد|سعر|وين|متى|خدم|استشار|دوام|فاتوره|شكوى/.test(norm)
    && !/(^|\s)كم(\s|$)/.test(norm);
}

export function hasGreeting(text) {
  return GREETING_START.test(normalizeArabicText(text));
}

/** نية الحجز أو الموعد. */
export function hasBookingIntent(text) {
  return /حجز|احجز|أحجز|موعد|مواعيد|استشار|كشف|جلسه|جلسة/.test(normalizeArabicText(text));
}

/** طلب موظف بشري أو تحويل. */
export function hasHumanRequest(text) {
  return /موظف|بشري|انسان|إنسان|مختص|احد يتكلم|أحد يتكلم|تحويل|حولني|حولني/.test(normalizeArabicText(text));
}

const DAY_WORDS = /(اليوم|بكره|بكرة|غدا|غداً|بعد بكره|بعد بكرة|السبت|الاحد|الأحد|الاثنين|الإثنين|الثلاثاء|الاربعاء|الأربعاء|الخميس|الجمعه|الجمعة)/;

/** عبارة التاريخ كما قالها المتصل. */
export function detectDatePhrase(text) {
  const norm = normalizeArabicText(text);
  const match = norm.match(DAY_WORDS);
  return match ? match[0] : null;
}

const PERIOD_WORDS = /(الصبح|صباح|الظهر|العصر|المغرب|المساء|مساء|الليل|الفجر)/;

/** عبارة الوقت كما قالها المتصل، مثل «الساعة 5 مساء» أو «خمس العصر». */
export function detectTimePhrase(text) {
  const norm = normalizeArabicText(text);
  const withHour = norm.match(/(?:الساعه|الساعة)\s*([0-9]{1,2}|[^\s,.]{2,12})(?:\s*(الصبح|صباح|الظهر|العصر|المغرب|المساء|مساء|الليل))?/);
  if (withHour) return withHour[0];
  const period = norm.match(PERIOD_WORDS);
  const digits = norm.match(/[0-9]{1,2}/);
  if (period && digits) return `${digits[0]} ${period[0]}`;
  // «العصر» أو «بكرة العصر» بلا رقم: نحفظ الفترة كوقت مبدئي
  if (period) return period[0];
  return null;
}
