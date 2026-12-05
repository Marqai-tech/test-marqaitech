/** Check the accepted offer in tenant_3boxes-hrms-demo vs preboarding emails. */
import fs from 'fs';
import pg from 'pg';
const src = fs.readFileSync('scripts/seed-demo-candidates.mjs', 'utf8');
const HOST = src.match(/HOST = '([^']+)'/)[1];
const USER = src.match(/USER = '([^']+)'/)[1];
const PASS = src.match(/PASS = '([^']+)'/)[1];
const c = new pg.Client({ host: HOST, user: USER, password: PASS, database: 'tenant_3boxes-hrms-demo', ssl: { rejectUnauthorized: false } });
await c.connect();
const offers = await c.query(`SELECT id, "candidateName", "candidateEmail", status, "respondedAt", "position" FROM "Offer" ORDER BY "createdAt" DESC LIMIT 10`);
console.log('--- OFFERS ---');
for (const o of offers.rows) console.log(`${o.status}  ${o.candidateEmail}  ${o.position}  responded=${o.respondedAt}`);
const pbs = await c.query(`SELECT id, "candidateEmail", "onboardingStatus" FROM "PreboardingCandidate"`);
console.log('--- PREBOARDING EMAILS ---');
for (const p of pbs.rows) console.log(`${p.candidateEmail}  ${p.onboardingStatus}`);
await c.end();
