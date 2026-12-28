/**
 * BUG_472/425 — open an employee document through an OPAQUE, expiring link.
 *
 *   GET /api/employees/[id]/documents/view          → …/[id] is the token
 *   ?tenantId=&companyId= (super-admin switcher scope, as on photo URLs)
 *
 * The tracker's View button first calls …/file/link (bearer header, access
 * checked there) which returns this path with an AES-GCM token in place of
 * every id. A plain <a href> / new tab therefore needs no Authorization
 * header and leaks no employee / document / version / tenant id.
 * Malformed, tampered or expired tokens answer 410 Gone with a hint to
 * reopen the document from the tracker.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { decodeDocumentToken, streamEmployeeDocument } from '@/app/api/employees/_lib/document-link';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id: token } = await params;
    const payload = decodeDocumentToken(token);
    if (!payload) {
      return NextResponse.json(
        { error: 'Link expired or invalid — reopen the document from the Onboarding Tracker' },
        { status: 410 },
      );
    }
    // No auth header here by design: the token itself is the (short-lived)
    // authorisation and the bearer-token branch of getDb() is simply absent.
    const db = await getDb(req);
    return await streamEmployeeDocument(db as unknown as Parameters<typeof streamEmployeeDocument>[0], payload);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[document view GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
