import pg from 'pg';
import bcryptjs from 'bcryptjs';
const cfg={host:'ep-blue-fire-aqk8jxd2-pooler.c-8.us-east-1.aws.neon.tech',user:'neondb_owner',password:'REDACTED-pw-see-env',database:'tenant_3boxes-hrms-demo',ssl:{rejectUnauthorized:false}};
const c=new pg.Client(cfg); await c.connect();
const us=await c.query(`SELECT id, email, name, role, status, substring(password,1,20) pwh FROM "User" ORDER BY "createdAt" LIMIT 30`);
console.log('USERS:', us.rows.length);
for (const r of us.rows) console.log(`${r.email} | ${r.role} | ${r.status} | ${r.pwh}`);
// verify marqshaik password candidates
const m=await c.query(`SELECT email, password FROM "User" WHERE email ILIKE '%marqshaik%'`);
const cands=['MarqAI@2026','Password@123','Demo@2026','Admin@123','password123','3boxes@2026','marqai@2026','admin123','hr123','MarqAI@123','Marqaitech@2026','marqai@2025','Marq@2026'];
for (const u of m.rows){
  for (const p of cands){ if (await bcryptjs.compare(p,u.password)) { console.log('MATCH:',u.email,'->',p); break; } }
}
await c.end();
