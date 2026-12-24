/**
 * اختبارات دورة حياة الوكيل (ساعات العمل/التصعيد/السلوك البديل)،
 * المعرفة RAG (تقسيم/تضمين/بحث دلالي ومعجمي)، ومنفّذات سير العمل الفعلية.
 * قاعدة Supabase وهمية في الذاكرة — بلا لمس القاعدة الحيّة.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { startMockSupabase } from './helpers/mock-supabase.mjs';
import {
  normalizeWorkingHours, isWithinWorkingHours, getAfterHoursBehavior,
  evaluateEscalation, sanitizeLifecyclePayload, localTimeParts,
} from '../agent-lifecycle.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const CALL = '44444444-4444-4444-8444-444444444444';

let mock;
let rag;
let runtime;
let sessionMod;

before(async () => {
  mock = await startMockSupabase({
    tables: {
      organizations: [{ id: ORG, name: 'عيادة تجريبية', business_type: 'clinic', status: 'active' }],
      agents: [],
      calls: [{ id: CALL, organization_id: ORG, agent_id: null, source: 'browser_test', started_at: new Date().toISOString(), status: 'active', session_state: {} }],
      transcripts: [],
      call_events: [],
      usage_records: [],
      knowledge_documents: [],
      knowledge_chunks: [],
      workflows: [],
      workflow_runs: [],
      notifications: [],
      extension_settings: [],
      extension_operations: [],
      clinics: [],
      transfer_destinations: [],
      ai_providers: [],
    },
  });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  delete process.env.OPENAI_API_KEY;
  rag = await import('../rag.js');
  runtime = await import('../workflow-runtime.js');
  sessionMod = await import('../session.js');
});

after(async () => {
  if (mock) await mock.close();
});

/* ------------------------------ دورة حياة الوكيل ------------------------------ */

test('ساعات العمل: التطبيع والتحقق داخل/خارج الدوام بتوقيت الرياض', () => {
  const wh = normalizeWorkingHours({
    enabled: true,
    timezone: 'Asia/Riyadh',
    days: { 'الأحد': [{ start: '9:00', end: '18:00' }], mon: [{ start: '09:00', end: '12:00' }, { start: '16:00', end: '20:00' }] },
  });
  assert.equal(wh.enabled, true);
  assert.equal(wh.timezone, 'Asia/Riyadh');
  assert.deepEqual(wh.days.sun, [{ start: '09:00', end: '18:00' }]);
  assert.equal(wh.days.mon.length, 2);
  // فترات غير صالحة تُتجاهل
  const bad = normalizeWorkingHours({ days: { tue: [{ start: '18:00', end: '09:00' }, { start: 'x', end: '10:00' }] } });
  assert.deepEqual(bad.days.tue, []);

  // الأحد 2026-12-20 — 10:00 صباحاً الرياض = 07:00 UTC → داخل الدوام
  assert.equal(isWithinWorkingHours(wh, new Date('2026-12-20T07:00:00Z')), true);
  // 19:00 الرياض = 16:00 UTC → خارج الدوام
  assert.equal(isWithinWorkingHours(wh, new Date('2026-12-20T16:00:00Z')), false);
  // الاثنين 13:00 الرياض (بين الفترتين) → خارج
  assert.equal(isWithinWorkingHours(wh, new Date('2026-12-21T10:00:00Z')), false);
  // الاثنين 17:00 الرياض (الفترة الثانية) → داخل
  assert.equal(isWithinWorkingHours(wh, new Date('2026-12-21T14:00:00Z')), true);
  // بلا إعداد أو معطّل → يعمل دائماً
  assert.equal(isWithinWorkingHours(null, new Date('2026-12-20T23:00:00Z')), true);
  assert.equal(isWithinWorkingHours({ enabled: false, days: {} }, new Date('2026-12-20T23:00:00Z')), true);

  const parts = localTimeParts(new Date('2026-12-20T07:30:00Z'), 'Asia/Riyadh');
  assert.equal(parts.dayKey, 'sun');
  assert.equal(parts.minutes, 10 * 60 + 30);
});

