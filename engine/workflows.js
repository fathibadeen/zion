/**
 * محرك سير العمل (P2) — تعريفات خطية/شرطية آمنة بلا تنفيذ كود من المستخدم.
 *
 * تعريف السير: { steps: [{ id, type, ... }] } حيث type أحد:
 *   say        رسالة تُقال (تدعم {{متغير}})
 *   collect    طلب قيمة من المتصل وحفظها في متغير (يتوقف بحالة waiting إن لم توجد)
 *   condition  تفرّع حسب متغير (equals/not_equals/contains/exists/gt/lt)
 *   action     استدعاء إجراء خارجي (يُنفَّذ عبر handlers مُمرَّرة — لا شبكة هنا)
 *   transfer   تحويل لموظف بشري وإنهاء السير
 *   end        إنهاء السير وإرجاع النتيجة
 *
 * كل التنفيذ حتمي وقابل للاختبار: لا اتصال شبكة ولا قاعدة بيانات داخل runWorkflow.
 */
import supabase from '../api/db-client.js';

export const WORKFLOW_TRIGGERS = ['manual', 'inbound_call', 'whatsapp_message', 'widget', 'schedule'];
export const WORKFLOW_STATUSES = ['draft', 'active', 'archived'];
export const STEP_TYPES = ['say', 'collect', 'condition', 'action', 'transfer', 'end'];
export const CONDITION_OPERATORS = ['equals', 'not_equals', 'contains', 'exists', 'gt', 'lt'];
export const MAX_STEPS = 100;
export const MAX_DEFINED_STEPS = 60;

/** يقبل مصفوفة خطوات أو كائن { steps } ويعيد { steps }. */
export function normalizeDefinition(input) {
  const steps = Array.isArray(input) ? input : input && Array.isArray(input.steps) ? input.steps : [];
  return { steps };
}

