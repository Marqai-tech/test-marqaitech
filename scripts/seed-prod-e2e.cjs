const pg = require('pg');
const bcryptjs = require('bcryptjs');
(async () => {
  const url = require('fs').readFileSync('/tmp/prod-db-url.txt','utf8').trim();
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  const uniq = Date.now();
  await c.query('INSERT INTO "VendorCompany" ("id","name","email","phone","status","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,NOW(),NOW()) ON CONFLICT DO NOTHING', ['vc-e2e-prod', 'E2E Check Services (Demo)', 'vendor-admin-e2e@vendore2e.dev', '+91 90000 00001', 'active']);
  const hash = bcryptjs.hashSync('Vendor@2026', 10);
  await c.query('INSERT INTO "VendorUser" ("id","vendorCompanyId","email","name","role","status","passwordHash","passwordSetAt","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,NOW(),NOW(),NOW()) ON CONFLICT DO NOTHING', ['vu-e2e-prod-admin', 'vc-e2e-prod', 'vendor-admin-e2e@vendore2e.dev', 'Vendor Admin E2E', 'vendor_admin', 'active', hash]);
  await c.query('INSERT INTO "VendorUser" ("id","vendorCompanyId","email","name","role","status","passwordHash","passwordSetAt","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,NOW(),NOW(),NOW()) ON CONFLICT DO NOTHING', ['vu-e2e-prod-inv', 'vc-e2e-prod', 'investigator-e2e@vendore2e.dev', 'Investigator E2E', 'vendor_employee', 'active', hash]);
  const portalHash = bcryptjs.hashSync('Welcome@123', 10);
  const cands = [
    ['pb-e2e-priya', 'E2E Priya Sharma', 'e2e-priya@e2etest.dev', 'QA Engineer', 'bgv_pending', 'pending', false],
    ['pb-e2e-aman', 'E2E Aman Verma', 'e2e-aman@e2etest.dev', 'Data Analyst', 'bgv_pending', 'pending', true],
    ['pb-e2e-neha', 'E2E Neha Kapoor', 'e2e-neha@e2etest.dev', 'Marketing Specialist', 'bgv_pending', 'in_progress', true],
    ['pb-e2e-arjun', 'E2E Arjun Mehta', 'e2e-arjun@e2etest.dev', 'Product Designer', 'provisional_employee', 'cleared', false],
    ['pb-e2e-rohan', 'E2E Rohan Gupta', 'e2e-rohan@e2etest.dev', 'DevOps Engineer', 'active_employee', 'cleared', true],
    ['pb-e2e-divya', 'E2E Divya Nair', 'e2e-divya@e2etest.dev', 'HR Executive', 'provisional_employee', 'failed', true],
  ];
  const dept = (await c.query('SELECT id FROM "Department" LIMIT 1')).rows[0]?.id || null;
  const desig = (await c.query('SELECT id FROM "Designation" LIMIT 1')).rows[0]?.id || null;
  for (const [id, name, email, title, onb, bgv, submitted] of cands) {
    const exists = await c.query('SELECT id FROM "PreboardingCandidate" WHERE "candidateEmail"=$1', [email]);
    if (exists.rows.length) { console.log('exists:', email); continue; }
    const stage = onb === 'bgv_pending' ? (submitted ? 'verification' : 'details_pending') : 'ready_to_join';
    const tsOrNull = submitted ? new Date().toISOString() : null;
    const doj = new Date(Date.now() + 10 * 864e5).toISOString();
    const nameOrNull = tsOrNull ? name : null;
    const consentSrc = tsOrNull ? 'candidate_declaration' : null;
    await c.query(
      'INSERT INTO "PreboardingCandidate" ("id","candidateName","candidateEmail","candidatePhone","jobTitle","departmentId","designationId","employmentType","ctc","currency","offerDate","joiningDate","startDate","onboardingStatus","status","preboardingStage","backgroundCheckStatus","portalSubmittedAt","declarationAcceptedAt","declarationName","bgvConsentAcceptedAt","bgvConsentName","bgvConsentSource","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW(),$11,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NOW(),NOW())',
      [id, name, email, '+91 90000 10001', title, dept, desig, 'full-time', 900000, 'INR', doj, onb, 'document_collection', stage, bgv, tsOrNull, tsOrNull, nameOrNull, tsOrNull, nameOrNull, consentSrc],
    );
    await c.query('INSERT INTO "CandidatePortalUser" ("id","candidateEmail","candidateName","passwordHash","passwordSetAt","createdAt","updatedAt") VALUES ($1,$2,$3,$4,NOW(),NOW(),NOW()) ON CONFLICT DO NOTHING', ['cpu-' + id, email, name, portalHash]);
    const docs = [['aadhaar','Aadhaar Card'],['pan','PAN Card'],['education_cert','Educational Certificate'],['bank_proof','Bank Account Proof']];
    const docStatus = onb === 'active_employee' || bgv === 'cleared' || bgv === 'failed' ? 'approved' : (submitted ? 'submitted' : 'pending');
    for (const [t, l] of docs) {
      await c.query('INSERT INTO "OnboardingDocument" ("id","preboardingCandidateId","candidateEmail","documentType","documentLabel","required","status","fileName","uploadedAt","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8,NOW(),NOW())', ['doc-e2e-' + id.slice(-6) + '-' + t, id, email, t, l, docStatus, (docStatus !== 'pending') ? t + '.pdf' : null, docStatus !== 'pending' ? new Date().toISOString() : null]);
    }
    console.log('seeded:', email, onb, bgv);
  }
  await c.end();
  console.log('SEED DONE');
})().catch(e => { console.log('ERR', e.message.slice(0, 200)); process.exit(1); });