test('السلوك خارج ساعات العمل وقواعد التصعيد: كلمات مفتاحية/نية/تكرار فشل', () => {
  assert.deepEqual(getAfterHoursBehavior({}), { mode: 'normal', message: '', transfer_to: null });
  const behavior = getAfterHoursBehavior({ after_hours_behavior: { mode: 'transfer', message: 'مغلقون', transfer_to: '0555123456' } });
  assert.equal(behavior.mode, 'transfer');
  assert.equal(behavior.transfer_to, '0555123456');

  const agent = {
    escalation_rules: [
      { id: 'r1', type: 'keyword', keywords: ['مدير', 'شكوى'], action: 'transfer', message: 'أحوّلك للمدير', destination: '0555000000' },
      { id: 'r2', type: 'intent', intents: ['complaint'], action: 'transfer', message: 'سأحوّلك لموظف' },
      { id: 'r3', type: 'repeated_failures', after_failures: 2, action: 'message', message: 'سأحوّلك لموظف مختص' },
      { id: 'r4', type: 'keyword', keywords: ['ملغى'], enabled: false, action: 'transfer' },
    ],
  };
  const kw = evaluateEscalation({ agent, text: 'أبغى أكلم المدير' });
  assert.equal(kw.rule.id, 'r1');
  assert.equal(kw.rule.destination, '0555000000');
  // تطبيع الهمزات: «شكوي» تطابق «شكوى»
  assert.equal(evaluateEscalation({ agent, text: 'عندي شكوي' }).rule.id, 'r1');
  // قاعدة معطّلة لا تعمل
  assert.equal(evaluateEscalation({ agent, text: 'ملغى' }), null);
  // قاعدة النية
  assert.equal(evaluateEscalation({ agent, intent: 'complaint' }).rule.id, 'r2');
  // قاعدة تكرار الفشل
  assert.equal(evaluateEscalation({ agent, failedTurns: 1 }), null);
  assert.equal(evaluateEscalation({ agent, failedTurns: 2 }).rule.id, 'r3');

  const cleaned = sanitizeLifecyclePayload({
    working_hours: { enabled: true, days: { sun: [{ start: '09:00', end: '17:00' }] } },
    after_hours_behavior: { mode: 'voicemail', message: 'اترك رسالتك' },
    escalation_rules: [{ type: 'keyword', keywords: 'مدير، مسؤول', action: 'transfer' }, { type: 'keyword', keywords: [] }],
  });
  assert.equal(cleaned.working_hours.enabled, true);
  assert.equal(cleaned.after_hours_behavior.mode, 'voicemail');
  assert.equal(cleaned.escalation_rules.length, 1);
  assert.deepEqual(cleaned.escalation_rules[0].keywords, ['مدير', 'مسؤول']);
});

/* ---------------------------------- RAG ---------------------------------- */

test('RAG: تقسيم النص إلى مقاطع متراكبة وتشابه الجيب', () => {
  const text = Array.from({ length: 12 }, (_, i) => `الفقرة رقم ${i + 1}: هذه معلومات عن خدمات العيادة وسياسة الإلغاء والحجز.`).join('\n\n');
  const chunks = rag.chunkText(text, { maxChars: 200, overlap: 40 });
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 260, `مقطع أطول من المتوقع: ${chunk.length}`);
  assert.equal(rag.chunkText('نص قصير', { maxChars: 800 }).length, 1);
  assert.deepEqual(rag.chunkText('   '), []);

  assert.ok(Math.abs(rag.cosineSimilarity([1, 0], [1, 0]) - 1) < 1e-9);
  assert.equal(rag.cosineSimilarity([1, 0], [0, 1]), 0);
  assert.ok(Math.abs(rag.cosineSimilarity([1, 2], [1, 2]) - 1) < 1e-9);
  assert.equal(rag.cosineSimilarity([], [1]), 0);
  assert.ok(rag.tokenize('هل تقبلون تأمين بوبا؟').includes('تامين'));
});

