/**
 * Sawti Voice Platform — سكربت البيانات التجريبية الواقعية
 * يبني: شركة (عيادة النخبة الطبية) + مستخدم + عضوية + وكلاء + معرفة + أرقام
 * + خط SIP + جهات تحويل + إعدادات مزودين + ~30 يوم من المكالمات الحقيقية
 * (تفريغ نصي، أحداث محرك، تسجيلات، استهلاك) + سجل تدقيق.
 *
 * التشغيل: node scripts/seed.mjs <AUTH_USER_ID>
 */
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';

/* ------------------------------ البيئة ------------------------------ */
const envFile = readFileSync(new URL('../.env', import.meta.url), 'utf8');
const env = {};
for (const line of envFile.split('\n')) {
  const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (match) env[match[1]] = match[2].trim().replace(/^["']|["']$/g, '');
}
const supabase = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL || env.VITE_SUPABASE_URL,
  (env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY),
  { auth: { persistSession: false } }
);

const AUTH_USER_ID = process.argv[2] || null;
const ORG_SLUG = 'elite-clinic';
const ORG_NAME = 'عيادة النخبة الطبية';

const RATES = {
  stt_per_minute: (0.04 / 60) * 3.75,
  tts_per_character: (40 / 1e6) * 3.75,
  llm_per_token: (0.6 / 1e6) * 3.75,
  telephony_per_minute: 0.12 * 3.75,
};

async function insertBatched(table, rows, size = 400) {
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    const { error } = await supabase.from(table).insert(chunk);
    if (error) throw new Error(`${table}[${i}]: ${error.message}`);
  }
  console.log(`  ✓ ${table}: ${rows.length} صف`);
}

