/** Inspect tenants + their dedicated databases on the Neon platform DB.
 *  Credentials are read from scripts/seed-demo-candidates.mjs (already in repo). */
import fs from 'fs';
import pg from 'pg';

const src = fs.readFileSync('scripts/seed-demo-candidates.mjs', 'utf8');
const HOST = src.match(/HOST = '([^']+)'/)[1];
const USER = src.match(/USER = '([^']+)'/)[1];
const PASS = src.match(/PASS = '([^']+)'/)[1];

const conn = new pg.Client({ host: HOST, user: USER, password: PASS, database: 'neondb', ssl: { rejectUnauthorized: false } });
await conn.connect();

const tenants = await conn.query(`SELECT id, slug, name, status FROM "Tenant" ORDER BY "createdAt" DESC LIMIT 15`);
console.log('--- TENANTS ---');
for (const t of tenants.rows) console.log(`${t.slug}  |  ${t.name}  |  ${t.status}`);

let dbCols = [];
try {
  const cols = await conn.query(`SELECT column_name FROM information_schema.columns WHERE table_name='TenantDatabase'`);
  dbCols = cols.rows.map(r => r.column_name);
} catch (e) { console.log('TenantDatabase table error:', e.message); }
console.log('--- TenantDatabase columns ---', dbCols.join(', '));

if (dbCols.length) {
  const rows = await conn.query(`SELECT * FROM "TenantDatabase" LIMIT 15`);
  console.log('--- TENANT DATABASES ---');
  for (const r of rows.rows) {
    const masked = { ...r };
    for (const k of Object.keys(masked)) {
      if (/url|conn|password|host/i.test(k) && typeof masked[k] === 'string' && masked[k].length > 24) {
        masked[k] = masked[k].slice(0, 18) + '…<redacted>';
      }
    }
    console.log(JSON.stringify(masked));
  }
}
await conn.end();
