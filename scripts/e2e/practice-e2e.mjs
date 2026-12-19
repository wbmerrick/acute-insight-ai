// Multi-tenant clinics: self-serve practice, branded intake + eligibility gate, tenant isolation,
// invites, per-intake usage + Stripe meter reporting, billing webhook, public demo isolation.
// Runs with PROVIDER_SCOPE=assigned (production setting) to prove clinic staff are unaffected by it.
import { execSync } from 'child_process';
import { createHmac } from 'node:crypto';
const BASE = 'http://127.0.0.1:5173'; const STUB = 'http://127.0.0.1:4242'; const DB = process.env.DATABASE_URL ?? 'postgres://acute:localdev@127.0.0.1:5432/acute_insight'; const T = Date.now();
const ok = (l, c, x = '') => console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${x ? '  — ' + x : ''}`);
function client() { let cookie = ''; const cap = (res) => { const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : []; for (const c of sc) { const kv = c.split(';')[0]; const [k] = kv.split('='); const parts = cookie ? cookie.split('; ').filter((p) => !p.startsWith(k + '=')) : []; if (!/=;?$/.test(kv)) parts.push(kv); cookie = parts.join('; '); } }; const j = async (path, opts = {}) => { const res = await fetch(BASE + path, { ...opts, headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/', ...(cookie ? { cookie } : {}), ...(opts.headers || {}) } }); cap(res); let body; try { body = await res.json(); } catch { body = null; } return { status: res.status, body }; }; return { j }; }
const sql = (q) => execSync(`psql "${DB}" -qtAc "${q.replace(/"/g, '\\"')}"`).toString().trim();
async function signup(c, name, email) { const r = await c.j('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ name, email, password: 'Testpass123!' }) }); if (r.status !== 200) throw new Error('signup ' + r.status); return r.body.user.id; }
const sign = (body) => { const t = Math.floor(Date.now() / 1000); return `t=${t},v1=${createHmac('sha256', 'whsec_stub').update(`${t}.${body}`).digest('hex')}`; };
async function webhook(event) { const body = JSON.stringify(event); return (await fetch(BASE + '/api/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sign(body) }, body })).status; }
const eligible = { dateOfBirth: '1990-05-01', state: 'TN', payer: 'commercial' };
async function practiceIntake(c, slug, cc, elig = eligible) {
  const st = await c.j('/api/intake/start', { method: 'POST', body: JSON.stringify({ practiceSlug: slug, eligibility: elig }) });
  if (st.status !== 201) return { start: st };
  const done = await c.j(`/api/intake/${st.body.id}/complete`, { method: 'POST', body: JSON.stringify({ chiefComplaint: cc, responses: [{ questionId: 'q0', question: 'What brings you in?', answer: cc }] }) });
  return { start: st, done, id: st.body.id };
}

// ── Clinic A signs up ───────────────────────────────────────────────────────
const ownerA = client(); const ownerAEmail = `owner_a_${T}@example.test`; const ownerAId = await signup(ownerA, 'Dr Owner A', ownerAEmail);
let r = await ownerA.j('/api/practice', { method: 'POST', body: JSON.stringify({ name: `Lakeside Clinic ${T}`, clinicPhone: '(731) 555-0100', allowedStates: ['TN', 'KY'] }) });
ok('owner creates a practice (201)', r.status === 201 && r.body.slug, JSON.stringify(r.body));
const A = r.body; const slugA = A.slug;
ok('owner keeps role patient (clinic staff are never direct providers)', sql(`select role from "user" where id='${ownerAId}'`) === 'patient');
r = await ownerA.j('/api/practice');
ok('owner sees the practice in their list as owner', r.body.practices.some((p) => p.id === A.id && p.role === 'owner'));
r = await ownerA.j(`/api/practice/${A.id}`);
ok('practice detail: defaults exclude Medicare, states saved, billing visible to owner', r.status === 200 && r.body.practice.config.excludedPayers.includes('medicare') && r.body.practice.config.allowedStates.join() === 'KY,TN' && r.body.practice.billing?.pricePerIntakeCents === 300);
r = await ownerA.j(`/api/practice/${A.id}`, { method: 'PUT', body: JSON.stringify({ pricePerIntakeCents: 1 }) });
ok('owner cannot change their own price (403)', r.status === 403);
r = await ownerA.j(`/api/practice/${A.id}`, { method: 'PUT', body: JSON.stringify({ config: { welcomeMessage: 'Welcome to Lakeside', brandColor: '#123ABC' } }) });
ok('owner updates branding', r.status === 200);
r = await ownerA.j(`/api/practice/${A.id}`);
ok('config merged (states kept, color normalized)', r.body.practice.config.allowedStates.join() === 'KY,TN' && r.body.practice.config.brandColor === '#123abc');

// ── Clinic B (another tenant) ───────────────────────────────────────────────
const ownerB = client(); await signup(ownerB, 'Dr Owner B', `owner_b_${T}@example.test`);
r = await ownerB.j('/api/practice', { method: 'POST', body: JSON.stringify({ name: `Hilltop Health ${T}` }) });
const B = r.body;
r = await ownerB.j(`/api/practice/${A.id}`);
ok('another clinic cannot read practice A (404, not 403)', r.status === 404);
r = await ownerB.j(`/api/practice/${A.id}`, { method: 'PUT', body: JSON.stringify({ name: 'pwned' }) });
ok('another clinic cannot edit practice A', r.status === 404);

// ── Public page + gate ──────────────────────────────────────────────────────
const anon = client();
r = await anon.j(`/api/public/practice/${slugA}`);
ok('public clinic page loads with branding, no billing', r.status === 200 && r.body.welcomeMessage === 'Welcome to Lakeside' && !('billing' in r.body) && !('pricePerIntakeCents' in r.body));
r = await anon.j(`/api/public/practice/${slugA}/eligibility`, { method: 'POST', body: JSON.stringify({ ...eligible, payer: 'medicare' }) });
ok('public pre-check: Medicare refused (422) with clinic phone', r.status === 422 && r.body.reason === 'payer' && r.body.error.includes('555-0100'));
r = await anon.j(`/api/public/practice/${slugA}/eligibility`, { method: 'POST', body: JSON.stringify({ ...eligible, state: 'GA' }) });
ok('public pre-check: out-of-state refused', r.status === 422 && r.body.reason === 'state');
r = await anon.j(`/api/public/practice/${slugA}/eligibility`, { method: 'POST', body: JSON.stringify(eligible) });
ok('public pre-check: eligible passes', r.status === 200 && r.body.ok === true);
r = await anon.j('/api/public/practice/no-such-clinic-xyz');
ok('unknown clinic 404', r.status === 404);

// ── Patient intake through clinic A ─────────────────────────────────────────
const pt = client(); const ptId = await signup(pt, 'Pat Clinic', `pt_clinic_${T}@example.test`);
let x = await practiceIntake(pt, slugA, 'Sore throat and fever for three days', { ...eligible, payer: 'medicare_advantage' });
ok('server gate refuses an ineligible start (422) — no intake created', x.start.status === 422 && x.start.body.code === 'ineligible');
x = await practiceIntake(pt, slugA, 'Sore throat and fever for three days');
ok('eligible practice intake starts and completes', x.start.status === 201 && x.start.body.practiceId === A.id && x.done.status === 200, `${x.start.status}/${x.done?.status}`);
const intakeA = x.id;
ok('intake stored with practice + gate answers; profile filled', sql(`select practice_id from intake_sessions where id=${intakeA}`) === String(A.id) && sql(`select eligibility->>'payer' from intake_sessions where id=${intakeA}`) === 'commercial' && sql(`select state from patient_profiles where user_id='${ptId}'`) === 'TN');
let usage = sql(`select billable||','||report_status||','||unit_price_cents from usage_events where intake_session_id=${intakeA}`);
ok('one billable usage row, pending (no card on file yet)', usage === 'true,pending,300', usage);
r = await pt.j(`/api/intake/${intakeA}/complete`, { method: 'POST', body: JSON.stringify({ chiefComplaint: 'again', responses: [] }) });
ok('re-completing is refused and does not double-bill', r.status === 409 && sql(`select count(*) from usage_events where intake_session_id=${intakeA}`) === '1');
r = await pt.j('/api/dispatch/visits', { method: 'POST', body: JSON.stringify({ intakeId: intakeA, state: 'TN' }) });
ok('a clinic intake never enters the open marketplace queue (409)', r.status === 409 && r.body.code === 'practice_intake');
r = await pt.j('/api/patient/intakes');
ok('patient portal shows which clinic has the intake', r.body.some((i) => i.id === intakeA && i.practice?.name?.startsWith('Lakeside')));

// Direct (acuteinsight.ai) intake for contrast
const st = await pt.j('/api/intake/start', { method: 'POST' });
await pt.j(`/api/intake/${st.body.id}/complete`, { method: 'POST', body: JSON.stringify({ chiefComplaint: 'Direct intake', responses: [{ questionId: 'q0', question: 'Q', answer: 'Direct intake' }] }) });
const intakeDirect = st.body.id;
ok('direct intake has no practice and no usage row', sql(`select coalesce(practice_id::text,'null') from intake_sessions where id=${intakeDirect}`) === 'null' && sql(`select count(*) from usage_events where intake_session_id=${intakeDirect}`) === '0');

// ── Isolation on the clinical surfaces ──────────────────────────────────────
r = await ownerA.j('/api/provider/intakes');
ok('clinic A owner sees clinic A intake (despite PROVIDER_SCOPE=assigned)', r.status === 200 && r.body.some((i) => i.id === intakeA));
ok('clinic A owner does NOT see the direct intake', !r.body.some((i) => i.id === intakeDirect));
r = await ownerB.j('/api/provider/intakes');
ok('clinic B owner sees neither clinic A nor direct intakes', r.status === 200 && !r.body.some((i) => i.id === intakeA || i.id === intakeDirect));
const drDirect = client(); const drEmail = `dr_direct_${T}@example.test`; await signup(drDirect, 'Dr Direct', drEmail); sql(`update "user" set role='provider' where lower(email)=lower('${drEmail}')`);
r = await drDirect.j('/api/provider/intakes');
ok('an Acute Insight direct provider cannot see clinic A intakes', r.status === 200 && !r.body.some((i) => i.id === intakeA));
r = await pt.j('/api/provider/intakes');
ok('a patient with no practice gets 403 on clinical surfaces', r.status === 403);

// ── Team: invite, accept, permissions, removal ──────────────────────────────
const clinEmail = `clin_${T}@example.test`;
r = await ownerA.j(`/api/practice/${A.id}/invites`, { method: 'POST', body: JSON.stringify({ email: clinEmail, role: 'clinician' }) });
ok('owner invites a clinician; link returned', r.status === 201 && r.body.url.includes('/practice/join?token='));
const token = new URL(r.body.url).searchParams.get('token');
ok('only the token hash is stored', sql(`select count(*) from practice_invites where token_hash='${token}'`) === '0');
const wrong = client(); await signup(wrong, 'Wrong Person', `wrong_${T}@example.test`);
r = await wrong.j('/api/practice/invites/accept', { method: 'POST', body: JSON.stringify({ token }) });
ok('a different account cannot use the invite (403)', r.status === 403);
const clin = client(); const clinId = await signup(clin, 'Clinician C', clinEmail);
r = await clin.j('/api/practice/invites/accept', { method: 'POST', body: JSON.stringify({ token }) });
ok('invited clinician accepts', r.status === 200 && r.body.role === 'clinician');
r = await clin.j('/api/practice/invites/accept', { method: 'POST', body: JSON.stringify({ token }) });
ok('invite is single-use', r.status === 404);
r = await clin.j('/api/provider/intakes');
ok('clinician now sees clinic A intake', r.status === 200 && r.body.some((i) => i.id === intakeA));
r = await clin.j(`/api/practice/${A.id}`);
ok('clinician sees dashboard but not billing', r.status === 200 && r.body.practice.billing === null && r.body.role === 'clinician');
r = await clin.j(`/api/practice/${A.id}`, { method: 'PUT', body: JSON.stringify({ name: 'nope' }) });
ok('clinician cannot change settings (403)', r.status === 403);
r = await clin.j(`/api/practice/${A.id}/invites`, { method: 'POST', body: JSON.stringify({ email: `x_${T}@example.test`, role: 'clinician' }) });
ok('clinician cannot invite (403)', r.status === 403);
const admEmail = `adm_${T}@example.test`;
r = await ownerA.j(`/api/practice/${A.id}/invites`, { method: 'POST', body: JSON.stringify({ email: admEmail, role: 'admin' }) });
const adm = client(); await signup(adm, 'Admin D', admEmail);
await adm.j('/api/practice/invites/accept', { method: 'POST', body: JSON.stringify({ token: new URL(r.body.url).searchParams.get('token') }) });
r = await adm.j(`/api/practice/${A.id}/invites`, { method: 'POST', body: JSON.stringify({ email: `o_${T}@example.test`, role: 'owner' }) });
ok('a practice admin cannot mint an owner (403)', r.status === 403);
r = await adm.j(`/api/practice/${A.id}/members/${ownerAId}/remove`, { method: 'POST' });
ok('a practice admin cannot remove the owner (403)', r.status === 403);
r = await ownerA.j(`/api/practice/${A.id}/members/${ownerAId}/remove`, { method: 'POST' });
ok('the last owner cannot be removed (409)', r.status === 409);
r = await ownerA.j(`/api/practice/${A.id}/team`);
ok('team lists 3 members', r.status === 200 && r.body.members.length === 3);
r = await ownerA.j(`/api/practice/${A.id}/members/${clinId}/remove`, { method: 'POST' });
ok('owner removes the clinician', r.status === 200);
r = await clin.j('/api/provider/intakes');
ok('removed clinician loses clinical access entirely (403) — no fall-through to direct intakes', r.status === 403);

// ── Billing: checkout → webhook → meter events ──────────────────────────────
await fetch(STUB + '/__calls'); // warm
r = await clin.j(`/api/practice/${A.id}/billing/checkout`, { method: 'POST' });
ok('non-member cannot open billing', r.status === 404);
r = await ownerA.j(`/api/practice/${A.id}/billing/checkout`, { method: 'POST' });
ok('owner opens billing checkout', r.status === 200 && typeof r.body.url === 'string');
let calls = await (await fetch(STUB + '/__calls')).json();
const co = calls.filter((c) => c.url === '/v1/checkout/sessions').pop();
const cop = new URLSearchParams(co?.body ?? '');
ok('checkout is a subscription on the metered price, tagged to the practice', cop.get('mode') === 'subscription' && cop.get('line_items[0][price]') === 'price_intake_stub' && cop.get('metadata[practice_id]') === String(A.id) && cop.get('client_reference_id') === `practice_${A.id}`);
let s2 = await webhook({ id: 'evt_pb', type: 'checkout.session.completed', data: { object: { id: 'cs_pb', customer: 'cus_test_A', subscription: 'sub_test_A', client_reference_id: `practice_${A.id}`, metadata: { kind: 'practice_billing', practice_id: String(A.id) } } } });
ok('billing webhook accepted', s2 === 200);
ok('practice now active with customer + subscription', sql(`select status||','||stripe_customer_id||','||stripe_subscription_id from practices where id=${A.id}`) === 'active,cus_test_A,sub_test_A');
await new Promise((res) => setTimeout(res, 800)); // webhook kicks a sweep
usage = sql(`select report_status from usage_events where intake_session_id=${intakeA}`);
ok('backlog usage reported after billing setup', usage === 'reported', usage);
calls = await (await fetch(STUB + '/__calls')).json();
const me = calls.filter((c) => c.url === '/v1/billing/meter_events').map((c) => new URLSearchParams(c.body));
ok('meter event carries customer, value 1, idempotent identifier', me.some((p) => p.get('payload[stripe_customer_id]') === 'cus_test_A' && p.get('payload[value]') === '1' && /^usage_\d+$/.test(p.get('identifier'))));
x = await practiceIntake(pt, slugA, 'Burning with urination since yesterday');
await new Promise((res) => setTimeout(res, 500));
usage = sql(`select report_status from usage_events where intake_session_id=${x.id}`);
ok('new intake reported to Stripe immediately once billing is live', usage === 'reported', usage);
r = await ownerA.j(`/api/practice/${A.id}`);
ok('usage summary: 2 billable this month, $6.00 estimated', r.body.usage.billable === 2 && r.body.usage.estimatedCents === 600, JSON.stringify(r.body.usage));
r = await ownerA.j(`/api/practice/${A.id}/billing/portal`, { method: 'POST' });
ok('owner can open the billing portal', r.status === 200 && r.body.url);
r = await fetch(BASE + '/api/practice/billing/sweep').then((y) => y.status);
ok('billing sweep requires the cron secret', r === 401);
r = await fetch(BASE + '/api/practice/billing/sweep', { headers: { authorization: 'Bearer cron_stub' } }).then((y) => y.json());
ok('billing sweep runs', typeof r.checked === 'number');
s2 = await webhook({ id: 'evt_v', type: 'checkout.session.completed', data: { object: { id: 'cs_x', client_reference_id: '999999', metadata: { visit_id: '999999' } } } });
ok('visit webhooks still route to visits (no regression)', s2 === 200);

// Check-in follow-up for a clinic intake stays with the clinic (started from the plain /intake flow)
const ckId = sql(`insert into checkins (intake_session_id, patient_user_id, reason, due_at, status, sent_at) values (${intakeA}, '${ptId}', 'urgent_intake', now(), 'sent', now()) returning id`).split('\n')[0];
const fu = await pt.j('/api/intake/start', { method: 'POST' });
r = await pt.j(`/api/intake/${fu.body.id}/complete`, { method: 'POST', body: JSON.stringify({ chiefComplaint: 'Still sore, maybe worse', checkinId: Number(ckId), outcome: 'worse', responses: [{ questionId: 'q0', question: 'How are you?', answer: 'Still sore, maybe worse' }] }) });
ok('check-in follow-up completes', r.status === 200, `status=${r.status}`);
ok('follow-up inherits the clinic (not a direct intake)', sql(`select coalesce(practice_id::text,'null') from intake_sessions where id=${fu.body.id}`) === String(A.id));
r = await ownerA.j('/api/provider/intakes');
ok('follow-up lands in the clinic inbox', r.body.some((i) => i.id === fu.body.id));
r = await drDirect.j('/api/provider/intakes');
ok('follow-up is not visible to direct providers', !r.body.some((i) => i.id === fu.body.id));
r = await pt.j('/api/dispatch/visits', { method: 'POST', body: JSON.stringify({ intakeId: fu.body.id, state: 'TN' }) });
ok('follow-up cannot enter the marketplace', r.status === 409);

// Lost usage row (recording failed after commit) is backfilled by the sweep
const lost = sql(`insert into intake_sessions (user_id, practice_id, status, chief_complaint, responses, updated_at) values ('${ptId}', ${A.id}, 'complete', 'lost usage', '[]'::jsonb, now() - interval '2 hours') returning id`).split('\n')[0];
ok('setup: completed clinic intake with no usage row', sql(`select count(*) from usage_events where intake_session_id=${lost}`) === '0');
r = await fetch(BASE + '/api/practice/billing/sweep', { headers: { authorization: 'Bearer cron_stub' } }).then((y) => y.json());
ok('sweep backfills the missing usage row', r.backfilled >= 1 && sql(`select count(*) from usage_events where intake_session_id=${lost}`) === '1', JSON.stringify(r));
ok('backfilled row is dated to the intake completion, not the sweep', sql(`select abs(extract(epoch from (u.created_at - i.updated_at)))::int < 2 from usage_events u join intake_sessions i on i.id=u.intake_session_id where i.id=${lost}`) === 't');
const lostMeter = (await (await fetch(STUB + '/__calls')).json()).filter((c) => c.url === '/v1/billing/meter_events').map((c) => new URLSearchParams(c.body)).find((p) => p.get('identifier') === `usage_${sql(`select id from usage_events where intake_session_id=${lost}`)}`);
ok('Stripe meter event carries the completion timestamp', lostMeter && Math.abs(Number(lostMeter.get('timestamp')) - (Date.now() / 1000 - 7200)) < 120, lostMeter?.get('timestamp'));

// Free allowance: set 5 included, the next intake is not billable
sql(`update practices set included_intakes_per_month=5 where id=${A.id}`);
x = await practiceIntake(pt, slugA, 'Cough for four days');
ok('inside the monthly free allowance → not billable, skipped', sql(`select billable||','||report_status from usage_events where intake_session_id=${x.id}`) === 'false,skipped');

// Suspended practice stops taking intakes
sql(`update practices set status='suspended' where id=${B.id}`);
r = await anon.j(`/api/public/practice/${B.slug}`);
ok('suspended clinic page is unavailable', r.status === 404);
x = await practiceIntake(pt, B.slug, 'Anything');
ok('suspended clinic refuses new intakes', x.start.status === 404);

// Patient deletion: a clinic's intakes are the clinic's medical record → de-identify, keep the record
const before = sql(`select count(*) from usage_events where practice_id=${A.id}`);
r = await pt.j('/api/patient/delete', { method: 'POST', body: JSON.stringify({ confirmEmail: `pt_clinic_${T}@example.test` }) });
const after = sql(`select count(*) from usage_events where practice_id=${A.id}`);
ok('patient self-delete succeeds', r.status === 200, `status=${r.status}`);
ok('clinic intake kept under a de-identified patient; billing rows intact', sql(`select count(*) from intake_sessions where id=${intakeA}`) === '1' && sql(`select role from "user" where id='${ptId}'`) === 'deleted' && before === after);

// ── Public demo isolation ───────────────────────────────────────────────────
execSync('npx tsx scripts/seed-demo.ts', { env: { ...process.env, DATABASE_URL: DB, DB_SSL: 'disable' }, stdio: 'ignore' });
r = await anon.j('/api/demo/practice');
ok('public demo loads seeded clinic', r.status === 200 && r.body.intakes.length === 10 && r.body.usage.illustrative === true);
ok('demo newest intake reads as recent', Date.now() - new Date(r.body.intakes[0].createdAt).getTime() < 60 * 60_000);
const demoPt = client(); await signup(demoPt, 'Real Visitor', `visitor_${T}@example.test`);
x = await practiceIntake(demoPt, 'demo-clinic', 'REAL VISITOR SECRET COMPLAINT');
ok('a real visitor can try the demo clinic intake', x.start.status === 201 && x.done.status === 200);
r = await anon.j('/api/demo/practice');
ok('…and their intake never appears in the public demo', r.body.intakes.length === 10 && !JSON.stringify(r.body).includes('REAL VISITOR SECRET'));
ok('demo clinic intakes are never billable', sql(`select billable from usage_events where intake_session_id=${x.id}`) === 'f');
execSync('npx tsx scripts/seed-demo.ts', { env: { ...process.env, DATABASE_URL: DB, DB_SSL: 'disable' }, stdio: 'ignore' });
ok('re-seeding is idempotent and leaves the real visitor row alone', sql(`select count(*) from intake_sessions where practice_id=(select id from practices where slug='demo-clinic') and sample`) === '10' && sql(`select count(*) from intake_sessions where id=${x.id}`) === '1');
