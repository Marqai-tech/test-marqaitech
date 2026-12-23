/**
 * Stream a single employee document (or a specific version) — BUG_423/425.
 *
 *   GET /api/employees/[id]/documents/[docId]/file              → current file
 *   GET /api/employees/[id]/documents/[docId]/file?version=<id> → one version
 *
 * Uploads are stored as base64 data URIs inside Document.fileUrl /
 * EmployeeDocumentVersion.fileUrl. Returning those bytes inline in list
 * payloads made the Document Versions popup and "View" painfully slow; the
 * tracker now links here so the browser streams exactly one file on demand,
 * with the right content type and an inline disposition (opens in a new tab).
 * http(s) URLs are redirected instead of proxied.
 *
 * BUG_425/472 — a plain <a href> to this route opens in a new tab WITHOUT the
 * per-tab Authorization header, so HR only ever saw {"error":"Unauthorized"}.
 * The link endpoint (.../file/link) now mints a short-lived HMAC-signed URL
 * (?token=&exp=) and this route accepts that signature as an alternative to
 * the bearer header. The signature binds employeeId | docId | versionId | exp.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { verifyDocumentLinkToken } from '@/app/api/employees/_lib/document-link';

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function mimeFor(fileName: string, storedMime?: string | null): string {
  if (storedMime && storedMime.startsWith('image/') || storedMime === 'application/pdf') return storedMime!;
  const ext = String(fileName || '').split('.').pop()?.toLowerCase() || '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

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

    let fileUrl: string | null = null;
    let fileName = 'document';
    let mimeType: string | null = null;

    if (versionId) {
      const v = await db.employeeDocumentVersion.findFirst({
        where: { id: versionId, documentId: docId, employeeId },
      });
      if (!v) return NextResponse.json({ error: 'Version not found' }, { status: 404 });
      fileUrl = v.fileUrl;
      fileName = v.fileName || 'document';
      mimeType = v.mimeType;
    } else {
      const d = await db.document.findFirst({ where: { id: docId, employeeId } });
      if (!d) return NextResponse.json({ error: 'Document not found' }, { status: 404 });
      fileUrl = d.fileUrl;
      fileName = d.name || 'document';
    }

    if (!fileUrl) return NextResponse.json({ error: 'No file stored for this document' }, { status: 404 });

    if (!fileUrl.startsWith('data:')) {
      return NextResponse.redirect(fileUrl, 307);
    }

    // [\s\S] instead of the `s` flag — the project compiles to a pre-ES2018 target.
    const m = /^data:([^;,]+)?;base64,([\s\S]*)$/.exec(fileUrl);
    if (!m) return NextResponse.json({ error: 'Unsupported file payload' }, { status: 415 });
    const mime = (m[1] || mimeFor(fileName, mimeType) || 'application/octet-stream').toLowerCase();
    const buf = Buffer.from(m[2], 'base64');
    const body = new Uint8Array(buf);
    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(body.byteLength),
        'Content-Disposition': `inline; filename="${encodeURIComponent(fileName)}"`,
        'Cache-Control': 'private, max-age=60',
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[document file GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