/** تحقق شكلي كامل — يعيد { valid, errors } برسائل عربية واضحة. */
export function validateWorkflow(input) {
  const errors = [];
  const { steps } = normalizeDefinition(input);
  if (!steps.length) errors.push('سير العمل يحتاج خطوة واحدة على الأقل');
  if (steps.length > MAX_DEFINED_STEPS) errors.push(`عدد الخطوات أكبر من ${MAX_DEFINED_STEPS}`);

  const ids = new Set();
  steps.forEach((step, index) => {
    const label = `الخطوة ${index + 1}`;
    if (!step || typeof step !== 'object' || Array.isArray(step)) {
      errors.push(`${label}: صيغة غير صحيحة`);
      return;
    }
    const id = String(step.id || '').trim();
    if (!id) errors.push(`${label}: المعرّف (id) مطلوب`);
    else if (ids.has(id)) errors.push(`${label}: معرّف مكرر (${id})`);
    else ids.add(id);

    if (!STEP_TYPES.includes(step.type)) {
      errors.push(`${label}: نوع غير مدعوم (${step.type || 'فارغ'})`);
      return;
    }
    if (step.type === 'say' && !String(step.message || step.label || '').trim()) {
      errors.push(`${label}: نص الرسالة مطلوب`);
    }
    if (step.type === 'collect' && !String(step.variable || '').trim()) {
      errors.push(`${label}: اسم المتغير (variable) مطلوب`);
    }
    if (step.type === 'action' && !String(step.action || '').trim()) {
      errors.push(`${label}: اسم الإجراء (action) مطلوب`);
    }
    if (step.type === 'condition') {
      if (!String(step.variable || '').trim()) errors.push(`${label}: متغير الشرط (variable) مطلوب`);
      if (step.operator && !CONDITION_OPERATORS.includes(step.operator)) {
        errors.push(`${label}: عملية مقارنة غير مدعومة (${step.operator})`);
      }
      if (!step.on_true && !step.on_false) errors.push(`${label}: حدد مساراً واحداً على الأقل (on_true أو on_false)`);
    }
  });

  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    for (const field of ['next', 'on_true', 'on_false']) {
      const ref = step[field];
      if (ref && !ids.has(ref)) errors.push(`الخطوة ${step.id || '?'}: مرجع ${field} غير موجود (${ref})`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/** استبدال {{متغير}} بقيمته النصية — القيم الغائبة تصبح فراغاً. */
export function interpolate(template, variables = {}) {
  return String(template || '').replace(/\{\{\s*([\w.\-\u0600-\u06FF]+)\s*\}\}/g, (_, key) => {
    const value = variables[key];
    return value === undefined || value === null ? '' : String(value);
  });
}

/** تقييم شرط خطوة condition بقيمة متغير. */
export function evaluateStepCondition(step = {}, variables = {}) {
  const value = variables[step.variable];
  const has = value !== undefined && value !== null && String(value).trim() !== '';
  const operator = step.operator || 'equals';
  const expected = step.value;
  switch (operator) {
    case 'exists':
      return step.exists === false || String(expected) === 'false' ? !has : has;
    case 'not_equals':
      return String(value ?? '') !== String(expected ?? '');
    case 'contains':
      return String(value ?? '').includes(String(expected ?? ''));
    case 'gt':
      return Number(value) > Number(expected);
    case 'lt':
      return Number(value) < Number(expected);
    case 'equals':
    default:
      return String(value ?? '') === String(expected ?? '');
  }
}

/**
 * تنفيذ سير العمل.
 * @param {object|Array} workflow صف يحتوي definition أو تعريف مباشر
 * @param {{input?: object, context?: object, handlers?: object, maxSteps?: number, startAt?: string|null}} options
 *   startAt: معرّف خطوة للاستئناف بعد waiting (أو '__end__' لإنهاء فوري بلا خطوات).
 * @returns {Promise<{status: string, steps: object[], variables: object, output: object|null, waiting_for?: string, prompt?: string, reason?: string, error?: string, next_step?: string|null}>}
 */
export async function runWorkflow(workflow, { input = {}, context = {}, handlers = {}, maxSteps = MAX_STEPS, startAt = null } = {}) {
  const definition = normalizeDefinition(workflow && workflow.definition !== undefined ? workflow.definition : workflow);
  const check = validateWorkflow(definition);
  const variables = { ...(input || {}) };
  if (!check.valid) {
    return { status: 'failed', error: check.errors.join('؛ '), steps: [], variables, output: null };
  }
  const steps = definition.steps;
  const byId = new Map(steps.map((s) => [s.id, s]));
  const trace = [];
  let current;
  if (startAt) {
    if (startAt === '__end__') {
      return { status: 'completed', output: { message: null, outcome: 'completed' }, steps: [], variables };
    }
    current = byId.get(startAt);
    if (!current) {
      return { status: 'failed', error: `خطوة الاستئناف غير موجودة: ${startAt}`, steps: [], variables, output: null };
    }
  } else {
    current = steps[0];
  }
  let guard = 0;

  while (current) {
    if (++guard > maxSteps) {
      return { status: 'failed', error: 'تجاوز سير العمل الحد الأقصى للخطوات — تحقق من الحلقات', steps: trace, variables, output: null };
    }
    const step = current;
    const entry = { id: step.id, type: step.type, label: step.label || null };

    if (step.type === 'say') {
      entry.message = interpolate(step.message || step.label || '', variables);
      trace.push(entry);
      current = step.next ? byId.get(step.next) : null;
      continue;
    }

    if (step.type === 'collect') {
      const variable = String(step.variable);
      const value = variables[variable];
      if (value === undefined || value === null || String(value).trim() === '') {
        entry.prompt = interpolate(step.prompt || step.message || step.label || '', variables);
        entry.waiting_for = variable;
        trace.push(entry);
        return { status: 'waiting', waiting_for: variable, prompt: entry.prompt, next_step: step.next || null, steps: trace, variables, output: null };
      }
      entry.variable = variable;
      entry.value = String(value);
      trace.push(entry);
      current = step.next ? byId.get(step.next) : null;
      continue;
    }

    if (step.type === 'condition') {
      const matched = evaluateStepCondition(step, variables);
      entry.matched = matched;
      trace.push(entry);
      const nextId = matched ? step.on_true : step.on_false;
      current = nextId ? byId.get(nextId) : null;
      continue;
    }

    if (step.type === 'action') {
      entry.action = step.action;
      entry.params = step.params || {};
      const handler = handlers[step.action];
      if (typeof handler !== 'function') {
        entry.error = `لا يوجد منفّذ للإجراء: ${step.action}`;
        trace.push(entry);
        return { status: 'failed', error: entry.error, steps: trace, variables, output: null };
      }
      try {
        const result = await handler(step.params || {}, { variables, context, step });
        entry.result = result === undefined ? null : result;
        if (step.save_as) variables[step.save_as] = result;
        trace.push(entry);
        current = step.next ? byId.get(step.next) : null;
      } catch (err) {
        entry.error = (err && err.message) || String(err);
        trace.push(entry);
        return { status: 'failed', error: entry.error, steps: trace, variables, output: null };
      }
      continue;
    }

    if (step.type === 'transfer') {
      entry.reason = interpolate(step.reason || step.label || 'تحويل لموظف بشري', variables);
      trace.push(entry);
      if (typeof handlers.transfer === 'function') {
        try {
          entry.result = await handlers.transfer({ reason: entry.reason }, { variables, context, step });
        } catch (err) {
          entry.error = (err && err.message) || String(err);
          return { status: 'failed', error: entry.error, steps: trace, variables, output: null };
        }
      }
      return { status: 'transferred', reason: entry.reason, steps: trace, variables, output: null };
    }

    // end
    if (step.message || step.label) entry.message = interpolate(step.message || step.label, variables);
    trace.push(entry);
    return {
      status: 'completed',
      output: { message: entry.message || null, outcome: step.outcome || 'completed' },
      steps: trace,
      variables,
    };
  }

  const last = trace[trace.length - 1];
  return {
    status: 'completed',
    output: { message: last && last.message ? last.message : null, outcome: 'completed' },
    steps: trace,
    variables,
  };
}

/** منفّذون وهميون للاختبار الجاف (dry run): كل إجراء يعيد نجاحاً مُعلّماً simulated. */
export function buildDryRunHandlers(definition) {
  const { steps } = normalizeDefinition(definition);
  const handlers = {};
  for (const step of steps) {
    if (!step || step.type !== 'action' || !step.action) continue;
    const action = step.action;
    handlers[action] = async (params = {}) => ({ simulated: true, ok: true, action, params });
  }
  handlers.transfer = async ({ reason } = {}) => ({ simulated: true, transferred: true, reason: reason || '' });
  return handlers;
}

/**
 * تحويل سير عمل نصي من القالب (أسماء خطوات) إلى تعريف مسودة قابل للتحرير.
 * لا يُفعَّل تلقائياً — يبدأ مسودة كي يراجعه المستخدم ويخصصه بمعزل عن الأصل.
 */
export function workflowFromTemplate(templateWorkflow) {
  const name = String((templateWorkflow && templateWorkflow.name) || 'سير عمل القالب').trim().slice(0, 120);
  const rawSteps = Array.isArray(templateWorkflow && templateWorkflow.steps)
    ? templateWorkflow.steps.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 20)
    : [];
  if (!rawSteps.length) return null;
  const steps = rawSteps.map((label, index) => ({
    id: `s${index + 1}`,
    type: 'say',
    label: label.slice(0, 120),
    message: label.slice(0, 300),
    next: index < rawSteps.length - 1 ? `s${index + 2}` : 'done',
  }));
  steps.push({ id: 'done', type: 'end', outcome: 'completed', label: 'نهاية المسار' });
  const definition = { steps };
  if (!validateWorkflow(definition).valid) return null;
  return {
    name,
    description: rawSteps.join(' ← ').slice(0, 500),
    definition,
  };
}

/** ملخص مضغوط للمسارات النشطة لحقنها في تعليمات الوكيل. */
export function summarizeWorkflowsForPrompt(workflows = [], maxChars = 1200) {
  const active = (Array.isArray(workflows) ? workflows : []).filter((w) => w && w.status === 'active');
  if (!active.length) return '';
  const lines = ['مسارات موجهة معتمدة (اتبعها عند تحقق سببها واسأل عن الحقول الناقصة):'];
  let used = lines[0].length;
  for (const wf of active.slice(0, 10)) {
    const { steps } = normalizeDefinition(wf.definition);
    const stepLabels = steps
      .map((s) => s.label || (s.type === 'collect' ? `اسأل عن ${s.variable}` : s.type === 'action' ? s.action : s.type === 'transfer' ? 'تحويل' : s.message || s.id))
      .filter(Boolean)
      .slice(0, 8);
    const line = `- ${String(wf.name || 'مسار').slice(0, 80)}${stepLabels.length ? `: ${stepLabels.join(' ← ')}` : ''}`;
    if (used + line.length > maxChars) break;
    lines.push(line);
    used += line.length;
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

/** يسرد المسارات النشطة لوكيل (أو العامة للشركة) — يعيد [] بهدوء إن لم يُطبّق migration 0016. */
export async function listWorkflowsForAgent(organizationId, agentId = null) {
  if (!organizationId) return [];
  try {
    let query = supabase
      .from('workflows')
      .select('id, name, description, trigger, status, definition, agent_id')
      .eq('organization_id', organizationId)
      .eq('status', 'active');
    query = agentId ? query.or(`agent_id.is.null,agent_id.eq.${agentId}`) : query.is('agent_id', null);
    const { data, error } = await query.order('created_at', { ascending: true }).limit(20);
    if (error) return [];
    return data || [];
  } catch {
    return [];
  }
}

export default {
  WORKFLOW_TRIGGERS, WORKFLOW_STATUSES, STEP_TYPES, CONDITION_OPERATORS,
  validateWorkflow, normalizeDefinition, interpolate, evaluateStepCondition,
  runWorkflow, buildDryRunHandlers, workflowFromTemplate, summarizeWorkflowsForPrompt, listWorkflowsForAgent,
};
