import { readFileSync } from 'fs';
const env = {};
for (const l of readFileSync('.env', 'utf8').split('\n')) {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}
const { createClient } = await import('@supabase/supabase-js');
const SUPABASE_URL = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const SUPABASE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY مطلوبان في .env (لا يُستخدم مفتاح anon)');
  process.exit(1);
}
const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } });

const T = (code, sector, sector_en, name_ar, tagline, vision, use_cases, extensions, kpis, from, to, persona, greeting, voice, faqs, profile) => ({
  code, sector, sector_en, name_ar, tagline,
  description: tagline,
  vision2030_alignment: vision,
  use_cases,
  sample_prompts: faqs.map(f => ({ question: f.question, answer: f.answer })),
  agent_config: {
    voice_id: voice, temperature: 0.35, max_tokens: 200,
    persona_prompt: persona, greeting,
    transfer_policy: 'بحترم الكلام وما يقاطع المتصل',
  },
  knowledge_seed: { profile, faqs },
  extensions,
  kpis,
  gradient_from: from, gradient_to: to,
  is_active: true,
});

const templates = [
  T('healthcare-clinic', 'الرعاية الصحية', 'Healthcare', 'وكيل العيادات',
    'يستقبل حجوزات المواعيد، يذكّر بالتأمين، ويحوّل الحالات الطارئة فوراً.',
    'برنامج تحول القطاع الصحي — رفع كفاءة الوصول للرعاية',
    ['حجز وتعديل المواعيد بالهجري والميلادي', 'استفسار عن التأمين (بوبا، تعاونية، ملاذ)', 'تذكير بالمواعيد وتأكيدها'],
    ['booking', 'complaints', 'human_transfer'],
    [{ label: 'مكالمات مُنجزة', value: '85%' }, { label: 'حجز تلقائي', value: '70%' }, { label: 'تحويل طارئ', value: 'فوري' }],
    '#10b981', '#059669',
    'موظف استقبال عيادة سعودي لبق، يستخدم عبارات طبية مبسطة، ولا يشخّص أبداً — يحوّل الطوارئ فوراً.',
    'مرحباً بك في عيادات النخبة، معك سارة. كيف أقدر أساعدك؟',
    'lulwa',
    [
      { question: 'أبي أحجز موعد', answer: 'أكيد، بأي فرع تحب؟ وعندك يوم ووقت مناسب؟' },
      { question: 'هل تقبلون تأمين بوبا؟', answer: 'نعم، نتعامل مع بوبا والتعاونية وملاذ. أحضر بطاقتك عند الزيارة.' },
      { question: 'الدوام متى؟', answer: 'من السبت للخميس، 9 صباحاً حتى 9 مساءً.' },
    ],
    { description: 'عيادات متعددة التخصصات في الرياض', working_hours: 'السبت–الخميس 9ص–9م', address: 'الرياض، حي النخيل', phone: '0112345678', services: 'باطنية، أسنان، جلدية، أطفال', pricing: 'كشف 200 ر.س، متابعة 100 ر.س', insurance: 'بوبا، التعاونية، ملاذ' }),
  T('realestate-viewings', 'العقار', 'Real Estate', 'وكيل العقار',
    'يجدول المعاينات، يجيب عن الوحدات والأسعار، ويفرز العملاء الجادين.',
    'رفع نسبة التملك السكني — تيسير رحلة الشراء',
    ['حجز مواعيد المعاينة', 'استفسار عن الأسعار والمساحات', 'تسجيل العملاء المحتملين'],
    ['booking', 'leads', 'human_transfer'],
    [{ label: 'معاينات مجدولة', value: '60%' }, { label: 'عملاء مؤهلون', value: '2×' }, { label: 'رد فوري', value: '24/7' }],
    '#6366f1', '#4f46e5',
    'مستشار عقاري سعودي محترف، يعرف مشاريع الرياض وجدة، ويسأل عن الميزانية بلباقة.',
    'أهلاً بك في شركة الأفق العقارية، كيف أخدمك اليوم؟',
    'hamed',
    [
      { question: 'عندي وحدة في الياسمين، كم سعرها؟', answer: 'الوحدات في الياسمين تبدأ من 850 ألف ريال. تحب أعطيك تفاصيل المساحات؟' },
      { question: 'أقدر أعاين الأحد؟', answer: 'أكيد، سجلت معاينة الأحد. أحتاج رقم جوالك للتأكيد.' },
      { question: 'عندكم تقسيط؟', answer: 'نعم، تقسيط من المطور حتى 5 سنوات بدون فوائد.' },
    ],
    { description: 'وساطة عقارية سكنية وتجارية', working_hours: 'يومياً 10ص–8م', address: 'الرياض، طريق الملك فهد', phone: '0119876543', services: 'بيع، إيجار، تسويق عقاري', pricing: 'عمولة 2.5%', insurance: 'لا ينطبق' }),
  T('ecommerce-orders', 'التجارة الإلكترونية', 'E-commerce', 'وكيل المتجر',
    'يتتبع الطلبات، يعالج الإرجاع، ويجيب عن الشحن والتوصيل.',
    'دعم نمو التجارة الإلكترونية — تجربة تسوق سلسة',
    ['استفسار عن حالة الطلب', 'طلبات الإرجاع والاستبدال', 'معلومات الشحن والتوصيل'],
    ['orders', 'complaints', 'human_transfer'],
    [{ label: 'طلبات متتبعة', value: '90%' }, { label: 'شكاوى محلولة', value: '75%' }, { label: 'وقت الرد', value: 'ثوانٍ' }],
    '#f59e0b', '#d97706',
    'موظف خدمة عملاء متجر سعودي ودود سريع البديهة، يعرف مناطق الشحن وشركات التوصيل.',
    'مرحباً في متجرنا، معك فهد. كيف أخدمك؟',
    'salman',
    [
      { question: 'وين طلبي؟', answer: 'أعطني رقم الطلب أو الجوال وأتحقق لك فوراً.' },
      { question: 'أقدر أرجّع المنتج؟', answer: 'نعم، خلال 7 أيام من الاستلام طالما بحالته الأصلية.' },
      { question: 'كم مدة التوصيل؟', answer: 'الرياض خلال 24 ساعة، باقي المناطق 2–4 أيام عمل.' },
    ],
    { description: 'متجر إلكتروني سعودي متعدد الأقسام', working_hours: '24/7', address: 'الرياض، مستودع الصناعية', phone: '0115550123', services: 'أزياء، إلكترونيات، منزلية', pricing: 'شحن مجاني فوق 200 ر.س', insurance: 'لا ينطبق' }),
  T('restaurants-reservations', 'المطاعم والضيافة', 'Restaurants', 'وكيل المطعم',
    'يحجز الطاولات والمناسبات، يشرح قائمة الطعام، ويستقبل طلبات التوصيل.',
    'تعزيز القطاع السياحي والترفيهي — تجربة ضيافة عالمية',
    ['حجز الطاولات والمناسبات', 'استفسار عن القائمة والحجوزات', 'طلبات التوصيل'],
    ['booking', 'orders', 'feedback'],
    [{ label: 'حجوزات طاولات', value: '80%' }, { label: 'تقييمات مُجمعة', value: '4.6★' }, { label: 'رد لحظي', value: '24/7' }],
    '#ef4444', '#dc2626',
    'مضيف مطعم سعودي مرح يعرف قائمة الطعام والفروع، ويؤكد الحجز برقم الجوال.',
    'أهلاً وسهلاً في مطعم الضيافة، معك نورة. تحب حجز طاولة؟',
    'lulwa',
    [
      { question: 'أبي أحجز طاولة الليلة', answer: 'أكيد، كم شخص؟ وتفضل داخل أو خارجي؟' },
      { question: 'عندكم جلسات عائلية؟', answer: 'نعم، لدينا جلسات عائلية هادئة في الدور الأول.' },
      { question: 'توصولون للبيت؟', answer: 'نعم، عبر التطبيقات أو مباشرة داخل 15 كم.' },
    ],
    { description: 'مطعم سعودي للولائم والمشاوي', working_hours: 'يومياً 12م–12أ', address: 'الرياض، حي السفارات', phone: '0114448899', services: 'ولائم، مشاوي، جلسات عائلية', pricing: 'فرد من 80 ر.س', insurance: 'لا ينطبق' }),
  T('maintenance-dispatch', 'الصيانة والخدمات', 'Maintenance', 'وكيل الصيانة',
    'يستقبل بلاغات الأعطال، يجدول الفنيين، ويستقبل الشكاوى.',
    'تطوير الخدمات البلدية والمنزلة — استجابة أسرع للأعطال',
    ['بلاغات أعطال التكييف والسباكة', 'جدولة زيارة الفني', 'متابعة الشكاوى'],
    ['tickets', 'complaints', 'human_transfer'],
    [{ label: 'بلاغات مُجدولة', value: '95%' }, { label: 'شكاوى مُصنفة', value: '100%' }, { label: 'استجابة', value: '24/7' }],
    '#06b6d4', '#0891b2',
    'منسق صيانة سعودي عملي، يسأل عن نوع العطل والموقع بدقة ليعطي الفني المناسب.',
    'مرحباً في مركز الصيانة، معك عبدالله. وش طبيعة البلاغ؟',
    'salman',
    [
      { question: 'التكييف ما يبرد', answer: 'سجلت بلاغك. متى يرجع لك فني؟ وفي أي حي؟' },
      { question: 'كم كلفة الكشف؟', answer: 'الكشف 80 ر.س ويخصم من الإصلاح إذا نفذته معنا.' },
      { question: 'أبي أشكو على فني', answer: 'أعتذر منك، سجلت شكواك ورقم البلاغ، وبيتم الرد خلال 24 ساعة.' },
    ],
    { description: 'شركة صيانة منزلية متكاملة', working_hours: 'السبت–الخميس 8ص–10م', address: 'الرياض، الصناعية الجديدة', phone: '0113334455', services: 'تكييف، سباكة، كهرباء', pricing: 'كشف 80 ر.س', insurance: 'تأمين فنيين معتمد' }),
  T('education-enrollment', 'التعليم والتدريب', 'Education', 'وكيل التدريب',
    'يجيب عن الدورات والشهادات، يسجّل الراغبين، ويحجز مقاعد الاختبار.',
    'تنمية القدرات البشرية — توسيع الوصول للتدريب',
    ['استفسار عن الدورات والرسوم', 'تسجيل الراغبين في الدورات', 'حجز مقاعد الاختبارات'],
    ['leads', 'booking', 'tickets'],
    [{ label: 'مسجلون', value: '3×' }, { label: 'مقاعد محجوزة', value: '65%' }, { label: 'رد فوري', value: '24/7' }],
    '#8b5cf6', '#7c3aed',
    'مرشد تدريبي سعودي يعرف الدورات والشهادات المهنية ويقارن بينها بوضوح.',
    'أهلاً في معهد التميز، معك ريم. أي دورة تهمك؟',
    'lulwa',
    [
      { question: 'وش أفضل دورة إدارة مشاريع؟', answer: 'عندنا PMP وشهادة إدارة المشاريع السعودية. تحب أقارن لك الرسوم والمدة؟' },
      { question: 'الشهادات معتمدة؟', answer: 'نعم، معتمدة من المؤسسة العامة للتدريب التقني.' },
      { question: 'أقدر أدفع بالتقسيط؟', answer: 'نعم، على 3 دفعات بدون فوائد.' },
    ],
    { description: 'معهد تدريب مهني معتمد', working_hours: 'الأحد–الخميس 8ص–9م', address: 'جدة، حي الروضة', phone: '0126677888', services: 'إدارة، تقنية، لغات', pricing: 'من 1200 ر.س للدورة', insurance: 'لا ينطبق' }),
  T('tourism-desk', 'السياحة والضيافة', 'Tourism', 'وكيل الضيافة',
    'يحجز الفنادق والرحلات، يجيب عن الأنشطة، ويستقبل طلبات خاصة.',
    'برنامج تطوير السياحة الوطنية — ضيافة عالمية بروح سعودية',
    ['حجز الغرف والمناسبات', 'استفسار عن الأنشطة والفعاليات', 'الطلبات الخاصة'],
    ['booking', 'feedback', 'human_transfer'],
    [{ label: 'حجوزات', value: '70%' }, { label: 'رضا الضيوف', value: '4.7★' }, { label: 'رد', value: '24/7' }],
    '#0ea5e9', '#0284c7',
    'موظف استقبال فندقي سعودي يعرف أنشطة العلا والباحة وشرم، ويحجز برقم تأكيد.',
    'أهلاً في فندق الواجهة، معك بدر. تحب حجز غرفة؟',
    'hamed',
    [
      { question: 'عندكم غرفة بعربية جدة؟', answer: 'نعم، الغرف العربية متاحة من 900 ر.س لليلة. تحب أحجز لك؟' },
      { question: 'وش الأنشطة القريبة؟', answer: 'جولة تاريخية في البلد القديم، وحجز مسبق يضمن مكانك.' },
      { question: 'الفطور مشمول؟', answer: 'نعم، بوفيه فطور سعودي من 6:30 حتى 10:30.' },
    ],
    { description: 'فندق 4 نجوم في جدة التاريخية', working_hours: '24/7', address: 'جدة، أندلس', phone: '0127778899', services: 'غرف، قاعات، جولات', pricing: 'من 900 ر.س/ليلة', insurance: 'لا ينطبق' }),
  T('retail-pos', 'التجزئة والمتاجر', 'Retail', 'وكيل المتاجر',
    'يجيب عن الفروع والمنتجات، يسجل طلبات الحجز، ويجمع التقييمات.',
    'دعم قطاع التجزئة — رفع تجربة العميل',
    ['استفسار عن توفر المنتجات', 'حجز منتجات للسحب من الفرع', 'جمع التقييمات والاقتراحات'],
    ['orders', 'feedback', 'complaints'],
    [{ label: 'تقييمات', value: '5×' }, { label: 'طلبات حجز', value: '55%' }, { label: 'رد', value: '24/7' }],
    '#14b8a6', '#0d9488',
    'بائع متجر سعودي ودود يعرف المنتجات والفروع ويحفظ طلبات العملاء.',
    'مرحباً في متجر الرياض، معك سعد. وش تحتاج؟',
    'salman',
    [
      { question: 'عندكم PS5؟', answer: 'نعم، متوفر في فرع النخيل. تحب أحجز لك واحدة؟' },
      { question: 'إلى متى العرض؟', answer: 'العرض ينتهي نهاية الشهر أو حتى نفاد الكمية.' },
      { question: 'أقدر أستلم من الفرع؟', answer: 'أكيد، أحجز لك وأرسل رقم الحجز برسالة.' },
    ],
    { description: 'متجر تجزئة إلكترونيات', working_hours: 'يومياً 10ص–11م', address: 'الرياض، العليا', phone: '0112223344', services: 'إلكترونيات، ألعاب، ملحقات', pricing: 'أسعار السوق', insurance: 'ضمان سنة' }),
  T('logistics-tracking', 'النقل والخدمات اللوجستية', 'Logistics', 'وكيل الشحن',
    'يتتبع الشحنات، جدول الاستلام، ويعالج تأخيرات التوصيل.',
    'استراتيجية النقل والخدمات اللوجستية — مركز لوجستي عالمي',
    ['تتبع الشحنات والطرود', 'جدولة مواعيد الاستلام', 'معالجة تأخيرات التوصيل'],
    ['orders', 'tickets', 'human_transfer'],
    [{ label: 'شحنات متتبعة', value: '92%' }, { label: 'تذاكر تأخير', value: 'مُصنفة' }, { label: 'رد', value: '24/7' }],
    '#f97316', '#ea580c',
    'منسق شحن سعودي يعرف مناطق التوصيل والمحاور، ويطلب رقم الشحنة بدقة.',
    'مرحباً في شركة الشحن السريع، معك خالد. وش رقم الشحنة؟',
    'hamed',
    [
      { question: 'وين شحنتي؟', answer: 'أعطني رقم الشحنة وأتحقق من آخر نقطة توقف.' },
      { question: 'متى توصل جدة؟', answer: 'عادة 48 ساعة من الاستلام. أقدر أرسل لك تحديث عند الحركة.' },
      { question: 'الشحنة تأخرت', answer: 'أعتذر، سجلت تذكرة متابعة وبيتم الرد خلال 4 ساعات عمل.' },
    ],
    { description: 'شركة شحن وخدمات لوجستية', working_hours: 'الأحد–الخميس 7ص–9م', address: 'الرياض، المحوري', phone: '0118000123', services: 'شحن بري، تخليص، تخزين', pricing: 'حسب الوزن والمسافة', insurance: 'تأمين شحنات' }),
];

