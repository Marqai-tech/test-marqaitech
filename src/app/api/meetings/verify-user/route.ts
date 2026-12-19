import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * POST /api/meetings/verify-user
 *
 * Called by the MiroTalk SFU server (HOST_USERS_FROM_DB=true +
 * USERS_API_ENDPOINT pointing here) whenever a participant joins with an
 * HRMS-issued join token. MiroTalk sends:
 *   { email, username, password, api_secret_key }
 *
 * The api_secret_key must match MIROTALK_API_KEY in the backend .env
 * (the same secret the SFU holds as USERS_API_SECRET / API_KEY_SECRET) —
 * this endpoint is SERVER-TO-SERVER (SFU → HRMS), there is no user JWT.
 *
 * The token's `password` field is a deterministic per-identity string minted
 * by the HRMS backend (roomPasswordFor()) purely to satisfy the SFU's
 * non-empty-password format validator; identity IS the credential here.
 *
 * NOTE: the lookup uses the platform DB. In shared-DB deployments every
 * tenant's employees live here; with dedicated per-tenant databases the SFU
 * has no tenant context, so cross-tenant employees should be resolved via a
 * tenant-specific SFU deployment if needed.
 *
 * Response: { message: true }  -> valid HRMS employee (SFU admits the peer)
 *           { message: false } -> unknown user (SFU shows Unauthorized)
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const { email, username, password, api_secret_key } = body ?? {};

  const expected = process.env.MIROTALK_API_KEY;
  if (!expected || typeof api_secret_key !== 'string' || api_secret_key !== expected) {
    console.error('[MiroTalk verify-user] Invalid or missing api_secret_key in request.');
    return NextResponse.json({ message: false }, { status: 403 });
  }

  const identity = typeof email === 'string' && email ? email : username;
  if (!identity || typeof identity !== 'string' || typeof password !== 'string' || !password) {
    return NextResponse.json({ message: false });
  }

  const employee = await db.employee
    .findFirst({
      where: { email: identity.toLowerCase().trim() },
      select: { id: true },
    })
    .catch(() => null);

  if (!employee) {
    console.warn(`[MiroTalk verify-user] Unknown meeting participant: ${identity}`);
    return NextResponse.json({ message: false });
  }

  return NextResponse.json({ message: true });
}
