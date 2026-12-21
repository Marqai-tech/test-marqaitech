import pg from 'pg';
const HOST='ep-blue-fire-aqk8jxd2.c-8.us-east-1.aws.neon.tech';
const cfg={host:HOST,user:'neondb_owner',password:'REDACTED-pw-see-env',database:'neondb',ssl:{rejectUnauthorized:false}};
const c=new pg.Client(cfg); await c.connect();
const t=await c.query(`SELECT id, slug, name, status FROM "Tenant" ORDER BY "createdAt" DESC LIMIT 20`).catch(e=>({err:e.message}));
console.log('TENANTS:', JSON.stringify(t.rows||t.err,null,1).slice(0,1500));
const td=await c.query(`SELECT "tenantId", slug, "databaseName", substring("connectionString",1,80) cs FROM "TenantDatabase" LIMIT 20`).catch(e=>({err:e.message}));
console.log('TENANT_DBS:', JSON.stringify(td.rows||td.err,null,1).slice(0,2000));
await c.end();
