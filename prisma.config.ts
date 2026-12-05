// Prisma 7 configuration.
// In Prisma 7 the connection URL no longer lives in schema.prisma —
// it is provided here (loaded from .env) and passed to the driver
// adapters in src/lib/db.ts at runtime.
import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: process.env.DATABASE_URL ?? 'file:./db/custom.db',
  },
});
