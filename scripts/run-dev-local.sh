#!/bin/bash
# Start the dev server with the CURRENT production Neon platform DB.
#
# WHY THIS SCRIPT EXISTS: the sandbox exports a global DATABASE_URL
# (file:/home/z/my-project/db/custom.db — an empty SQLite placeholder) which
# OVERRIDES .env (process env beats .env files in Next.js). Starting
# `bun run dev` directly therefore points the app at an empty database and
# every tenant/user query fails. This script forces the same Neon platform DB
# the Vercel deployment uses, plus the local VAPID keys.
#
# The URL lives in .env as the single source of truth (same value the Vercel
# project has). Never hardcode it here — it changed once already (blue-fire →
# round-salad) and a stale hardcode silently points the sandbox at a dead DB.
#
# Usage:  scripts/run-dev-local.sh   (runs in foreground; wrap with nohup/setsid)
cd /home/z/my-project || exit 1
if [ -f .env ] && grep -q '^DATABASE_URL=postgresql://' .env; then
  export DATABASE_URL="$(grep '^DATABASE_URL=postgresql://' .env | head -1 | cut -d= -f2-)"
fi
# Web Push needs a secure context — localhost qualifies; these keys are loaded
# from .env as well but the shell may strip them, so re-export defensively.
grep -E '^VAPID_(PUBLIC_KEY|PRIVATE_KEY|SUBJECT)=' .env 2>/dev/null | while IFS= read -r line; do export "$line"; done
exec bun run dev
