/**
 * E2E verification seeding for the Onboarding 2 module (LOCAL embedded PG).
 * Follows the approved dev/test seeding pattern (see seed-demo-candidate-local.mjs).
 *
 * Creates 3 preboarding candidates with APPROVED documents and different
 * BGV statuses, then drives the REAL /api/onboarding/convert-to-employee
 * API (the canonical Preboarding → employee-account handoff) so Onboarding 2
 * has genuine employee records to work with:
 *   1. Isha Verma   — BGV cleared   (passed)
 *   2. Arjun Nair   — BGV in_progress
 *   3. Meera Iyer   — BGV failed    (for the hold/revoke matrix)
 *
 * Run: node scripts/e2e-onboarding2-local.mjs
 */
import pg from 'pg';

const URL = process.env.LOCAL_PG_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/postgres';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const c = new pg.Client({ connectionString: URL });
await c.connect();

const EMAILS = {
  isha: 'isha.verma@e2etest.dev',
  arjun: 'arjun.nair@e2etest.dev',
  meera: 'meera.iyer@e2etest.dev',
};
const PEOPLE = [
  { key: 'isha', name: 'Isha Verma', email: EMAILS.isha, title: 'Product Designer', bgv: 'cleared', joinDays: 10 },
  { key: 'arjun', name: 'Arjun Nair', email: EMAILS.arjun, title: 'Backend Engineer', bgv: 'in_progress', joinDays: 14 },
  { key: 'meera', name: 'Meera Iyer', email: EMAILS.meera, title: 'Data Analyst', bgv: 'failed', joinDays: 18 },
];

const meta = await c.query(`SELECT "id" FROM "Department" ORDER BY "createdAt" ASC LIMIT 1`);
const deptId = meta.rows[0]?.id;
const desig = await c.query(`SELECT "id" FROM "Designation" ORDER BY "createdAt" ASC LIMIT 1`);
const desigId = desig.rows[0]?.id;
console.log('department:', deptId, '| designation:', desigId);

// ─── Ensure the preboarding document table exists (same DDL as schema-sync) ───
await c.query(`CREATE TABLE IF NOT EXISTS "OnboardingDocument" (
  "id" TEXT NOT NULL,
  "preboardingCandidateId" TEXT NOT NULL,
  "candidateEmail" TEXT NOT NULL,
  "documentType" TEXT NOT NULL,
  "documentLabel" TEXT NOT NULL,
  "fileName" TEXT,
  "fileData" TEXT,
  "fileMimeType" TEXT,
  "fileSize" INTEGER,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "uploadedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
  "reviewedById" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "reviewNotes" TEXT,
  "rejectionReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OnboardingDocument_pkey" PRIMARY KEY ("id")
)`);
await c.query(`CREATE INDEX IF NOT EXISTS "OnboardingDocument_preboardingCandidateId_idx" ON "OnboardingDocument"("preboardingCandidateId")`);
await c.query(`ALTER TABLE "OnboardingDocument" ADD COLUMN IF NOT EXISTS "required" BOOLEAN DEFAULT true`);

for (const person of PEOPLE) {
  // ─── PreboardingCandidate with cleared documents ───
  let pb = await c.query(`SELECT id FROM "PreboardingCandidate" WHERE LOWER("candidateEmail")=$1`, [person.email]);
  let pbId;
  if (!pb.rows.length) {
    pbId = `e2e2-pb-${person.key}`;
    const joinDate = new Date(Date.now() + person.joinDays * 864e5).toISOString().slice(0, 10);
    await c.query(
      `INSERT INTO "PreboardingCandidate"
         ("id","candidateName","candidateEmail","candidatePhone","jobTitle","offeredSalary","currency","offerDate","joiningDate",
          "onboardingStatus","status","backgroundCheckStatus","preboardingStage","createdAt","updatedAt")
       VALUES ($1,$2,$3,'+91-9800000000',$4,1100000,'INR',NOW(),$5,'pending','offer_accepted',$6,'ready_to_join',NOW(),NOW())`,
      [pbId, person.name, person.email, person.title, joinDate, person.bgv],
    );
    console.log(`seeded PreboardingCandidate ${person.key} (bgv=${person.bgv})`);
  } else { pbId = pb.rows[0].id; console.log(`PreboardingCandidate ${person.key} exists`); }

  // Approve the required document set so the joining gate passes.
  const DOCS = [['aadhaar', 'Aadhaar Card'], ['pan', 'PAN Card'], ['education_cert', 'Educational Certificate'], ['bank_proof', 'Bank Account Proof']];
  for (const [type, label] of DOCS) {
    const docId = `e2e2-doc-${person.key}-${type}`;
    const ex = await c.query(`SELECT id FROM "OnboardingDocument" WHERE id=$1`, [docId]);
    if (ex.rows.length) continue;
    await c.query(
      `INSERT INTO "OnboardingDocument" ("id","preboardingCandidateId","candidateEmail","documentType","documentLabel","required","status","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,true,'approved',NOW(),NOW())`,
      [docId, pbId, person.email, type, label],
    );
  }
}

// ─── Login as HR admin and convert each candidate through the REAL API ───
const loginRes = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'admin@3boxeshrms.com', password: 'admin123' }),
});
const login = await loginRes.json();
const token = login.token || login.accessToken;
if (!token) throw new Error('Admin login failed: ' + JSON.stringify(login).slice(0, 200));

for (const person of PEOPLE) {
  const pbRow = await c.query(`SELECT id FROM "PreboardingCandidate" WHERE LOWER("candidateEmail")=$1`, [person.email]);
  const pbId = pbRow.rows[0].id;
  const res = await fetch(`${BASE}/api/onboarding/convert-to-employee`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ preboardingCandidateId: pbId, password: 'Onboard2@2026', departmentId: deptId, designationId: desigId }),
  });
  const payload = await res.json().catch(() => ({}));
  console.log(`convert ${person.key}: HTTP ${res.status}`, res.ok ? `→ employee ${payload.employee?.employeeId || payload.employeeId || '(created)'}` : JSON.stringify(payload).slice(0, 220));
}

// Also add one BGV case reference for the failed candidate (mirrors vendor flow state).
await c.close();
console.log('done');
