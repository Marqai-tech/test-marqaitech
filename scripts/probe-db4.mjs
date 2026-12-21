import pg from 'pg';
import bcryptjs from 'bcryptjs';
const cfg={host:'ep-blue-fire-aqk8jxd2.c-8.us-east-1.aws.neon.tech',user:'neondb_owner',password:'REDACTED-pw-see-env',database:'neondb',ssl:{rejectUnauthorized:false}};
const c=new pg.Client(cfg); await c.connect();
const td=await c.query(`SELECT td."databaseName", td."connectionString" cs FROM "TenantDatabase" td JOIN "Tenant" t ON t.id=td."tenantId" WHERE t.slug='3boxes-recruitment-qa'`);
console.log('TENANT DB:', td.rows[0]?.databaseName || 'NOT FOUND');
if (!td.rows.length) { await c.end(); process.exit(0); }
const url=td.rows[0].cs.replace('Pooler','pooler');
await c.end();
const t2=new pg.Client({connectionString:url,ssl:{rejectUnauthorized:false}}); await t2.connect();
const us=await t2.query(`SELECT email, "employeeId", name, role, status FROM "User" ORDER BY "createdAt" LIMIT 60`);
console.log('USERS:', us.rows.length);
for (const r of us.rows) console.log(`${r.email} | empId:${r.employeeId||'-'} | ${r.role} | ${r.name}`);
const m=await t2.query(`SELECT email, password FROM "User" WHERE email ILIKE ANY(ARRAY['%madhuri%','%amrutha%','%amritha%','%mohit%','%itadmin%','%manoj%','%siraj%'])`);
for (const u of m.rows){ const ok=await bcryptjs.compare('Test@1234',u.password); console.log('PWD', u.email, ok?'Test@1234 OK':'DIFFERENT'); }
await t2.end();
