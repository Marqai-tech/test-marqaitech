/** Debug PB-24b: per-check completion failing — prints full API responses. */
const fs = require('fs');
const pg = require('pg');
const bcryptjs = require('bcryptjs');
const BASE = 'http://localhost:3000';
const src = fs.readFileSync('/home/z/my-project/scripts/seed-demo-candidates.mjs', 'utf8');
const DB = {
  host: src.match(/HOST = '([^']+)'/)[1],
  user: src.match(/USER = '([^']+)'/)[1],
  password: src.match(/PASS = '([^']+)'/)[1],
  database: 'tenant_3boxes-hrms-demo',
  ssl: { rejectUnauthorized: false },
};

async function main() {
  const c = new pg.Client(DB); await c.connect();
  const uniq = Date.now();

  const login = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'e2e-hr@e2etest.demo', password: 'MarqAI@2026' }) }).then(r => r.json());
  const TOKEN = login.token;
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` };

  // seed candidate + accepted offer + application
  const email1 = `pb-dbg-${uniq}@e2etest.dev`;
  await c.query(`INSERT INTO "Candidate" ("id","tenantId","firstName","lastName","email","currentJobTitle","status","createdAt","updatedAt") VALUES ($1,'cmrmxegjy000604jv9ntgcshh','PB','Dbg',$2,'Engineer','active',NOW(),NOW())`, [`cand-dbg-${uniq}`, email1]);
  const deptId = (await c.query(`SELECT id FROM "Department" ORDER BY "createdAt" LIMIT 1`)).rows[0]?.id;
  let jp = await c.query(`SELECT id FROM "JobPosting" LIMIT 1`);
  await c.query(`INSERT INTO "JobApplication" ("id","candidateId","jobPostingId","candidateName","candidateEmail","status","appliedDate","createdAt","updatedAt") VALUES ($1,$2,$3,'PB Dbg',$4,'offer_accepted',NOW(),NOW(),NOW())`, [`app-dbg-${uniq}`, `cand-dbg-${uniq}`, jp.rows[0]?.id, email1]);
  await c.query(`INSERT INTO "Offer" ("id","candidateId","candidateName","candidateEmail","position","offeredSalary","offeredCurrency","joiningDate","probationPeriod","status","jobApplicationId","respondedAt","createdAt","updatedAt") VALUES ($1,$2,'PB Dbg',$3,'Engineer',900000,'INR',$4,6,'accepted',$5,NOW(),NOW(),NOW())`, [`off-dbg-${uniq}`, `cand-dbg-${uniq}`, email1, new Date(Date.now() + 10 * 864e5).toISOString(), `app-dbg-${uniq}`]);

  // start preboarding
  const inv = await fetch(`${BASE}/api/preboarding/brd/initiation`, { method: 'POST', headers: H, body: JSON.stringify({ action: 'send-invitation', offerId: `off-dbg-${uniq}`, candidateEmail: email1, candidateName: 'PB Dbg', jobTitle: 'Engineer', hrDetails: { joiningDate: new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10), departmentId: deptId, ctc: 900000 }, checklist: { 'Aadhaar Card': { requirement: 'Required' } } }) }).then(r => r.json()).catch(e => ({ err: String(e) }));
  console.log('invite:', JSON.stringify(inv).slice(0, 400));
  const pb = (await c.query(`SELECT * FROM "PreboardingCandidate" WHERE "candidateEmail"=$1 ORDER BY "createdAt" DESC LIMIT 1`, [email1])).rows[0];
  console.log('pb:', pb?.id, pb?.status);
  await c.query(`UPDATE "PreboardingCandidate" SET "portalSubmittedAt"=NOW(), "declarationAcceptedAt"=NOW() WHERE "id"=$1`, [pb.id]);
  // vendor + case
  await c.query(`INSERT INTO "VendorCompany" ("id","name","email","status","createdAt","updatedAt") VALUES ($1,'Dbg Vendor',$2,'active',NOW(),NOW())`, [`vc-dbg-${uniq}`, `v-dbg-${uniq}@vendore2e.dev`]);
  // vendor users
  await c.query(`INSERT INTO "VendorUser" ("id","vendorCompanyId","email","name","role","status","createdAt","updatedAt") VALUES ($1,$2,$3,'Dbg Admin','vendor_admin','active',NOW(),NOW())`, [`vua-dbg-${uniq}`, `vc-dbg-${uniq}`, `admin-dbg-${uniq}@vendore2e.dev`]);
  await c.query(`INSERT INTO "VendorUser" ("id","vendorCompanyId","email","name","role","status","createdAt","updatedAt") VALUES ($1,$2,$3,'Dbg Inv','vendor_employee','active',NOW(),NOW())`, [`vue-dbg-${uniq}`, `vc-dbg-${uniq}`, `inv-dbg-${uniq}@vendore2e.dev`]);
  await c.query(`UPDATE "VendorUser" SET "passwordHash"=$1 WHERE "email" IN ($2,$3)`, [bcryptjs.hashSync('Dbg@2026', 10), `admin-dbg-${uniq}@vendore2e.dev`, `inv-dbg-${uniq}@vendore2e.dev`]);


  // upload a doc
  const mkPdf = (label) => Buffer.from(`%PDF-1.4 unique content ${label} ${Date.now()}`).toString('base64');
  const docs = (await c.query(`SELECT id, status, required, "documentType" FROM "OnboardingDocument" WHERE "preboardingCandidateId"=$1`, [pb.id])).rows;
  console.log('docs:', JSON.stringify(docs));
  for (const d of docs.filter(x => x.required)) {
    const up = await fetch(`${BASE}/api/onboarding/documents/upload`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ documentId: d.id, fileDataUrl: 'data:application/pdf;base64,' + mkPdf('doc-' + d.documentType), fileName: `dbg-${d.documentType}.pdf`, fileSize: 64, mimeType: 'application/pdf' }) }).then(r => r.json()).catch(e => ({ err: String(e) }));
    const apr = await fetch(`${BASE}/api/preboarding/brd/documents`, { method: 'PATCH', headers: H, body: JSON.stringify({ documentId: d.id, action: 'approve' }) }).then(r => r.json());
    console.log(`${d.documentType}: up=${up.status || up.message ? 'ok' : JSON.stringify(up).slice(0,80)} approve=${apr.message || apr.error}`);
  }
  const doc = { id: docs[0].id };

  // consent
  const con = await fetch(`${BASE}/api/preboarding/brd/candidate/${pb.id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ action: 'record-consent', consentName: 'PB Dbg', source: 'candidate_declaration' }) }).then(r => r.json());
  console.log('consent:', JSON.stringify(con).slice(0, 200));

  const ini = await fetch(`${BASE}/api/bgv/initiate`, { method: 'POST', headers: H, body: JSON.stringify({ preboardingCandidateId: pb.id, vendorCompanyId: `vc-dbg-${uniq}`, checks: [{ type: 'identity', label: 'Identity Verification' }, { type: 'address', label: 'Address Verification' }], dueDate: new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10), documents: [doc.id] }) }).then(r => r.json());
  console.log('initiate:', JSON.stringify(ini).slice(0, 300));
  const bgvCase = (await c.query(`SELECT * FROM "BgvRequest" WHERE "preboardingCandidateId"=$1 LIMIT 1`, [pb.id])).rows[0];
  console.log('case:', bgvCase?.id, bgvCase?.status);

  const vLogin = await fetch(`${BASE}/api/vendor/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `admin-dbg-${uniq}@vendore2e.dev`, password: 'Dbg@2026' }) }).then(r => r.json());
  const vToken = vLogin.token || (vLogin.data && vLogin.data.token);
  const assign = await fetch(`${BASE}/api/vendor/requests/${bgvCase.id}/assign`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${vToken}` }, body: JSON.stringify({ vendorUserId: `vue-dbg-${uniq}` }) }).then(r => r.json());
  console.log('assign:', JSON.stringify(assign).slice(0, 200));

  const iLogin = await fetch(`${BASE}/api/vendor/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `inv-dbg-${uniq}@vendore2e.dev`, password: 'Dbg@2026' }) }).then(r => r.json());
  const iToken = iLogin.token || (iLogin.data && iLogin.data.token);

  const checks = (await c.query(`SELECT id, "checkType" FROM "BgvCheck" WHERE "bgvRequestId"=$1`, [bgvCase.id])).rows;
  console.log('checks:', JSON.stringify(checks));

  const STRUCTURED = {
    identity: { idType: 'Aadhaar', idNumber: 'XXXX XXXX 1234', nameOnId: 'PB Dbg', idStatus: 'Valid' },
    address: { addressType: 'Current', fullAddress: '1 Test Street, Hyderabad', stayConfirmed: 'Yes', verifiedVia: 'Utility Bill' },
  };
  const EVIDENCE_SLOTS = { identity: ['id_document_copy', 'verification_proof'], address: ['address_proof'] };

  for (const ch of checks) {
    for (const slot of (EVIDENCE_SLOTS[ch.checkType] || ['other'])) {
      const ev = await fetch(`${BASE}/api/vendor/requests/${bgvCase.id}/checks/${ch.id}/evidence`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${iToken}` }, body: JSON.stringify({ evidenceType: slot, fileName: `${ch.checkType}-${slot}.pdf`, dataBase64: mkPdf(`ev-${ch.checkType}-${slot}`), mimeType: 'application/pdf' }) }).then(r => r.json()).catch(e => ({ err: String(e) }));
      console.log(`evidence ${ch.checkType}/${slot}:`, JSON.stringify(ev).slice(0, 250));
    }
    const patch = await fetch(`${BASE}/api/vendor/requests/${bgvCase.id}/checks/${ch.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${iToken}` }, body: JSON.stringify({ status: 'completed', result: 'Clear', verificationDate: new Date().toISOString().slice(0, 10), findings: 'Verified from source — no discrepancy', verificationMethod: 'Document Inspection', structuredData: STRUCTURED[ch.checkType] || {} }) }).then(r => r.json()).catch(e => ({ err: String(e) }));
    console.log(`patch ${ch.checkType}:`, JSON.stringify(patch).slice(0, 450));
  }
  const done = (await c.query(`SELECT COUNT(*)::int AS n FROM "BgvCheck" WHERE "bgvRequestId"=$1 AND status='completed'`, [bgvCase.id])).rows[0];
  console.log('completed:', done.n, '/', checks.length);

  const reportRes = await fetch(`${BASE}/api/vendor/requests/${bgvCase.id}/submit-report`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${iToken}` }, body: JSON.stringify({ summary: 'All clear' }) });
  const report = await reportRes.json().catch(() => ({}));
  console.log('report submit:', reportRes.status, JSON.stringify(report).slice(0, 300));

  await c.end();
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
