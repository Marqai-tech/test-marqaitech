/**
 * Stream a single employee document (or a specific version) — BUG_423/425.
 *
 *   GET /api/employees/[id]/documents/[docId]/file              → current file
 *   GET /api/employees/[id]/documents/[docId]/file?version=<id> → one version
 *
 * Uploads are stored as base64 data URIs inside Document.fileUrl /
 * EmployeeDocumentVersion.fileUrl. Returning those bytes inline in list
 * payloads made the Document Versions popup and "View" painfully slow; the
 * tracker now streams exactly one file on demand, with the right content type
 * and an inline disposition (opens in a new tab). http(s) URLs are redirected.
 *
 * Auth: the bearer header (API clients) OR a legacy ?token=&exp= HMAC link
 * (BUG_425/472 — links minted before the opaque …/{token}/documents/view
 * route existed). New links never take this path; see …/file/link.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { streamEmployeeDocument, verifyDocumentLinkToken } from '@/app/api/employees/_lib/document-link';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; docId: string }> }) {
  try {
    const { id: employeeId, docId } = await params;
    const url = new URL(req.url);
    const versionId = url.searchParams.get('version') || '';

    // Header auth (API clients) OR a valid signed link (browser tab / <a href>).
    const signedOk = verifyDocumentLinkToken(
      employeeId,
      docId,
      versionId,
      url.searchParams.get('exp'),
      url.searchParams.get('token'),
    );
    if (!signedOk) {
      const auth = await getAuthInfo(req);
      if (!auth) {
        return NextResponse.json(
          { error: url.searchParams.has('token') ? 'Link expired — reopen the document from the tracker' : 'Unauthorized' },
          { status: 401 },
        );
      }
    }

    const db = await getDb(req);
    return await streamEmployeeDocument(
      db as unknown as Parameters<typeof streamEmployeeDocument>[0],
      { employeeId, docId, versionId },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[document file GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
