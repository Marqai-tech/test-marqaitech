#!/bin/bash
# Start the dev server with the Neon platform DB.
#
# WHY THIS SCRIPT EXISTS: the sandbox exports a global DATABASE_URL
# (file:/home/z/my-project/db/custom.db — an empty SQLite placeholder) which
# OVERRIDES .env (process env beats .env files in Next.js). Starting
# `bun run dev` directly therefore points the app at an empty database and
# every tenant/user query fails. This script forces the Neon platform DB.
#
# Usage:  scripts/run-dev-local.sh   (runs in background, logs to dev.log)
cd /home/z/my-project
export DATABASE_URL='postgresql://neondb_owner:npg_pxZd8woKe4WB@ep-blue-fire-aqk8jxd2-pooler.c-8.us-east-1.aws.neon.tech/neondb?sslmode=require'
exec bun run dev
