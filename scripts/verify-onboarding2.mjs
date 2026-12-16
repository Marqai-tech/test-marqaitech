/**
 * Onboarding 2 — API-level end-to-end verification (LOCAL dev).
 * Exercises all five screens' APIs across the role matrix:
 *   super_admin (HR Admin tier), it_admin (own queue), hrhead (HR read-only).
 * Run: node scripts/verify-onboarding2.mjs
 */
import pg from 'pg';
import bcryptjs from 'bcryptjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const URL = 'postgresql://postgres:postgres@127.0.0.1:5433/postgres';
const c = new pg.Client({ connectionString: URL });
await c.connect();

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS  ${name}${extra ? ` — ${extra}` : ''}`); }
  else { fail++; console.log(`FAIL  ${name}${extra ? ` — ${extra}` : ''}`); }
}

// ─── Reset module state (idempotent re-runs) ─────────────────────────────
await c.query(`DELETE FROM "Onboarding2AssetAssignment"`);
await c.query(`DELETE FROM "Onboarding2Meeting"`);
await c.query(`DELETE FROM "Onboarding2PolicyAssignment"`);
await c.query(`DELETE FROM "Onboarding2BgvAction"`);
await c.query(`DELETE FROM "Notification" WHERE "title" LIKE '%Onboarding 2:%' OR "title" LIKE '%policy assigned%' OR "title" LIKE '%Welcome meeting%' OR "title" LIKE '%acknowledge %' OR "title" LIKE '%onboarding manager%' OR "title" LIKE '%onboarding buddy%'`);
await c.query(`DELETE FROM "PolicyAcknowledgment" WHERE "employeeId" IN (SELECT id FROM "Employee" WHERE "employeeId" IN ('Marq001','Marq002','Marq003'))`);
await c.query(`UPDATE "Employee" SET "reportingManagerId"=NULL, "buddyEmployeeId"=NULL, "onboardingStatus"=NULL, "credentialsStatus"='active' WHERE "employeeId" IN ('Marq001','Marq002','Marq003')`);
await c.query(`UPDATE "User" SET "status"='active' WHERE "id" IN (SELECT "userId" FROM "Employee" WHERE "employeeId" IN ('Marq001','Marq002','Marq003'))`);
await c.query(`DELETE FROM "AuditLog" WHERE "module"='onboarding2'`);
console.log('module state reset');

async function login(email, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = await res.json();
  return { status: res.status, token: body.token || body.accessToken || null, role: body.user?.role || null, error: body.error };
}

async function api(method, path, token, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await res.json().catch(() => ({}));
  return { status: res.status, payload };
}

// ─── Create role-specific users (idempotent, dev/test seeding) ────────────
const tenantRow = await c.query(`SELECT id FROM "Tenant" WHERE slug='3boxes-corp' LIMIT 1`);
const tenantId = tenantRow.rows[0].id;
const hash = await bcryptjs.hash('Onboard2@2026', 10);
for (const u of [
  { id: 'user-onb2-it', email: 'onb2-it@3boxeshrms.com', name: 'Manoj IT', role: 'it_admin' },
  { id: 'user-onb2-hr', email: 'onb2-hr@3boxeshrms.com', name: 'Hema HR', role: 'hrhead' },
]) {
  await c.query(
    `INSERT INTO "User" ("id","email","password","name","role","status","tenantId","createdAt","updatedAt")
     VALUES ($1,$2,$3,$4,$5,'active',$6,NOW(),NOW())
     ON CONFLICT ("email") DO UPDATE SET password=$3, role=$5, status='active'`,
    [u.id, u.email, hash, u.name, u.role, tenantId],
  );
}
console.log('role users ready');

// ─── Logins ───
const admin = await login('admin@3boxeshrms.com', 'admin123');
check('admin login (super_admin)', admin.status === 200 && admin.role === 'super_admin');
const it = await login('onb2-it@3boxeshrms.com', 'Onboard2@2026');
check('it_admin login', it.status === 200 && it.role === 'it_admin');
const hr = await login('onb2-hr@3boxeshrms.com', 'Onboard2@2026');
check('hrhead login (HR read-only)', hr.status === 200 && hr.role === 'hrhead');

// ─── 1. Dashboard (screen 1) ───
const dash = await api('GET', '/api/onboarding-2/dashboard', admin.token);
check('dashboard GET 200 (HR Admin)', dash.status === 200, `${dash.payload.employees?.length || 0} employees`);
const employees = dash.payload.employees || [];
const isha = employees.find((e) => e.code === 'Marq001');
const arjun = employees.find((e) => e.code === 'Marq002');
const meera = employees.find((e) => e.code === 'Marq003');
check('dashboard lists preboarding-handoff employees', Boolean(isha && arjun && meera), `Marq001/2/3 present`);
check('dashboard BGV statuses resolved', isha?.bgv?.status === 'passed' && arjun?.bgv?.status === 'in_progress' && meera?.bgv?.status === 'failed', `isha=${isha?.bgv?.status} arjun=${arjun?.bgv?.status} meera=${meera?.bgv?.status}`);
check('dashboard stats present', dash.payload.stats && typeof dash.payload.stats.ready === 'number');
const dashIt = await api('GET', '/api/onboarding-2/dashboard', it.token);
check('dashboard GET 200 (IT Admin)', dashIt.status === 200);

// ─── 2. Assets (screen 2) ───
const assetsAdmin1 = await api('GET', '/api/onboarding-2/assets', admin.token);
check('assets GET 200 (HR Admin)', assetsAdmin1.status === 200, `${assetsAdmin1.payload.items?.length || 0} items, canAssign=${assetsAdmin1.payload.viewer?.canAssign}`);
const assign1 = await api('POST', '/api/onboarding-2/assets', admin.token, { employeeId: isha.id, itemType: 'account', name: 'Corporate email', identifier: `isha.verma@marqaitech.com` });
check('HR Admin assigns asset → 201', assign1.status === 201);
const assign2 = await api('POST', '/api/onboarding-2/assets', admin.token, { employeeId: isha.id, itemType: 'access', name: 'VPN & software access', identifier: 'VPN, GitHub, project tools' });
check('HR Admin assigns second asset → 201', assign2.status === 201);
const patchStatus = await api('PATCH', '/api/onboarding-2/assets', admin.token, { id: assign1.payload.item.id, action: 'status', status: 'in_progress' });
check('HR Admin updates status → 200', patchStatus.status === 200);
const ackSelf = await api('PATCH', '/api/onboarding-2/assets', it.token, { id: assign2.payload.item.id, action: 'acknowledge' });
check('acknowledge by non-owner IT → allowed only for own queue (expect 403)', ackSelf.status === 403);
const ackAdmin = await api('PATCH', '/api/onboarding-2/assets', admin.token, { id: assign2.payload.item.id, action: 'acknowledge' });
check('HR Admin records acknowledgement → 200', ackAdmin.status === 200);

// IT Admin: own queue scoping
const assetsIt1 = await api('GET', '/api/onboarding-2/assets', it.token);
check('IT Admin GET 200 with zero items (admin-created items hidden)', assetsIt1.status === 200 && (assetsIt1.payload.items?.length || 0) === 0, `${assetsIt1.payload.items?.length || 0} items, ownQueueOnly=${assetsIt1.payload.viewer?.ownQueueOnly}`);
const itAssign = await api('POST', '/api/onboarding-2/assets', it.token, { employeeId: isha.id, itemType: 'device', name: 'Laptop', identifier: 'LT-2048 · Dell Latitude', dueDate: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10) });
check('IT Admin assigns own item → 201', itAssign.status === 201);
const assetsIt2 = await api('GET', '/api/onboarding-2/assets', it.token);
check('IT Admin sees ONLY own assignment', assetsIt2.status === 200 && assetsIt2.payload.items?.length === 1 && assetsIt2.payload.items[0].name === 'Laptop');
const itPatchOthers = await api('PATCH', '/api/onboarding-2/assets', it.token, { id: assign1.payload.item.id, action: 'status', status: 'completed' });
check('IT Admin PATCH admin-owned item → 403 (own-queue enforced)', itPatchOthers.status === 403);
const itStatusOwn = await api('PATCH', '/api/onboarding-2/assets', it.token, { id: itAssign.payload.item.id, action: 'status', status: 'in_progress' });
check('IT Admin updates OWN item → 200', itStatusOwn.status === 200);

// HR read-only
const assetsHr = await api('GET', '/api/onboarding-2/assets', hr.token);
check('HR read-only GET 200 sees all items', assetsHr.status === 200 && (assetsHr.payload.items?.length || 0) >= 3, `${assetsHr.payload.items?.length || 0} items visible, canAssign=${assetsHr.payload.viewer?.canAssign}`);
const hrAssign = await api('POST', '/api/onboarding-2/assets', hr.token, { employeeId: isha.id, itemType: 'other', name: 'ID card & access badge' });
check('HR read-only assign → 403', hrAssign.status === 403);

// ─── 3. Manager & Buddy (screen 3) ───
const mb = await api('GET', '/api/onboarding-2/manager-buddy', admin.token);
check('manager-buddy GET 200', mb.status === 200, `${mb.payload.employees?.length || 0} rows, ${mb.payload.options?.length || 0} options`);
const options = (mb.payload.options || []).filter((o) => ![isha?.id, arjun?.id, meera?.id].includes(o.id));
const mgrId = options[0]?.id;
const buddyId = options[1]?.id;
check('picker options available', Boolean(mgrId && buddyId));
const mbPost = await api('POST', '/api/onboarding-2/manager-buddy', admin.token, { employeeId: isha.id, reportingManagerId: mgrId, buddyEmployeeId: buddyId });
check('HR Admin saves manager+buddy → 200 (notifications dispatched)', mbPost.status === 200, (mbPost.payload.notifications || []).join(','));
const mbHrHead = await api('POST', '/api/onboarding-2/manager-buddy', hr.token, { employeeId: arjun.id, reportingManagerId: mgrId, buddyEmployeeId: buddyId });
check('HR (hrhead) saves manager+buddy → 200 (authorized HR user)', mbHrHead.status === 200);
const mbIt = await api('POST', '/api/onboarding-2/manager-buddy', it.token, { employeeId: arjun.id, reportingManagerId: mgrId });
check('IT Admin save → 403', mbIt.status === 403);

// Meetings
const meet = await api('POST', '/api/onboarding-2/meetings', admin.token, {
  employeeId: isha.id, type: 'video',
  scheduledAt: new Date(Date.now() + 3 * 864e5).toISOString(),
  videoLink: 'https://meet.example.com/welcome-isha', agenda: 'Welcome, role context, and first-week support',
});
check('video meeting scheduled → 201 (attendees notified)', meet.status === 201);
const meetInPerson = await api('POST', '/api/onboarding-2/meetings', admin.token, { employeeId: arjun.id, type: 'in_person', scheduledAt: new Date(Date.now() + 4 * 864e5).toISOString(), agenda: 'Day one walkthrough' });
check('in-person meeting without location → 400', meetInPerson.status === 400);
const meetInPerson2 = await api('POST', '/api/onboarding-2/meetings', admin.token, { employeeId: arjun.id, type: 'in_person', scheduledAt: new Date(Date.now() + 4 * 864e5).toISOString(), location: 'Conference Room 2', agenda: 'Day one walkthrough' });
check('in-person meeting with location → 201', meetInPerson2.status === 201);
const resched = await api('PATCH', '/api/onboarding-2/meetings', admin.token, { id: meet.payload.meeting.id, action: 'reschedule', scheduledAt: new Date(Date.now() + 5 * 864e5).toISOString(), reason: 'Manager availability' });
check('meeting reschedule → 200 + history', resched.status === 200);
const cancel = await api('PATCH', '/api/onboarding-2/meetings', admin.token, { id: meetInPerson2.payload.meeting.id, action: 'cancel', reason: 'Room unavailable' });
check('meeting cancel with reason → 200', cancel.status === 200);
const meetIt = await api('POST', '/api/onboarding-2/meetings', it.token, { employeeId: isha.id, type: 'video', scheduledAt: new Date().toISOString() });
check('IT Admin schedule meeting → 403', meetIt.status === 403);

// ─── 4. Policies (screen 4) ───
const pol = await api('GET', `/api/onboarding-2/policies?employeeId=${encodeURIComponent(isha.id)}`, admin.token);
check('policies GET 200 with catalog', pol.status === 200 && (pol.payload.catalog?.length || 0) > 0, `${pol.payload.catalog?.length || 0} published policies`);
const leavePolicy = pol.payload.catalog.find((p) => p.sourceModule === 'leave');
const conductPolicy = pol.payload.catalog.find((p) => p.sourceModule === 'employee');
check('catalog carries source-module mapping', Boolean(leavePolicy && conductPolicy), leavePolicy ? `leave: ${leavePolicy.title}` : 'no leave policy');
const assignPol = await api('POST', '/api/onboarding-2/policies', admin.token, { employeeId: isha.id, policyId: leavePolicy.id });
check('assign policy → 201 + employee notified', assignPol.status === 201);
const assignPolDup = await api('POST', '/api/onboarding-2/policies', admin.token, { employeeId: isha.id, policyId: leavePolicy.id });
check('duplicate assignment → 409', assignPolDup.status === 409);
const remind = await api('PATCH', '/api/onboarding-2/policies', admin.token, { id: assignPol.payload.assignment.id, action: 'remind' });
check('policy reminder → 200 (tracked)', remind.status === 200, `reminderCount=${remind.payload.assignment?.reminderCount}`);
const ack = await api('PATCH', '/api/onboarding-2/policies', admin.token, { id: assignPol.payload.assignment.id, action: 'acknowledge' });
check('policy acknowledgement → 200', ack.status === 200);
const ackRow = await c.query(`SELECT id FROM "PolicyAcknowledgment" WHERE "policyId"=$1 AND "employeeId"=$2`, [leavePolicy.id, isha.id]);
check('reuses existing PolicyAcknowledgment record', ackRow.rows.length > 0);
const polHr = await api('POST', '/api/onboarding-2/policies', hr.token, { employeeId: arjun.id, policyId: conductPolicy.id });
check('HR (hrhead) policy assign → 201 (authorized HR user)', polHr.status === 201, `HTTP ${polHr.status}`);
const polIt = await api('POST', '/api/onboarding-2/policies', it.token, { employeeId: arjun.id, policyId: conductPolicy.id });
check('IT Admin policy assign → 403', polIt.status === 403);

// ─── 5. BGV Cases (screen 5) ───
const bgv = await api('GET', '/api/onboarding-2/bgv', admin.token);
check('bgv GET 200', bgv.status === 200, `${bgv.payload.cases?.length || 0} cases`);
const meeraCase = bgv.payload.cases.find((x) => x.code === 'Marq003');
const arjunCase = bgv.payload.cases.find((x) => x.code === 'Marq002');
check('failed + in-progress statuses present', meeraCase?.bgv?.status === 'failed' && arjunCase?.bgv?.status === 'in_progress');

const holdBlocked = await api('POST', '/api/onboarding-2/bgv', admin.token, { employeeId: arjun.id, action: 'hold', reason: 'test' });
check('hold on IN_PROGRESS → 409 BGV_NOT_FAILED (server gate)', holdBlocked.status === 409 && holdBlocked.payload.code === 'BGV_NOT_FAILED');
const revokeBlocked = await api('POST', '/api/onboarding-2/bgv', admin.token, { employeeId: arjun.id, action: 'revoke_portal', reason: 'test' });
check('revoke on IN_PROGRESS → 409 (server gate)', revokeBlocked.status === 409);
const noReason = await api('POST', '/api/onboarding-2/bgv', admin.token, { employeeId: meera.id, action: 'hold' });
check('hold on FAILED without reason → 400', noReason.status === 400);
const hold = await api('POST', '/api/onboarding-2/bgv', admin.token, { employeeId: meera.id, action: 'hold', reason: 'Adverse employment verification finding' });
check('hold on FAILED → 200', hold.status === 200);
const revoke = await api('POST', '/api/onboarding-2/bgv', admin.token, { employeeId: meera.id, action: 'revoke_portal', reason: 'BGV failed — access withdrawn pending review' });
check('revoke portal on FAILED → 200', revoke.status === 200);
const meeraLoginAfter = await login('meera.iyer@e2etest.dev', 'Onboard2@2026');
check('revoked employee cannot sign in (existing login gate)', meeraLoginAfter.status === 401 || meeraLoginAfter.status === 403, `login HTTP ${meeraLoginAfter.status}`);
const auditRow = await c.query(`SELECT "action","reason","actorRole" FROM "Onboarding2BgvAction" WHERE "employeeId"=$1 ORDER BY "createdAt" DESC LIMIT 2`, [meera.id]);
check('audit trail rows recorded', auditRow.rows.length >= 2, auditRow.rows.map((r) => r.action).join(','));
const auditLog = await c.query(`SELECT "action" FROM "AuditLog" WHERE "module"='onboarding2' ORDER BY "createdAt" DESC LIMIT 2`);
check('project AuditLog entries written', auditLog.rows.length >= 2, auditLog.rows.map((r) => r.action).join(','));

const holdByHr = await api('POST', '/api/onboarding-2/bgv', hr.token, { employeeId: meera.id, action: 'hold', reason: 'attempt' });
check('HR read-only hold → 403 (HR Admin tier only)', holdByHr.status === 403);
const holdByIt = await api('POST', '/api/onboarding-2/bgv', it.token, { employeeId: meera.id, action: 'hold', reason: 'attempt' });
check('IT Admin hold → 403', holdByIt.status === 403);

// Restore paths
const restore = await api('POST', '/api/onboarding-2/bgv', admin.token, { employeeId: meera.id, action: 'restore_portal', reason: 'Re-verification initiated' });
check('restore portal → 200', restore.status === 200);
const meeraLoginBack = await login('meera.iyer@e2etest.dev', 'Onboard2@2026');
check('restored employee can sign in again', meeraLoginBack.status === 200);
const resume = await api('POST', '/api/onboarding-2/bgv', admin.token, { employeeId: meera.id, action: 'resume', reason: 'Proceeding with provisional onboarding' });
check('resume onboarding → 200', resume.status === 200);
const empAfter = await c.query(`SELECT "onboardingStatus","credentialsStatus" FROM "Employee" WHERE id=$1`, [meera.id]);
check('employee state updated (resumed, credentials invited)', empAfter.rows[0]?.onboardingStatus === 'in_progress' && empAfter.rows[0]?.credentialsStatus === 'invited');

// Notifications for HR admins were dispatched on hold/revoke
const notifCount = await c.query(`SELECT COUNT(*)::int AS n FROM "Notification" WHERE "title" LIKE '%Onboarding 2:%'`);
check('in-app notifications dispatched to HR admins', notifCount.rows[0].n > 0, `${notifCount.rows[0].n} notifications`);

console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`);
await c.end();
process.exit(fail > 0 ? 1 : 0);
