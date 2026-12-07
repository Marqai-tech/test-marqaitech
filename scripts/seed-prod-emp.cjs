const pg = require('pg');
(async () => {
  const url = require('fs').readFileSync('/tmp/prod-db-url.txt','utf8').trim();
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  const dept = (await c.query('SELECT id FROM "Department" LIMIT 1')).rows[0]?.id;
  const desig = (await c.query('SELECT id FROM "Designation" LIMIT 1')).rows[0]?.id;
  const mgr = (await c.query('SELECT id FROM "Employee" LIMIT 1')).rows[0]?.id || null;
  const rows = [
    ['pb-e2e-arjun', 'E2E Arjun Mehta', 'e2e-arjun@e2etest.dev', 'emp-e2e-arjun', 'Marq701', false],
    ['pb-e2e-divya', 'E2E Divya Nair', 'e2e-divya@e2etest.dev', 'emp-e2e-divya', 'Marq702', false],
    ['pb-e2e-rohan', 'E2E Rohan Gupta', 'e2e-rohan@e2etest.dev', 'emp-e2e-rohan', 'Marq703', true],
  ];
  for (const [pbId, name, email, empId, code, finalized] of rows) {
    const exists = await c.query('SELECT id FROM "Employee" WHERE "preboardingCandidateId"=$1', [pbId]);
    if (exists.rows.length) { console.log('exists emp:', code); continue; }
    await c.query(
      'INSERT INTO "Employee" ("id","employeeId","firstName","lastName","email","departmentId","designationId","reportingManagerId","dateOfJoining","employeeStatus","employeeType","workMode","status","preboardingCandidateId","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),$9,$10,$11,$12,$13,NOW(),NOW())',
      [empId, code, name.split(' ')[1] || name, name.split(' ')[2] || '', email, dept, desig, mgr, finalized ? 'probation' : 'probation', 'full-time', 'office', 'active', pbId],
    );
    if (finalized) {
      await c.query('UPDATE "PreboardingCandidate" SET "employeeId"=$1, "joinedFinalizedAt"=NOW(), "actualJoiningDate"=NOW(), "activationSentAt"=NOW(), "companyEmail"=$2 WHERE "id"=$3', [empId, email, pbId]);
    } else {
      await c.query('UPDATE "PreboardingCandidate" SET "employeeId"=$1, "activationSentAt"=NOW(), "companyEmail"=$2 WHERE "id"=$3', [empId, email, pbId]);
    }
    console.log('seeded emp:', code, 'finalized:', finalized);
  }
  await c.end();
  console.log('DONE');
})().catch(e => { console.log('ERR', e.message.slice(0, 200)); process.exit(1); });
