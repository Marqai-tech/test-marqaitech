import { neon } from '@neondatabase/serverless';
import bcrypt from 'bcryptjs';
const sql = neon('postgresql://neondb_owner:npg_mPFEaAq6v8gy@ep-round-salad-bi2cf6xx-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require');
const rows = await sql`SELECT email, password FROM "User" WHERE email IN ('madhuri@marqaitech.com','amrutha@marqaitech.com','manoj@marqaitech.com','verify.onb@marqaitech.com')`;
for (const r of rows) {
  const ok = r.password ? await bcrypt.compare('MarqAI@2026', r.password) : false;
  console.log(r.email, '-> MarqAI@2026 match:', ok, '| hash prefix:', (r.password || '').slice(0, 20));
}
