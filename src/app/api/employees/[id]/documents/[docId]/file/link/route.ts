/**
 * BUG_425/472 — mint a short-lived signed URL for one document / version.
 *
 *   GET /api/employees/[id]/documents/[docId]/file/link?version=<id>
 *   → { url, expiresAt }
 *
 * Authenticated with the regular bearer header. The returned URL points at
 * ../file with ?token=&exp= so it can be opened in a browser tab (no
 * Authorization header there). The tracker's View buttons call this on click.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { documentFilePath, signDocumentLink } from '@/app/api/employees/_lib/document-link';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; docId: string }> }) {
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { id: employeeId, docId } = await params;
    const url = new URL(req.url);
    const versionId = url.searchParams.get('version') || '';

    const db = await getDb(req);
    if (versionId) {
      const v = await db.employeeDocumentVersion.findFirst({
        where: { id: versionId, documentId: docId, employeeId },
        select: { id: true },
      });
      if (!v) return NextResponse.json({ error: 'Version not found' }, { status: 404 });
    } else {
      const d = await db.document.findFirst({ where: { id: docId, employeeId }, select: { id: true } });
      if (!d) return NextResponse.json({ error: 'Document not found' }, { status: 404 });
    }

    const signed = signDocumentLink(employeeId, docId, versionId);
    return NextResponse.json({
      url: documentFilePath(employeeId, docId, versionId, signed, {
        tenantId: url.searchParams.get('tenantId'),
        companyId: url.searchParams.get('companyId'),
      }),
      expiresAt: new Date(signed.exp * 1000).toISOString(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[document file link GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
