/**
 * Create two temporary QA users (caller + callee) for browser push testing,
 * cloning the tenant/department shape of an existing active employee.
 * Run: node scripts/qa-create-call-users.cjs
 * Cleanup happens via scripts/qa-cleanup-call-users.cjs
 */
const fs = require('fs');
const { neon } = require('@neondatabase/serverless');
const bcryptjs = require('bcryptjs');

const PASSWORD = 'Zqa#Ring2025';

async function main() {
  const sql = neon(fs.readFileSync('/tmp/prod-db-url.txt', 'utf8').trim());

  // Shape source: an existing active employee in the platform tenant.
  const base = await sql.query("SELECT * FROM \"Employee\" WHERE email='rohan.sharma.test99@gmail.com' LIMIT 1");
  if (!base[0]) throw new Error('Base employee not found');
  const b = base[0];

  const hash = await bcryptjs.hash(PASSWORD, 10);
  const stamp = Date.now();
  const users = [
    { email: `zqa.caller.${stamp}@marqaitech.com`, first: 'ZqaCaller', last: 'One' },
    { email: `zqa.callee.${stamp}@marqaitech.com`, first: 'ZqaCallee', last: 'Two' },
  ];
  const out = [];
  for (const u of users) {
    const userId = `usr-zqa-${stamp}-${u.first.toLowerCase()}`;
    const empId = `emp-zqa-${stamp}-${u.first.toLowerCase()}`;
    await sql.query(
      `INSERT INTO "User" ("id","email","password","name","tenantId","role","status","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,'employee','active',NOW(),NOW())`,
      [userId, u.email, hash, `${u.first} ${u.last}`, b.tenantId ?? null],
    );
    await sql.query(
      `INSERT INTO "Employee" ("id","employeeId","firstName","lastName","email","status","userId","departmentId","designationId","companyId","dateOfJoining","employeeStatus","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,'active',$6,$7,$8,$9,NOW(),'active',NOW(),NOW())`,
      [empId, `ZQA${stamp}-${u.first.toLowerCase()}`, u.first, u.last, u.email, userId, b.departmentId, b.designationId, b.companyId],
    );
    out.push({ email: u.email, userId, employeeId: empId });
  }
  fs.writeFileSync('/tmp/zqa-users.json', JSON.stringify({ password: PASSWORD, users: out }, null, 2));
  console.log('Created QA users:\n', JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
