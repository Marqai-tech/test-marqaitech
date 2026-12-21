import pg from 'pg';
import bcryptjs from 'bcryptjs';
const cfg={host:'ep-blue-fire-aqk8jxd2.c-8.us-east-1.aws.neon.tech',user:'neondb_owner',password:'REDACTED-pw-see-env',database:'neondb',ssl:{rejectUnauthorized:false}};
const c=new pg.Client(cfg); await c.connect();
const cols=await c.query(`SELECT column_name FROM information_schema.columns WHERE table_name='TenantDatabase'`);
console.log('TD COLS:', cols.rows.map(r=>r.column_name).join(','));
const td=await c.query(`SELECT * FROM "TenantDatabase" LIMIT 10`);
for (const r of td.rows) console.log(JSON.stringify({...r, connectionString:(r.connectionString||'').slice(0,100)+'...'}));
await c.end();