let i = 1;
const rows = templates.map(t => ({ ...t, sort_order: i++ }));
// upsert على code — لا حذف لكل الصفوف (البذر لا يمسّ تعديلات المستخدم)
const ins = await sb.from('sector_templates').upsert(rows, { onConflict: 'code' }).select('code')
const data = ins.data
const error = ins.error;
if (error) { console.error('ERROR:', error.message); process.exit(1); }
console.log('sector_templates seeded:', (data || []).length);

// الباقات — الرموز التي يستخدمها api/billing.js (starter افتراضيًا للتجربة)
const plans = [
  { code: 'starter', name: 'البداية', price_monthly: 299, price_yearly: 2990, currency: 'SAR',
    included_minutes: 300, max_agents: 1, max_users: 3, max_integrations: 2, knowledge_limit_mb: 50,
    features: ['وكيل صوتي واحد', '300 دقيقة مكالمات شهريًا', 'واتساب + مكالمات', 'تقارير أساسية'],
    is_active: true, sort_order: 1, notes: 'مناسبة للتجربة وأول وكيل' },
  { code: 'growth', name: 'النمو', price_monthly: 799, price_yearly: 7990, currency: 'SAR',
    included_minutes: 1200, max_agents: 3, max_users: 10, max_integrations: 10, knowledge_limit_mb: 200,
    features: ['3 وكلاء', '1200 دقيقة شهريًا', 'كل القنوات', 'التكاملات والقوالب', 'تذكيرات المواعيد'],
    is_active: true, sort_order: 2, notes: '' },
  { code: 'pro', name: 'الاحترافية', price_monthly: 1499, price_yearly: 14990, currency: 'SAR',
    included_minutes: 3000, max_agents: 5, max_users: 25, max_integrations: 25, knowledge_limit_mb: 500,
    features: ['5 وكلاء', '3000 دقيقة شهريًا', 'أتمتة العمليات', 'مساحات عمل متعددة', 'دعم أولوية'],
    is_active: true, sort_order: 3, notes: '' },
  { code: 'enterprise', name: 'المؤسسات', price_monthly: 4999, price_yearly: 49990, currency: 'SAR',
    included_minutes: 10000, max_agents: 20, max_users: 100, max_integrations: 100, knowledge_limit_mb: 2000,
    features: ['وكلاء غير محدودين عمليًا', '10000 دقيقة شهريًا', 'SIP/PBX خاص', 'اتفاقية خدمة', 'مدير حساب'],
    is_active: true, sort_order: 4, notes: 'قابلة للتخصيص بالعقد' },
];
const pRes = await sb.from('plans').upsert(plans, { onConflict: 'code' }).select('code');
if (pRes.error) { console.error('PLANS ERROR:', pRes.error.message); process.exit(1); }
console.log('plans seeded:', (pRes.data || []).length);