test('RAG: حفظ مستند نصي وتقسيمه ثم البحث المعجمي وحذفه', async () => {
  const saved = await rag.saveDocumentKnowledge({
    organizationId: ORG,
    title: 'سياسة الإلغاء',
    filename: 'policy.txt',
    mimeType: 'text/plain',
    text: 'سياسة الإلغاء: يمكن إلغاء الموعد قبل أربع ساعات من موعده بدون أي رسوم.\n\nالتأمين: نقبل بوبا والتعاونية مع تغطية ثمانين بالمئة للفحوصات.\n\nالموقع: الرياض حي النرجس طريق الملك عبدالعزيز.',
  });
  assert.equal(saved.embedded, false);
  assert.equal(saved.embedding_status, 'pending');
  assert.ok(saved.chunks >= 1);
  const doc = mock.state.tables.knowledge_documents.find((d) => d.id === saved.id);
  assert.equal(doc.doc_type, 'document');
  assert.equal(doc.source, 'upload');
  assert.equal(doc.chunk_count, saved.chunks);

  const hits = await rag.searchKnowledge({ organizationId: ORG, query: 'هل أستطيع إلغاء الموعد؟', limit: 2 });
  assert.ok(hits.length >= 1);
  assert.match(hits[0].content, /إلغاء الموعد/);
  assert.equal(hits[0].method, 'lexical');

  // عزل الوكيل: معرفة وكيل آخر لا تظهر لوكيل مختلف، والمعرفة العامة تظهر للجميع
  const agentDoc = await rag.saveDocumentKnowledge({
    organizationId: ORG, agentId: 'agent-a', title: 'خاص بوكيل أ', filename: 'a.txt', mimeType: 'text/plain',
    text: 'معلومة خاصة بوكيل أ فقط عن الخصومات الموسمية.',
  });
  const ownHits = await rag.searchKnowledge({ organizationId: ORG, agentId: 'agent-a', query: 'الخصومات الموسمية' });
  assert.ok(ownHits.some((h) => h.document_id === agentDoc.id));
  const otherAgentHits = await rag.searchKnowledge({ organizationId: ORG, agentId: 'agent-other', query: 'الخصومات الموسمية' });
  assert.equal(otherAgentHits.some((h) => h.document_id === agentDoc.id), false);
  await rag.deleteDocumentKnowledge({ organizationId: ORG, documentId: agentDoc.id });

  const listed = await rag.listDocumentKnowledge(ORG);
  assert.ok(listed.some((d) => d.id === saved.id && d.filename === 'policy.txt'));

  const block = rag.buildRetrievedBlock(hits);
  assert.match(block, /مقتطفات ذات صلة/);
  assert.match(block, /سياسة الإلغاء/);

  const removed = await rag.deleteDocumentKnowledge({ organizationId: ORG, documentId: saved.id });
  assert.equal(removed.deleted, true);
  assert.equal(mock.state.tables.knowledge_documents.some((d) => d.id === saved.id), false);
  assert.equal(mock.state.tables.knowledge_chunks.some((c) => c.document_id === saved.id), false);
});

test('RAG: البحث الدلالي يستخدم cosine عند توفر متجهات مخزنة', async () => {
  // مستند بمقاطع لها متجهات: السؤال [1,0] يشبه المقطع الأول
  mock.state.tables.knowledge_documents.push({
    id: 'doc-vec', organization_id: ORG, agent_id: null, title: 'متجهات', doc_type: 'document', source: 'upload', status: 'ready', created_at: new Date().toISOString(),
  });
  mock.state.tables.knowledge_chunks.push(
    { id: 'c-vec-1', organization_id: ORG, document_id: 'doc-vec', chunk_index: 0, content: 'مواعيد الأسنان', answer: 'مواعيد الأسنان', embedding: [1, 0, 0], embedding_status: 'ready' },
    { id: 'c-vec-2', organization_id: ORG, document_id: 'doc-vec', chunk_index: 1, content: 'مواعيد الجلدية', answer: 'مواعيد الجلدية', embedding: [0, 1, 0], embedding_status: 'ready' },
  );
  // نحاكي مزود تضمين بإرجاع متجه ثابت للسؤال
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).endsWith('/embeddings')) {
      return new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.9, 0.1, 0] }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return originalFetch(url, opts);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    const hits = await rag.searchKnowledge({ organizationId: ORG, query: 'أسنان', limit: 2, minScore: 0.3 });
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].document_id, 'doc-vec');
    assert.equal(hits[0].method, 'semantic');
    assert.equal(hits[0].content, 'مواعيد الأسنان');
  } finally {
    delete process.env.OPENAI_API_KEY;
    globalThis.fetch = originalFetch;
  }
});

/* ------------------------- منفّذات سير العمل الفعلية ------------------------- */

test('سير العمل: منفّذات الإضافات الفعلية متاحة والـHTTP الآمن يرفض الروابط الداخلية', async () => {
  const handlers = runtime.buildLiveHandlers({ organizationId: ORG, agentId: null, trigger: 'inbound_call' });
  for (const name of ['notify', 'book_appointment', 'create_ticket', 'file_complaint', 'capture_lead', 'collect_feedback', 'create_invoice', 'http_request', 'transfer']) {
    assert.equal(typeof handlers[name], 'function', `المنفّذ ${name} مفقود`);
  }
  // رابط داخلي → مرفوض قبل أي اتصال
  await assert.rejects(
    () => handlers.http_request({ url: 'https://localhost/hook', method: 'POST', body: { a: 1 } }),
    /رابط غير آمن/
  );
  // إضافة غير مفعّلة → خطأ واضح
  await assert.rejects(
    () => handlers.create_ticket({ subject: 'طلب' }),
    /غير مفعّلة/
  );
});

