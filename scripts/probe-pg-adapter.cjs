/* Probe: Prisma + PrismaPg adapter against the production Neon URL. */
const fs = require('fs');
const path = require('path');
(async () => {
  const url = fs.readFileSync('/tmp/prod-db-url.txt', 'utf8').trim();
  const { PrismaPg } = require('@prisma/adapter-pg');
  const { PrismaClient } = require(path.join(__dirname, '..', 'src', 'generated', 'prisma', 'client'));
  try {
    const adapter = new PrismaPg({ connectionString: url });
    const prisma = new PrismaClient({ adapter });
    const count = await prisma.tenant.count();
    console.log('prisma pg adapter OK — tenant count:', count);
    const u = await prisma.user.findUnique({ where: { email: 'hr@3boxeshrms.com' } });
    console.log('user hr@3boxeshrms.com exists:', Boolean(u), u && u.status);
  } catch (e) {
    console.log('PRISMA FAIL:', (e.message || '').slice(0, 500));
  }
})();
