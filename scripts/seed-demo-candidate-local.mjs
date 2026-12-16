/** Seed a demo preboarding candidate in the LOCAL embedded Postgres
 *  (127.0.0.1:5433) so the candidate-portal wizard can be captured E2E.
 *
 *  Creates:
 *   - Candidate row (recruitment pipeline)
 *   - Accepted Offer row (satisfies preboarding guard + HR screens)
 *   - PreboardingCandidate row (wizard + portal-state)
 *   - 6 OnboardingDocument rows (pending uploads for the wizard)
 *
 *  Idempotent: upserts by email / fixed ids.
 *  Run: node scripts/seed-demo-candidate-local.mjs
 */
import pg from 'pg';

const URL = process.env.LOCAL_PG_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/postgres';
const c = new pg.Client({ connectionString: URL });
await c.connect();

const TENANT_ID = 'cmxn2uq3h000158q8mmex54pz';
const EMAIL = 'rohan.mehta@e2etest.dev';
const NAME = 'Rohan Mehta';
const TITLE = 'Frontend Engineer';
const JOINDATE = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);

// ─── Candidate ───
let cand = await c.query(`SELECT id FROM "Candidate" WHERE LOWER("email")=$1`, [EMAIL]);
let candId = cand.rows[0]?.id;
if (!candId) {
  candId = 'cand-e2e-rohan';
  await c.query(
    `INSERT INTO "Candidate" ("id","tenantId","firstName","lastName","email","currentJobTitle","status","createdAt","updatedAt")
     VALUES ($1,$2,'Rohan','Mehta',$3,$4,'active',NOW(),NOW())`,
    [candId, TENANT_ID, EMAIL, TITLE],
  );
  console.log('seeded Candidate');
} else console.log('Candidate exists');

// ─── Accepted Offer ───
const offer = await c.query(`SELECT id FROM "Offer" WHERE LOWER("candidateEmail")=$1`, [EMAIL]);
if (!offer.rows.length) {
  await c.query(
    `INSERT INTO "Offer" ("id","candidateId","candidateName","candidateEmail","position","department","offeredSalary","offeredCurrency","joiningDate","probationPeriod","status","respondedAt","createdAt","updatedAt")
     VALUES ('off-e2e-rohan',$1,$2,$3,$4,'Engineering',1200000,'INR',$5,90,'accepted',NOW(),NOW(),NOW())`,
    [candId, NAME, EMAIL, TITLE, JOINDATE],
  );
  console.log('seeded Offer (accepted)');
} else console.log('Offer exists');

// ─── PreboardingCandidate ───
const pb = await c.query(`SELECT id FROM "PreboardingCandidate" WHERE LOWER("candidateEmail")=$1`, [EMAIL]);
let pbId;
if (!pb.rows.length) {
  pbId = 'e2e-pb-rohan';
  await c.query(
    `INSERT INTO "PreboardingCandidate"
       ("id","candidateName","candidateEmail","candidatePhone","jobTitle","offeredSalary","currency","offerDate","joiningDate",
        "onboardingStatus","status","backgroundCheckStatus","preboardingStage","offerId","createdAt","updatedAt")
     VALUES ($1,$2,$3,'+91-9876543210',$4,1200000,'INR',NOW(),$5,'pending','offer_accepted','pending','initiated','off-e2e-rohan',NOW(),NOW())`,
    [pbId, NAME, EMAIL, TITLE, JOINDATE],
  );
  console.log('seeded PreboardingCandidate');
} else { pbId = pb.rows[0].id; console.log('PreboardingCandidate exists'); }

// ─── OnboardingDocument set (6 pending) ───
const DOCS = [
  ['aadhaar', 'Aadhaar Card'],
  ['pan', 'PAN Card'],
  ['education_cert', 'Educational Certificate'],
  ['experience_letter', 'Previous Employment Experience Letter'],
  ['bank_proof', 'Bank Account Proof'],
  ['address_proof', 'Address Proof'],
];
for (const [type, label] of DOCS) {
  const docId = `e2e-doc-rohan-${type}`;
  const ex = await c.query(`SELECT id FROM "OnboardingDocument" WHERE id=$1`, [docId]);
  if (ex.rows.length) { console.log('doc exists:', type); continue; }
  await c.query(
    `INSERT INTO "OnboardingDocument" ("id","preboardingCandidateId","candidateEmail","documentType","documentLabel","required","status","createdAt","updatedAt")
     VALUES ($1,$2,$3,$4,$5,true,'pending',NOW(),NOW())`,
    [docId, pbId, EMAIL, type, label],
  );
  console.log('seeded doc:', type);
}

console.log('DONE — candidate portal should now show Preboarding for', EMAIL);
await c.end();
