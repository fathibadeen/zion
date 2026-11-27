import { readFileSync } from 'fs';
const env = {}; for (const l of readFileSync('.env','utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g,''); }
const sb = (await import('@supabase/supabase-js')).createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY);
const ORG = 'c25dedb7-7db8-460a-9a96-bc77807b1f37';
const { data: old } = await sb.from('clinics').select('id').eq('organization_id', ORG);
for (const c of old || []) {
  for (const t of ['clinic_appointments','appointment_events','clinic_doctors','clinic_services','clinic_insurers','clinic_patients','clinic_branches']) await sb.from(t).delete().eq('clinic_id', c.id);
  await sb.from('clinics').delete().eq('id', c.id);
}
const { data: agent } = await sb.from('agents').select('id').eq('organization_id', ORG).limit(1);
const AID = agent?.[0]?.id || null;
import { randomUUID } from 'crypto';
const CLINIC_UUID = randomUUID();
const { data: clinic, error } = await sb.from('clinics').insert({
  id: CLINIC_UUID, organization_id: ORG, agent_id: AID,
  name: 'عيادة النرجس التخصصية', display_name: 'عيادة النرجس التخصصية',
  facility_type: 'عيادة', primary_specialty: 'طب الأسنان',
  description: 'عيادة أسنان وجلدية في حي النرجس', phone: '0112345678', whatsapp: '9665xxxxxxxx',
  email: 'info@narges-clinic.sa', city: 'الرياض', address: 'حي النرجس، طريق الأمير محمد بن سلمان، مبنى 24',
  maps_url: 'https://maps.google.com/?q=24.8,46.6', timezone: 'Asia/Riyadh',
  permissions: { answer_questions: true, show_services: true, show_prices: true, search_appointments: true, create_appointment: true, reschedule_appointment: true, cancel_appointment: true, accept_complaints: true, human_handoff: true },
  setup_step: 7, setup_completed: true,
}).select().single();
if (error) { console.error('CLINIC ERR:', error.message); process.exit(1); }
const C = clinic.id;
const H = { sun: { from: '09:00', to: '21:00' }, mon: { from: '09:00', to: '21:00' }, tue: { from: '09:00', to: '21:00' }, wed: { from: '09:00', to: '21:00' }, thu: { from: '09:00', to: '21:00' }, fri: { from: '16:00', to: '21:00' }, sat: { from: '10:00', to: '20:00' } };
const B1 = randomUUID(), B2 = randomUUID();
const { data: br } = await sb.from('clinic_branches').insert([
  { id: B1, organization_id: ORG, clinic_id: C, name: 'فرع النرجس', city: 'الرياض', address: 'حي النرجس، مبنى 24', working_hours: H, breaks: [{ from: '13:00', to: '16:00' }], is_active: true },
  { id: B2, organization_id: ORG, clinic_id: C, name: 'فرع العليا', city: 'الرياض', address: 'طريق العليا العام، مبنى 12', working_hours: H, breaks: [], is_active: true },
]).select();

const D1 = randomUUID(), D2 = randomUUID();
const { data: docs } = await sb.from('clinic_doctors').insert([
  { organization_id: ORG, clinic_id: C, branch_id: B1, id: D1, name: 'د. خالد الحربي', title: 'استشاري', specialty: 'طب الأسنان', subspecialty: 'تقويم', bio: 'خبرة 12 عاماً في التقويم', bookable: true, is_active: true },
  { organization_id: ORG, clinic_id: C, branch_id: B1, id: D2, name: 'د. ريم القحطاني', title: 'أخصائية', specialty: 'الجلدية', bio: 'علاج التصبغات والليزر', bookable: true, is_active: true },
]).select();
const S1 = randomUUID(), S2 = randomUUID(), S3 = randomUUID();
const { data: svcs } = await sb.from('clinic_services').insert([
  { organization_id: ORG, clinic_id: C, department: 'الأسنان', id: S1, name: 'تنظيف أسنان', specialty: 'طب الأسنان', duration_minutes: 30, price: 250, price_type: 'fixed', is_available: true, booking_conditions: 'يفضل قبل موعد الفحص بساعة' },
  { organization_id: ORG, clinic_id: C, department: 'الأسنان', id: S2, name: 'فحص عام', specialty: 'طب الأسنان', duration_minutes: 30, price: 150, price_type: 'fixed', is_available: true },
  { organization_id: ORG, clinic_id: C, department: 'الجلدية', id: S3, name: 'جلسة ليزر', specialty: 'الجلدية', duration_minutes: 45, price: null, price_type: 'unannounced', is_available: true, booking_conditions: 'يحدد السعر بعد التقييم' },
]).select();
await sb.from('clinic_insurers').insert([
  { organization_id: ORG, clinic_id: C, name: 'بوبا العربية', approval_required: true, conditions: 'تغطية الأسنان تتطلب موافقة مسبقة', is_active: true },
  { organization_id: ORG, clinic_id: C, name: 'التعاونية', approval_required: false, conditions: 'تغطية الجلدية 80%', is_active: true },
]);
const now = new Date();
const t = (addDays, hh, mm) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + addDays, hh - 3, mm)).toISOString();
const P1 = randomUUID(), P2 = randomUUID();
const { data: pts } = await sb.from('clinic_patients').insert([
  { organization_id: ORG, clinic_id: C, id: P1, full_name: 'سارة العتيبي', phone: '0551234567', internal_id: 'P-1001' },
  { organization_id: ORG, clinic_id: C, id: P2, full_name: 'محمد الزهراني', phone: '0559876543', internal_id: 'P-1002' },
]).select();
const { data: appts, error: apptErr } = await sb.from('clinic_appointments').insert([
  { organization_id: ORG, clinic_id: C, branch_id: B1, doctor_id: D1, service_id: S1, patient_id: P1, patient_name: 'سارة العتيبي', patient_phone: '0551234567', starts_at: t(0, 17, 0), ends_at: t(0, 17, 30), id: randomUUID(), status: 'confirmed', channel: 'voice', source: 'internal', idempotency_key: 'seed-a1' },
  { organization_id: ORG, clinic_id: C, branch_id: B2, doctor_id: D2, service_id: S2, patient_id: P2, patient_name: 'محمد الزهراني', patient_phone: '0559876543', starts_at: t(1, 10, 0), ends_at: t(1, 10, 30), id: randomUUID(), status: 'pending', channel: 'whatsapp', source: 'internal', idempotency_key: 'seed-a2' },
]).select();
if (apptErr) console.error('APPT ERR:', apptErr.message);
for (const a of appts || []) await sb.from('appointment_events').insert({ organization_id: ORG, clinic_id: C, appointment_id: a.id, event_type: 'created', actor: 'seed', actor_type: 'staff', result: a.status, detail: { seeded: true } });
console.log('✓ عيادة تجريبية: فرعان · طبيبان · 3 خدمات (واحدة بسعر غير معلن) · تأمينتان · مريضان · موعدان (مؤكد + معلق)');
console.log('clinic_id:', C);
import('fs').then(f => f.writeFileSync('/tmp/cid.txt', C));
 { void 0; }('/tmp/cid.txt', C);
