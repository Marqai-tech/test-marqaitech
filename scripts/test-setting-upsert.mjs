/** Replicate the failing Setting upsert using the app's own tenant-db helper. */
import fs from 'fs';
import pg from 'pg';

const src = fs.readFileSync('/home/z/my-project/scripts/seed-demo-candidates.mjs', 'utf8');
const conf = { host: src.match(/HOST = '([^']+)'/)[1], user: src.match(/USER = '([^']+)'/)[1], password: src.match(/PASS = '([^']+)'/)[1], ssl: { rejectUnauthorized: false } };
const p = new pg.Client({ ...conf, database: 'neondb' });
await p.connect();
const tdb = await p.query(`SELECT "connectionString" FROM "TenantDatabase" WHERE "databaseName"='tenant_3boxes-hrms-demo'`);
await p.end();

process.env.DATABASE_URL = tdb.rows[0].connectionString;
const { getDbForTenant } = await import('/home/z/my-project/src/lib/tenant-db.ts');
const db = await getDbForTenant('3boxes-hrms-demo');
const TENANT_ID = 'cmrmxegjy000604jv9ntgcshh';
try {
  const r = await db.setting.upsert({
    where: { tenantId_companyId_category_key: { tenantId: TENANT_ID, companyId: null, category: 'preboarding', key: 'bgvTiming' } },
    update: { value: 'strict', dataType: 'string' },
    create: { tenantId: TENANT_ID, companyId: null, category: 'preboarding', key: 'bgvTiming', value: 'strict', dataType: 'string' },
  });
  console.log('UPSERT OK:', r.id, r.key, r.value);
} catch (e) {
  console.log('UPSERT FAILED:', JSON.stringify({ m: e?.message, c: e?.code, meta: e?.meta, first3: String(e?.stack).split('\n').slice(0, 3) }).slice(0, 900));
} finally {
  await db.$disconnect().catch(() => {});
}