test('سير العمل: إجراء book_appointment يحفظ حجزاً فعلياً في extension_operations', async () => {
  mock.state.tables.extension_settings.push({
    id: 'ext-booking', organization_id: ORG, extension_code: 'booking', status: 'enabled', config: { business_hours: '09:00-21:00', slot_minutes: 30 }, permissions: [],
  });
  const handlers = runtime.buildLiveHandlers({ organizationId: ORG, agentId: null, trigger: 'inbound_call' });
  const result = await handlers.book_appointment(
    { date: '2026-12-20', time: '10:00', customer_name: 'أحمد', customer_phone: '0501234567' },
    { variables: {} }
  );
  assert.equal(result.ok, true);
  assert.match(result.ref, /^BK-/);
  const saved = mock.state.tables.extension_operations.find((op) => op.ref === result.ref);
  assert.ok(saved);
  assert.equal(saved.organization_id, ORG);
  assert.equal(saved.customer_name, 'أحمد');
  assert.equal(saved.status, 'confirmed');
});

/* ----------------------- دورة الحياة داخل جلسة المكالمة ----------------------- */

function makeSession(agentOverrides = {}) {
  const agent = {
    id: 'agent-life', name: 'وكيل', greeting: 'هلا', voice_id: 'abdullah', dialect: 'saudi', personality: 'professional',
    ...agentOverrides,
  };
  return new sessionMod.CallSession({
    call: { id: CALL, organization_id: ORG, agent_id: agent.id, source: 'browser_test', started_at: new Date().toISOString(), session_state: {}, caller_number: 'TEST' },
    agent,
    organization: { id: ORG, name: 'عيادة تجريبية' },
    knowledge: { profile: { company_name: 'عيادة تجريبية' }, faqs: [] },
    providerSettings: [],
  });
}

test('الجلسة: خارج ساعات العمل يرد الوكيل بالرسالة البديلة بلا LLM', async () => {
  // ساعات عمل يوم واحد فقط بعيد عن الآن (الجمعة 00:00-00:01) — نضمن أن الاختبار خارجها في أي وقت
  const session = makeSession({
    working_hours: { enabled: true, timezone: 'Asia/Riyadh', days: { fri: [{ start: '00:00', end: '00:01' }] } },
    after_hours_behavior: { mode: 'message', message: 'نحن مغلقون حالياً، دوامنا من الأحد للخميس.' },
  });
  const result = await session.handleCallerUtterance({ text: 'مرحبا' });
  assert.equal(result.reply, 'نحن مغلقون حالياً، دوامنا من الأحد للخميس.');
  assert.equal(result.lifecycle_event.kind, 'after_hours');
  assert.ok(result.actions.some((a) => a.type === 'after_hours'));
  const event = mock.state.tables.call_events.find((e) => e.call_id === CALL && e.event_type === 'agent.lifecycle');
  assert.ok(event);
  assert.equal(event.payload.kind, 'after_hours');
});

test('الجلسة: قاعدة تصعيد بالكلمة المفتاحية تستبدل الرد وتطلب تحويلاً', async () => {
  mock.state.tables.transfer_destinations.push({
    id: 'dest-1', organization_id: ORG, label: 'المدير', number: '0555000000', strategy: 'blind', is_authorized: true,
  });
  const session = makeSession({
    escalation_rules: [{ id: 'r-mgr', type: 'keyword', keywords: ['مدير'], action: 'transfer', message: 'أحوّلك للمدير حالاً.', destination: '0555000000' }],
  });
  const result = await session.handleCallerUtterance({ text: 'أبغى أكلم المدير' });
  assert.equal(result.reply, 'أحوّلك للمدير حالاً.');
  assert.equal(result.lifecycle_event.kind, 'escalation');
  const transfer = result.actions.find((a) => a.type === 'transfer');
  assert.ok(transfer);
  assert.equal(transfer.number, '0555000000');
  assert.equal(transfer.destination_id, 'dest-1');
});

test('الجلسة: RAG يسترجع مقطعاً ذا صلة ويحقنه في تعليمات الدورة', async () => {
  mock.state.tables.knowledge_documents.push({
    id: 'doc-session', organization_id: ORG, agent_id: null, title: 'التأمين', doc_type: 'document', source: 'upload', status: 'ready', created_at: new Date().toISOString(),
  });
  mock.state.tables.knowledge_chunks.push({
    id: 'chunk-session', organization_id: ORG, document_id: 'doc-session', chunk_index: 0,
    content: 'نقبل تأمين بوبا مع تغطية ثمانين بالمئة للفحوصات.', answer: 'نقبل تأمين بوبا مع تغطية ثمانين بالمئة للفحوصات.', embedding_status: 'pending',
  });
  const session = makeSession();
  const result = await session.handleCallerUtterance({ text: 'هل تقبلون تأمين بوبا؟' });
  assert.ok(result.reply);
  const event = mock.state.tables.call_events.find((e) => e.call_id === CALL && e.event_type === 'knowledge.retrieved');
  assert.ok(event, 'حدث knowledge.retrieved غير مسجل');
  assert.ok(event.payload.snippets.some((s) => s.document_id === 'doc-session'));
});
