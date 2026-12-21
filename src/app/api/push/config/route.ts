import { NextRequest, NextResponse } from 'next/server';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { pushConfigured } from '@/lib/web-push';

/**
 * GET /api/push/config — the Web Push setup the browser needs BEFORE it can
 * subscribe: our VAPID public key (public by definition — it identifies the
 * application server to the browser push services) plus whether push is
 * configured at all. Private VAPID key never leaves the server.
 *
 * Response: { publicKey: string | null, pushEnabled: boolean }
 */
export async function GET(request: NextRequest) {
  const token = getTokenFromHeaders(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const decoded = await verifyToken(token);
  if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

  return NextResponse.json({
    publicKey: process.env.VAPID_PUBLIC_KEY || null,
    pushEnabled: pushConfigured(),
  });
}