async function main() {
  console.log('🌱 Sawti Seed — بدء تهيئة البيانات التجريبية');

  /* -------------------------- تنظيف إعادة التشغيل -------------------------- */
  const { data: existingOrg } = await supabase.from('organizations').select('id').eq('slug', ORG_SLUG).maybeSingle();
  if (existingOrg) {
    console.log('  ⟳ حذف البيانات القديمة لإعادة التهيئة…');
    const orgId = existingOrg.id;
    const { data: oldCalls } = await supabase.from('calls').select('id').eq('organization_id', orgId).limit(3000);
    const oldCallIds = (oldCalls || []).map((c) => c.id);
    if (oldCallIds.length) {
      await supabase.from('call_events').delete().in('call_id', oldCallIds);
      await supabase.from('transcripts').delete().in('call_id', oldCallIds);
      await supabase.from('recordings').delete().in('call_id', oldCallIds);
      await supabase.from('usage_records').delete().in('call_id', oldCallIds);
    }
    await supabase.from('usage_records').delete().eq('organization_id', orgId);
    await supabase.from('calls').delete().eq('organization_id', orgId);
    const { data: oldAgents } = await supabase.from('agents').select('id').eq('organization_id', orgId);
    if ((oldAgents || []).length) {
      await supabase.from('agent_voices').delete().in('agent_id', oldAgents.map((a) => a.id));
    }
    await supabase.from('agents').delete().eq('organization_id', orgId);
    const { data: oldDocs } = await supabase.from('knowledge_documents').select('id').eq('organization_id', orgId);
    if ((oldDocs || []).length) {
      await supabase.from('knowledge_chunks').delete().in('document_id', oldDocs.map((d) => d.id));
    }
    await supabase.from('knowledge_documents').delete().eq('organization_id', orgId);
    await supabase.from('audit_logs').delete().eq('organization_id', orgId);
    await supabase.from('organization_members').delete().eq('organization_id', orgId);
    await supabase.from('provider_settings').delete().eq('organization_id', orgId);
    await supabase.from('transfer_destinations').delete().eq('organization_id', orgId);
    await supabase.from('sip_trunks').delete().eq('organization_id', orgId);
    await supabase.from('phone_numbers').delete().eq('organization_id', orgId);
    await supabase.from('organizations').delete().eq('id', orgId);
  }

  /* -------------------------------- الشركة -------------------------------- */
  const { data: org, error: orgError } = await supabase
    .from('organizations')
    .insert({ name: ORG_NAME, slug: ORG_SLUG, business_type: 'clinic', status: 'active', plan: 'trial' })
    .select()
    .single();
  if (orgError) throw new Error('organizations: ' + orgError.message);
  const orgId = org.id;
  console.log(`  ✓ الشركة: ${org.name} (${org.slug})`);

  /* ------------------------------- المستخدم ------------------------------- */
  let userRowId = null;
  if (AUTH_USER_ID) {
    const { data: existingUser } = await supabase.from('users').select('id').eq('auth_user_id', AUTH_USER_ID).maybeSingle();
    if (existingUser) {
      userRowId = existingUser.id;
      await supabase.from('users').update({ full_name: 'أحمد الشمري', email: 'demo@sawti.sa' }).eq('id', userRowId);
    } else {
      const { data: newUser, error: userError } = await supabase
        .from('users')
        .insert({ auth_user_id: AUTH_USER_ID, full_name: 'أحمد الشمري', email: 'demo@sawti.sa', locale: 'ar' })
        .select()
        .single();
      if (userError) throw new Error('users: ' + userError.message);
      userRowId = newUser.id;
    }
    await supabase.from('organization_members').insert({
      organization_id: orgId,
      user_id: userRowId,
      auth_user_id: AUTH_USER_ID,
      invited_email: 'demo@sawti.sa',
      role: 'owner',
      status: 'active',
    });
    console.log('  ✓ المالك: demo@sawti.sa (أحمد الشمري)');
  }

  /* -------------------------------- الوكلاء -------------------------------- */
  const agentsSeed = [
    {
      key: 'sara',
      name: 'سارة',
      description: 'موظفة الاستقبال — الحجوزات والاستفسارات العامة وساعات العمل',
      personality: 'friendly',
      system_prompt: 'ودود وقريب من العميل، يستخدم عبارات ترحيب دافئة مثل «هلا وغلا» دون مبالغة.',
      dialect: 'saudi',
      voice_id: 'lulwa',
      greeting: 'هلا وغلا فيك مع عيادة النخبة، أنا سارة. كيف أقدر خدمك اليوم؟',
      status: 'active',
    },
    {
      key: 'faisal',
      name: 'فيصل',
      description: 'خدمة الفواتير والتأمين — تغطيات بوبا والتعاونية والموافقات المسبقة',
      personality: 'professional',
      system_prompt: 'مهني، واثق، مختصر، يستخدم عبارات تعاطف قصيرة عند الحاجة، ولا يبالغ في الود.',
      dialect: 'saudi_formal',
      voice_id: 'abdullah',
      greeting: 'السلام عليكم، معك فيصل من قسم الفواتير والتأمين في عيادة النخبة. كيف أخدمك؟',
      status: 'active',
    },
    {
      key: 'reem',
      name: 'ريم',
      description: 'الدعم العام — الشكاوى والملاحظات وتحويل الحالات المعقدة',
      personality: 'concise',
      system_prompt: 'عملي جداً، يذهب للهدف مباشرة، جمل قصيرة جداً لا تتجاوز جملة واحدة في الغالب.',
      dialect: 'hijazi',
      voice_id: 'noura',
      greeting: 'أهلاً فيك، معك ريم من الدعم. قول لي وش يخدمك؟',
      status: 'paused',
    },
  ];
  const { data: agents, error: agentsError } = await supabase.from('agents').insert(
    agentsSeed.map((a) => ({
      organization_id: orgId,
      name: a.name,
      description: a.description,
      system_prompt: a.system_prompt,
      personality: a.personality,
      dialect: a.dialect,
      language: 'ar',
      voice_provider: 'groq',
      voice_id: a.voice_id,
      greeting: a.greeting,
      business_type: 'clinic',
      status: a.status,
      temperature: 0.4,
      max_tokens: 220,
    }))
  ).select();
  if (agentsError) throw new Error('agents: ' + agentsError.message);
  const agentByKey = {};
  for (const a of agents) {
    const seed = agentsSeed.find((s) => s.name === a.name);
    agentByKey[seed.key] = a;
    await supabase.from('agent_voices').insert({ agent_id: a.id, voice_id: a.voice_id, voice_name: seed.key === 'sara' ? 'لولوة' : seed.key === 'faisal' ? 'عبدالله' : 'نورة', provider: 'groq', is_primary: true });
  }
  console.log(`  ✓ الوكلاء: ${agents.map((a) => a.name).join('، ')}`);

  /* -------------------------------- المعرفة -------------------------------- */
  const profile = {
    company_name: ORG_NAME,
    working_hours: 'من الأحد إلى الخميس من 9 صباحاً حتى 9 مساءً، والسبت من 10 صباحاً حتى 6 مساءً، والجمعة عطلة',
    address: 'الرياض — حي النرجس، طريق الملك عبدالعزيز، مبنى رقم 24',
    phone: '0112345678',
    services: 'استشارات عامة، طب أسنان، تنظيف عميق، تبييض الأسنان، أشعة رقمية، تحاليل مخبرية، متابعة السكري والضغط',
    pricing: 'الكشف العام 150 ريال، تنظيف الأسنان 400 ريال، تبييض الأسنان 900 ريال، الأشعة الرقمية 200 ريال',
    policies: 'إلغاء أو تعديل الموعد قبل 4 ساعات على الأقل بدون رسوم، والحضور قبل الموعد بعشر دقائق',
  };
  const faqs = [
    { q: 'هل تقبلون تأمين بوبا؟', a: 'نعم، بوبا من الشركات المعتمدة عندنا، وتغطي الفحوصات بنسبة 80% بعد الموافقة المسبقة.', k: 'بوبا bupa تامين تغطية' },
    { q: 'هل تقبلون التأمين التعاونية؟', a: 'نعم، مع تعبئة نموذج الموافقة المسبقة قبل الموعد بيوم عمل على الأقل.', k: 'تعاونية تامين موافقة' },
    { q: 'هل عندكم تأمين ملاذ؟', a: 'حالياً نتعامل مع بوبا والتعاونية واكو فقط، ونتوقع إضافة ملاذ قريباً.', k: 'ملاذ تامين' },
    { q: 'كم سعر تنظيف الأسنان؟', a: 'التنظيف العميق 400 ريال، وإذا معه تبييض يصير 900 ريال.', k: 'سعر تنظيف تبييض اسنان' },
    { q: 'وين موقعكم؟', a: 'موقعنا في الرياض بحي النرجس على طريق الملك عبدالعزيز مبنى رقم 24، وفيه موقف مجاني أمام المبنى.', k: 'موقع عنوان وين فرع' },
    { q: 'هل أحتاج موعد لتبييض الأسنان؟', a: 'نعم، جلسة التبييض تحتاج موعد مسبق ومدتها تقريباً ساعة كاملة.', k: 'تبييض موعد' },
    { q: 'هل تستقبلون أطفال؟', a: 'نعم، عندنا عيادة أطفال من عمر 3 سنوات وما فوق.', k: 'اطفال عيادة' },
    { q: 'هل عندكم طبيبات نساء؟', a: 'نعم، دكتورة نوف متخصصة في طب الأسنان العام، وتستقبل من الأحد للخميس.', k: 'دكتوره نساء طبيبات' },
    { q: 'هل الجمعة دوام؟', a: 'لا، الجمعة عطلة رسمية، ونعود السبت من 10 صباحاً حتى 6 مساءً.', k: 'جمعه دوام عطله' },
    { q: 'كيف ألغي موعدي؟', a: 'تقدر تلغيه قبل 4 ساعات بدون رسوم، إما معي الحين أو بالاتصال على الرقم الرئيسي.', k: 'الغاء موعد' },
    { q: 'هل تصدرون فاتورة تأمينية؟', a: 'نعم، نرفع الفاتورة إلكترونياً لشركة التأمين خلال 48 ساعة من الزيارة.', k: 'فاتوره تأمين' },
    { q: 'هل عندكم مواقف؟', a: 'نعم، موقف مجاني أمام المبنى وموقف آخر مدفوع بجواره.', k: 'موقف مواقف سياره' },
    { q: 'كم مدة كشف الأسنان؟', a: 'الكشف يستغرق من 20 إلى 30 دقيقة، وننصح تحضر قبل موعدك بعشر دقائق.', k: 'كشف مده وقت' },
    { q: 'هل عندكم أشعة رقمية؟', a: 'نعم، عندنا أجهزة أشعة رقمية منخفضة الإشعاع، والأشعة 200 ريال.', k: 'اشعه رقميه' },
  ];
  const { data: docs, error: docsError } = await supabase.from('knowledge_documents').insert([
    { organization_id: orgId, title: 'معلومات الشركة', doc_type: 'company_profile', source: 'manual', status: 'ready' },
    { organization_id: orgId, title: 'الأسئلة الشائعة', doc_type: 'faq', source: 'manual', status: 'ready' },
  ]).select();
  if (docsError) throw new Error('knowledge_documents: ' + docsError.message);
  const profileDoc = docs.find((d) => d.doc_type === 'company_profile');
  const faqDoc = docs.find((d) => d.doc_type === 'faq');
  const chunkRows = Object.entries(profile).map(([field, value], index) => ({
    document_id: profileDoc.id,
    organization_id: orgId,
    question: field,
    answer: String(value),
    content: `${field}: ${value}`,
    chunk_index: index,
    embedding_status: 'pending',
  }));
  for (const [index, faq] of faqs.entries()) {
    chunkRows.push({
      document_id: faqDoc.id,
      organization_id: orgId,
      question: faq.q,
      answer: faq.a,
      content: `${faq.q}\n${faq.a}`,
      chunk_index: index,
      keywords: faq.k,
      embedding_status: 'pending',
    });
  }
  await insertBatched('knowledge_chunks', chunkRows);

  /* ------------------------- الأرقام وخطوط الاتصال ------------------------- */
  await supabase.from('phone_numbers').insert([
    { organization_id: orgId, number: '0112345678', number_type: 'saudi_local', provider: 'sawti-sip', status: 'active', assigned_agent_id: agentByKey.sara.id },
    { organization_id: orgId, number: '920001234', number_type: 'toll_free_9200', provider: 'sawti-sip', status: 'active', assigned_agent_id: agentByKey.faisal.id },
  ]);
  await supabase.from('sip_trunks').insert({
    organization_id: orgId,
    name: 'sawti-primary',
    host: 'sbc.provider.sa',
    port: 5061,
    username: 'elite-clinic',
    transport: 'tls',
    codec: 'opus',
    status: 'registered',
    max_concurrent: 30,
  });
  const { data: destinations } = await supabase.from('transfer_destinations').insert([
    { organization_id: orgId, label: 'الاستقبال الرئيسي', number: '0112345690', strategy: 'blind', is_authorized: true, notes: 'من 8 صباحاً حتى 10 مساءً' },
    { organization_id: orgId, label: 'شؤون المرضى والتأمين', number: '0112345695', strategy: 'attended', is_authorized: true, notes: 'أيام العمل فقط' },
    { organization_id: orgId, label: 'الطوارئ بعد الدوام', number: '0555123456', strategy: 'blind', is_authorized: true, notes: 'للحالات العاجلة فقط' },
  ]).select();
  console.log(`  ✓ جهات التحويل: ${(destinations || []).length}`);

  /* ---------------------------- إعدادات المزودين ---------------------------- */
  await supabase.from('provider_settings').insert([
    { organization_id: orgId, category: 'stt', provider: 'groq', model: 'whisper-large-v3-turbo', config: { language: 'ar', format: 'wav-16k-mono' }, is_active: true, status: 'simulated' },
    { organization_id: orgId, category: 'llm', provider: 'groq', model: 'llama-3.3-70b-versatile', config: { temperature: 0.4, max_tokens: 220 }, is_active: true, status: 'simulated' },
    { organization_id: orgId, category: 'tts', provider: 'groq', model: 'canopylabs/orpheus-arabic-saudi', config: { voice: 'lulwa', sentence_max_chars: 200 }, is_active: true, status: 'simulated' },
    { organization_id: orgId, category: 'vad', provider: 'silero', model: 'silero-vad-v5', config: { silence_timeout_ms: 700, min_speech_ms: 180 }, is_active: true, status: 'simulated' },
    { organization_id: orgId, category: 'telephony', provider: 'asterisk', model: 'ari-external-media', config: { app: 'sawti-engine', format: 'slin16', sample_rate: 16000 }, is_active: true, status: 'simulated' },
  ]);

  /* -------------------------------- المكالمات -------------------------------- */
  const scenarios = {
    booking: [
      ['caller', 'هلا، أبغى أحجز موعد عندكم'],
      ['agent', 'هلا وغلا فيك، أنا سارة من عيادة النخبة. أعطني اليوم والوقت المناسب لك وأسجل طلبك.'],
      ['caller', 'غداً الصبح لو فيه مكان'],
      ['agent', 'تمام، سجلت طلبك غداً الصباح ضمن دوامنا من 9 صباحاً، وبيتواصل معك فريقنا لتأكيد الموعد.'],
      ['caller', 'شكراً جزيراً'],
      ['agent', 'العفو! نخدمك بأي وقت. مع السلامة.'],
    ],
    hours: [
      ['caller', 'السلام عليكم، متى تفتحون بكرة؟'],
      ['agent', 'وعليكم السلام، دوامنا من الأحد للخميس من 9 صباحاً حتى 9 مساءً، والسبت من 10 حتى 6.'],
      ['caller', 'طيب الجمعة شغالين؟'],
      ['agent', 'لا، الجمعة عطلة رسمية عندنا. تحب أسجل لك موعد السبت؟'],
      ['caller', 'لا بس كذا، شكراً'],
      ['agent', 'العفو، مع السلامة.'],
    ],
    pricing: [
      ['caller', 'بكم التنظيف عندكم؟'],
      ['agent', 'التنظيف العميق 400 ريال، وإذا معه تبييض يصير 900 ريال.'],
      ['caller', 'والأشعة كم؟'],
      ['agent', 'الأشعة الرقمية 200 ريال. تحب أحجز لك موعد تنظيف؟'],
      ['caller', 'لا الحين، بس أبغى أعرف الأسعار'],
      ['agent', 'أكيد، نخدمك بأي وقت. مع السلامة.'],
    ],
    insurance: [
      ['caller', 'هل تقبلون تأمين بوبا؟'],
      ['agent', 'نعم، بوبا من الشركات المعتمدة عندنا، وتغطي الفحوصات بنسبة 80% بعد الموافقة المسبقة.'],
      ['caller', 'طيب كيف أطلع الموافقة؟'],
      ['agent', 'الموافقة تطلع من تطبيق بوبا قبل موعدك بيوم، وإذا احتجت مساعدة أحوّلك لقسم التأمين.'],
      ['caller', 'تمام، شكراً'],
      ['agent', 'العفو! أي خدمة ثانية أنا موجود.'],
    ],
    location: [
      ['caller', 'وين موقعكم بالضبط؟'],
      ['agent', 'موقعنا في الرياض بحي النرجس على طريق الملك عبدالعزيز مبنى رقم 24.'],
      ['caller', 'هل فيه مواقف؟'],
      ['agent', 'نعم، موقف مجاني أمام المبنى. تحب أسجل لك موعد؟'],
      ['caller', 'لا، بمر عليكم بنفسي'],
      ['agent', 'أهلاً فيك بأي وقت. مع السلامة.'],
    ],
    transfer: [
      ['caller', 'عندي استفسار معقد، أبغى أتكلم مع موظف'],
      ['agent', 'ولا يهمك، بتحوّلك الحين لموظف الاستقبال يساعدك أكثر. ثواني ويكون معك.'],
      ['caller', 'أكيد، شكراً'],
      ['agent', 'معك ثواني فقط، تم تجهيز التحويل الآن.'],
    ],
    complaint: [
      ['caller', 'انتظرت نص ساعة على موعدي، هذا غير مقبول!'],
      ['agent', 'أعتذر منك بصراحة على التأخير، سجلت ملاحظتك برقم متابعة، وبحوّلك لمشرف يتابعها معك حالاً.'],
      ['caller', 'أبغى أشكو رسمياً'],
      ['agent', 'سجلت شكواك رسمياً، بتحوّلك الحين لمشرف شؤون المرضى. تسمح لي.'],
    ],
    cancel: [
      ['caller', 'أبغى ألغي موعد بكرة'],
      ['agent', 'أقدر أسجل إلغاءك، الحجز قبل 4 ساعات بدون رسوم. أعطني اسمك أو رقم الجوال المسجل.'],
      ['caller', 'اسمي خالد، جوالي 0551234567'],
      ['agent', 'تمام خالد، سجلت طلب الإلغاء وبيوصلك تأكيد برسالة. خدمتك بأي وقت.'],
    ],
    doctor: [
      ['caller', 'هل عندكم دكتورة نساء؟'],
      ['agent', 'نعم، دكتورة نوف متخصصة في طب الأسنان العام وتستقبل من الأحد للخميس.'],
      ['caller', 'زين، أبغى موعد معاها يوم الثلاثاء'],
      ['agent', 'سجلت طلبك يوم الثلاثاء مع دكتورة نوف، وبيتواصل معك فريقنا للتأكيد.'],
      ['caller', 'شكراً'],
      ['agent', 'العفو، مع السلامة.'],
    ],
    abandoned: [
      ['caller', 'السلام عليكم، أبغى'],
      ['agent', 'وعليكم السلام، أهلاً فيك. تفضل، وش تحتاج؟'],
      ['caller', 'لا خلاص باتصل وقت ثاني'],
    ],
  };

  const scenarioWeights = [
    { key: 'booking', weight: 0.24, outcome: 'resolved', status: 'completed' },
    { key: 'hours', weight: 0.12, outcome: 'resolved', status: 'completed' },
    { key: 'pricing', weight: 0.14, outcome: 'resolved', status: 'completed' },
    { key: 'insurance', weight: 0.12, outcome: 'resolved', status: 'completed' },
    { key: 'location', weight: 0.08, outcome: 'resolved', status: 'completed' },
    { key: 'transfer', weight: 0.1, outcome: 'transferred', status: 'transferred' },
    { key: 'complaint', weight: 0.04, outcome: 'transferred', status: 'transferred' },
    { key: 'cancel', weight: 0.06, outcome: 'resolved', status: 'completed' },
    { key: 'doctor', weight: 0.07, outcome: 'resolved', status: 'completed' },
    { key: 'abandoned', weight: 0.03, outcome: 'abandoned', status: 'abandoned' },
  ];
  const agentWeights = [
    [agentByKey.sara, 0.55],
    [agentByKey.faisal, 0.3],
    [agentByKey.reem, 0.15],
  ];

  function pickWeighted(list) {
    const r = Math.random();
    let acc = 0;
    for (const [item, weight] of list) {
      acc += weight;
      if (r <= acc) return item;
    }
    return list[0][0];
  }
  function randomCaller() {
    return Math.random() < 0.85
      ? `05${Math.floor(Math.random() * 5) + 3}${String(Math.floor(Math.random() * 10000000)).padStart(7, '0')}`
      : `011${String(Math.floor(Math.random() * 10000000)).padStart(7, '0')}`;
  }
  function gaussianish(min, max) {
    return Math.round(min + Math.random() * (max - min));
  }

  const calls = [];
  const transcriptRows = [];
  const eventRows = [];
  const usageRows = [];
  const recordingRows = [];
  const now = new Date();
  const intentByScenario = {
    booking: 'booking', hours: 'hours', pricing: 'pricing', insurance: 'insurance',
    location: 'location', transfer: 'transfer', complaint: 'complaint',
    cancel: 'cancel', doctor: 'doctor', abandoned: 'unknown',
  };

  for (let dayOffset = 29; dayOffset >= 0; dayOffset--) {
    const day = new Date(now);
    day.setDate(day.getDate() - dayOffset);
    const weekday = day.getDay(); // 0=الأحد … 5=الجمعة 6=السبت
    let callsToday = weekday === 5 ? gaussianish(2, 6) : weekday === 6 ? gaussianish(7, 13) : gaussianish(12, 22);
    if (dayOffset === 0) {
      const hourNow = now.getHours();
      const fraction = Math.max(0.1, Math.min(1, (hourNow - 8) / 13));
      callsToday = Math.max(1, Math.round(callsToday * fraction));
    }
    for (let i = 0; i < callsToday; i++) {
      const hour = 9 + Math.floor(Math.random() * 12);
      const minute = Math.floor(Math.random() * 60);
      const startedAt = new Date(day);
      startedAt.setHours(hour, minute, Math.floor(Math.random() * 60), 0);
      if (dayOffset === 0 && startedAt > now) startedAt.setTime(now.getTime() - Math.random() * 3600000);

      const conf = pickWeighted(scenarioWeights.map((s) => [s, s.weight]));
      const agent = pickWeighted(agentWeights);
      const dialogue = scenarios[conf.key];
      const callerNumber = randomCaller();

      let duration;
      if (conf.status === 'completed') duration = gaussianish(60, 300);
      else if (conf.status === 'transferred') duration = gaussianish(90, 260);
      else if (conf.status === 'abandoned') duration = gaussianish(8, 45);
      else duration = gaussianish(5, 20);

      const turnCount = dialogue.filter((t) => t[0] === 'caller').length;
      const bargeIns = Math.random() < 0.22 ? 1 : Math.random() < 0.07 ? 2 : 0;
      const callId = randomUUID();
      const sessionId = `sess_${startedAt.getTime().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const endedAt = new Date(startedAt.getTime() + duration * 1000);

      calls.push({
        id: callId,
        organization_id: orgId,
        agent_id: agent.id,
        provider_call_id: `sip_${Math.random().toString(36).slice(2, 12)}`,
        session_id: sessionId,
        caller_number: callerNumber,
        destination_number: Math.random() < 0.7 ? '0112345678' : '920001234',
        direction: 'inbound',
        source: 'sip',
        status: conf.status,
        started_at: startedAt.toISOString(),
        answered_at: startedAt.toISOString(),
        ended_at: conf.status === 'failed' ? startedAt.toISOString() : endedAt.toISOString(),
        duration_seconds: duration,
        outcome: conf.outcome,
        hangup_cause: conf.status === 'abandoned' ? 'caller' : conf.status === 'failed' ? 'provider' : 'normal',
        transferred_to: conf.status === 'transferred' ? (destinations[0] && destinations[0].number) : null,
        barge_in_count: bargeIns,
        turn_count: turnCount,
        created_at: startedAt.toISOString(),
      });

      /* التفريغ النصي */
      if (conf.status !== 'failed') {
        let offset = 0;
        const turnDuration = Math.max(8, Math.round(duration / Math.max(2, dialogue.length)));
        for (const [speaker, text] of dialogue) {
          transcriptRows.push({
            call_id: callId,
            organization_id: orgId,
            speaker,
            content: text,
            confidence: speaker === 'caller' ? Number((0.86 + Math.random() * 0.12).toFixed(2)) : null,
            starts_at: offset,
            stt_provider: speaker === 'caller' ? 'groq' : null,
            created_at: new Date(startedAt.getTime() + offset * 1000).toISOString(),
          });
          offset += turnDuration;
        }
      }

      /* أحداث المحرك */
      const detailed = Math.random() < 0.3;
      let seq = 0;
      const pushEvent = (type, payload, atSecond = 0) => {
        seq += 1;
        eventRows.push({
          call_id: callId,
          organization_id: orgId,
          event_type: type,
          sequence: seq,
          payload,
          created_at: new Date(startedAt.getTime() + atSecond * 1000).toISOString(),
        });
      };
      pushEvent('channel.answered', { source: 'sip', via: 'PJSIP trunk sawti-primary' }, 0);
      pushEvent('engine.session_started', { session_id: sessionId, agent: agent.name, voice: agent.voice_id, dialect: agent.dialect }, 0);
      pushEvent('telephony.external_media', { format: 'slin16', sample_rate: 16000, transport: 'websocket' }, 0);
      pushEvent('vad.started', { provider: 'silero', silence_timeout_ms: 700 }, 0);
      if (detailed && conf.status !== 'failed') {
        let t = 6;
        for (const [speaker, text] of dialogue) {
          if (speaker === 'caller') {
            pushEvent('stt.completed', { provider: 'groq', model: 'whisper-large-v3-turbo', audio_format: 'WAV mono 16kHz', duration_seconds: Math.max(2, Math.round(text.length / 13)), confidence: Number((0.86 + Math.random() * 0.12).toFixed(2)) }, t);
            pushEvent('llm.intent_classified', { intent: intentByScenario[conf.key], text: text.slice(0, 90) }, t + 1);
            pushEvent('response.chunked', { sentences: 1, max_chars: text.length, generation_id: 1 }, t + 2);
            pushEvent('tts.queued', { provider: 'groq', model: 'canopylabs/orpheus-arabic-saudi', voice: agent.voice_id, sentences: 1, generation_id: 1 }, t + 2);
            if (bargeIns > 0 && t > 12) {
              pushEvent('vad.barge_in_detected', { cancelled_generation: 1, pending_sentences: 1, cancelled_sentences: 1, note: 'كلام المتصل أثناء تشغيل رد الوكيل — إلغاء الجمل غير المشغّلة' }, t + 3);
              pushEvent('playback.cancelled', { generation_id: 1, reason: 'barge-in' }, t + 3);
              pushEvent('response.cancelled', { generation_id: 1, cancellation_token: 'gen-1' }, t + 3);
            }
          }
          t += 10;
        }
      }
      if (conf.status === 'transferred' && destinations && destinations.length) {
        pushEvent('transfer.requested', { destination: destinations[0].number, label: destinations[0].label, strategy: 'blind' }, Math.max(4, duration - 12));
        pushEvent('transfer.bridge_created', { bridge_id: `bridge_${Math.random().toString(36).slice(2, 10)}`, mode: 'ari', destination: destinations[0].number }, Math.max(6, duration - 10));
        pushEvent('session.transferred', { destination: destinations[0].number, label: destinations[0].label }, duration);
      }
      pushEvent('session.ended', { outcome: conf.outcome, duration_seconds: duration, turns: turnCount, barge_ins: bargeIns }, duration);
      pushEvent('channel.hangup', { cause: conf.status === 'abandoned' ? 'caller' : 'normal' }, duration);

      /* الاستهلاك */
      const callerChars = dialogue.filter((t) => t[0] === 'caller').reduce((s, t) => s + t[1].length, 0);
      const agentChars = dialogue.filter((t) => t[0] === 'agent').reduce((s, t) => s + t[1].length, 0);
      const sttMinutes = (callerChars / 13) / 60;
      const usageTime = new Date(startedAt.getTime() + duration * 900);
      usageRows.push({
        organization_id: orgId, call_id: callId, agent_id: agent.id, provider: 'groq', usage_type: 'stt_minutes',
        quantity: Number(sttMinutes.toFixed(4)), unit: 'minute', estimated_cost: Number((sttMinutes * RATES.stt_per_minute).toFixed(6)), created_at: usageTime.toISOString(),
      });
      usageRows.push({
        organization_id: orgId, call_id: callId, agent_id: agent.id, provider: 'groq', usage_type: 'tts_characters',
        quantity: agentChars, unit: 'character', estimated_cost: Number((agentChars * RATES.tts_per_character).toFixed(6)), created_at: usageTime.toISOString(),
      });
      const llmTokens = Math.round(900 + (callerChars + agentChars) / 3.2);
      usageRows.push({
        organization_id: orgId, call_id: callId, agent_id: agent.id, provider: 'groq', usage_type: 'llm_tokens',
        quantity: llmTokens, unit: 'token', estimated_cost: Number((llmTokens * RATES.llm_per_token).toFixed(6)), created_at: usageTime.toISOString(),
      });
      if (conf.status === 'transferred') {
        const telephonyMinutes = duration / 60;
        usageRows.push({
          organization_id: orgId, call_id: callId, agent_id: agent.id, provider: 'asterisk', usage_type: 'telephony_minutes',
          quantity: Number(telephonyMinutes.toFixed(2)), unit: 'minute', estimated_cost: Number((telephonyMinutes * RATES.telephony_per_minute).toFixed(6)), created_at: usageTime.toISOString(),
        });
      }

      /* التسجيل */
      if (conf.status !== 'failed' && Math.random() < 0.72) {
        recordingRows.push({
          call_id: callId,
          organization_id: orgId,
          storage_path: `recordings/${orgId}/${callId}.wav`,
          bucket: 'sawti-recordings',
          format: 'wav',
          sample_rate: 16000,
          duration_seconds: duration,
          file_size_bytes: Math.round(duration * 32000 * 1.35),
          waveform: Array.from({ length: 48 }, () => Math.round(14 + Math.random() * 76)),
          created_at: endedAt.toISOString(),
        });
      }
    }
  }

  console.log(`  ✓ المكالمات المولّدة: ${calls.length}`);
  await insertBatched('calls', calls, 200);
  await insertBatched('transcripts', transcriptRows);
  await insertBatched('call_events', eventRows);
  await insertBatched('usage_records', usageRows);
  await insertBatched('recordings', recordingRows);

  /* ------------------------------- سجل التدقيق ------------------------------- */
  await insertBatched('audit_logs', [
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'organization.created', entity_type: 'organization', entity_id: orgId, details: { name: ORG_NAME, slug: ORG_SLUG } },
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'agent.created', entity_type: 'agent', entity_id: agentByKey.sara.id, details: { name: 'سارة', voice: 'lulwa' } },
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'agent.created', entity_type: 'agent', entity_id: agentByKey.faisal.id, details: { name: 'فيصل', voice: 'abdullah' } },
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'agent.updated', entity_type: 'agent', entity_id: agentByKey.faisal.id, details: { status: 'active' } },
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'knowledge.updated', entity_type: 'knowledge', entity_id: orgId, details: { fields: ['working_hours', 'services', 'pricing', 'policies'] } },
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'transfer_destination.created', entity_type: 'transfer_destination', entity_id: destinations[0].id, details: { label: 'الاستقبال الرئيسي', number: destinations[0].number } },
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'transfer_destination.created', entity_type: 'transfer_destination', entity_id: destinations[1].id, details: { label: 'شؤون المرضى والتأمين', number: destinations[1].number } },
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'sip_trunk.created', entity_type: 'sip_trunk', entity_id: null, details: { name: 'sawti-primary', host: 'sbc.provider.sa' } },
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'phone_number.created', entity_type: 'phone_number', entity_id: null, details: { number: '0112345678' } },
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'provider_settings.updated', entity_type: 'provider_settings', entity_id: null, details: { category: 'tts', provider: 'groq', model: 'canopylabs/orpheus-arabic-saudi' } },
    { organization_id: orgId, user_email: 'demo@sawti.sa', action: 'member.invited', entity_type: 'organization_member', entity_id: null, details: { email: 'reception@elite-clinic.sa', role: 'member' } },
  ]);

  /* عضو إضافي (مدعو) لتجربة صفحة الفريق */
  await supabase.from('organization_members').insert({
    organization_id: orgId,
    invited_email: 'reception@elite-clinic.sa',
    role: 'member',
    status: 'invited',
  });

  const totalCost = usageRows.reduce((s, u) => s + u.estimated_cost, 0);
  console.log('\\n✅ اكتملت التهيئة:');
  console.log(`   الشركة: ${ORG_NAME} | الوكلاء: ${agents.length} | المكالمات: ${calls.length}`);
  console.log(`   التفريغ: ${transcriptRows.length} | الأحداث: ${eventRows.length} | الاستهلاك: ${usageRows.length} | التسجيلات: ${recordingRows.length}`);
  console.log(`   التكلفة التقديرية الكلية: ${totalCost.toFixed(2)} ر.س`);
}

main().catch((err) => {
  console.error('❌ فشل التهيئة:', err.message);
  process.exit(1);
});
