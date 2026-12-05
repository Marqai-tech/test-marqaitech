/** Check preboarding data richness in both demo tenant DBs + HR users on platform. */
import fs from 'fs';
import pg from 'pg';

const src = fs.readFileSync('scripts/seed-demo-candidates.mjs', 'utf8');
const HOST = src.match(/HOST = '([^']+)'/)[1];
const USER = src.match(/USER = '([^']+)'/)[1];
const PASS = src.match(/PASS = '([^']+)'/)[1];

async function q(db, sql) {
  const c = new pg.Client({ host: HOST, user: USER, password: PASS, database: db, ssl: { rejectUnauthorized: false } });
  await c.connect();
  const r = await c.query(sql).catch(e => ({ rows: [{ error: e.message }] }));
  await c.end();
  return r.rows;
}

for (const db of ['tenant_3boxes-hrms-demo', 'tenant_demo']) {
  console.log(`\n===== ${db} =====`);
  console.log('offers by status:', JSON.stringify(await q(db, `SELECT status, COUNT(*)::int AS n FROM "Offer" GROUP BY status`)));
  console.log('preboarding:', JSON.stringify(await q(db, `SELECT COUNT(*)::int AS n, COUNT("employeeId")::int AS hired FROM "PreboardingCandidate"`)));
  console.log('onb docs:', JSON.stringify(await q(db, `SELECT status, COUNT(*)::int AS n FROM "OnboardingDocument" GROUP BY status`)));
  console.log('bgv requests:', JSON.stringify(await q(db, `SELECT status, COUNT(*)::int AS n FROM "BgvRequest" GROUP BY status`)));
  console.log('vendors:', JSON.stringify(await q(db, `SELECT name, status FROM "VendorCompany" LIMIT 5`)));
  console.log('employees Marq:', JSON.stringify(await q(db, `SELECT "employeeId", "firstName", "lastName" FROM "Employee" WHERE "employeeId" ~ '^Marq' ORDER BY CAST(SUBSTRING("employeeId" FROM 'Marq([0-9]+)') AS INTEGER) DESC LIMIT 5`)));
  console.log('initiations:', JSON.stringify(await q(db, `SELECT status, COUNT(*)::int AS n FROM "PreboardingInitiation" GROUP BY status`)));
}

console.log('\n===== PLATFORM users (neondb) =====');
const c = new pg.Client({ host: HOST, user: USER, password: PASS, database: 'neondb', ssl: { rejectUnauthorized: false } });
await c.connect();
const tenants = await c.query(`SELECT id, slug FROM "Tenant" WHERE slug IN ('demo','3boxes-hrms-demo')`);
const map = Object.fromEntries(tenants.rows.map(t => [t.id, t.slug]));
const users = await c.query(`SELECT email, name, role, "tenantId", status FROM "User" WHERE "tenantId" IS NOT NULL LIMIT 60`);
for (const u of users.rows) {
  const slug = map[u.tenantId] || '?';
  if (slug !== '?' ) console.log(`${slug}  ${u.email}  ${u.role}  ${u.status}`);
}
await c.end();