// إعدادات الفوترة والدعم
const settings = [
  { key: 'moyasar_publishable_key', value: '', category: 'billing' },
  { key: 'moyasar_secret_key', value: '', category: 'billing' },
  { key: 'moyasar_tested', value: false, category: 'billing' },
  { key: 'seller_name', value: 'شركة صوتي للذكاء الاصطناعي', category: 'billing' },
  { key: 'seller_vat_number', value: '', category: 'billing' },
  { key: 'seller_address', value: 'الرياض، المملكة العربية السعودية', category: 'billing' },
  { key: 'trial_credit_sar', value: 50, category: 'billing' },
  { key: 'trial_days', value: 14, category: 'billing' },
  { key: 'trial_requires_card', value: false, category: 'billing' },
  { key: 'vat_rate', value: 15, category: 'billing' },
  { key: 'support_whatsapp', value: '', category: 'support' },
  { key: 'support_hours', value: 'السبت–الخميس، 9 صباحاً–6 مساءً بتوقيت الرياض', category: 'support' },
  { key: 'support_sla', value: 'أول رد خلال ساعة عمل واحدة', category: 'support' },
];
// إعدادات الفوترة والدعم — تُضاف إن كانت غائبة فقط (لا تُطمس مفاتيح مضبوطة)
for (const row of settings) {
  const existing = await sb.from('platform_settings').select('id').eq('key', row.key).maybeSingle();
  if (existing.data) { console.log('settings موجود مسبقًا — لم يُمسّ:', row.key); continue; }
  const ins = await sb.from('platform_settings').insert(row);
  if (ins.error) { console.error('SETTINGS INSERT ERROR:', ins.error.message); process.exit(1); }
}
console.log('billing+support settings seeded:', settings.length);
