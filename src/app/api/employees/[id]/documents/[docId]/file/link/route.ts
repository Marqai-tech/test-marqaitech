/**
 * BUG_425/472 — mint a short-lived OPAQUE URL for one document / version.
 *
 *   GET /api/employees/[id]/documents/[docId]/file/link?version=<id>
 *   → { url, expiresAt }
 *
 * Authenticated with the regular bearer header. The returned URL points at
 * …/{token}/documents/view so it can be opened in a browser tab (no
 * Authorization header there). The tracker's View buttons call this on click.
 *
 * BUG_472 — the mint is restricted to viewers of the record: company-wide HR
 * roles (data scope 'all'), the employee themself, or a manager the employee
 * reports to. Self-service roles cannot mint a link to somebody else's file.
 * The URL exposes NO employee / document / version / tenant id — the token is
 * an AES-GCM ciphertext over those with a 10 min expiry (see document-link.ts).
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { getDataScope } from '@/lib/roleAccess';
import {
  DOCUMENT_LINK_TTL_SEC,
  documentViewPath,
  encodeDocumentToken,
} from '@/app/api/employees/_lib/document-link';

/** Roles allowed to open any employee's document (mirrors the section-verification PATCH). */
const HR_VIEW_ROLES = new Set([
  'super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'hr_head', 'hrhead',
  'company_hr_admin', 'it_admin',
]);

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; docId: string }> }) {
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { id: employeeId, docId } = await params;
    const url = new URL(req.url);
    const versionId = url.searchParams.get('version') || '';

    const db = await getDb(req);
    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, userId: true, reportingManagerId: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    // BUG_472 — owner, HR / admin roles (every role the tracker's verification
    // endpoint admits, incl. the legacy hrhead / hr_head spellings), or the
    // employee's reporting manager.
    const isOwner = !!employee.userId && employee.userId === auth.userId;
    const scope = getDataScope(auth.role);
    let allowed = isOwner || HR_VIEW_ROLES.has((auth.role || '').toLowerCase());
    if (!allowed && scope === 'team') {
      const me = await db.employee.findFirst({
        where: { userId: auth.userId },
        select: { id: true },
      }).catch(() => null);
      allowed = !!me && employee.reportingManagerId === me.id;
    }
    if (!allowed) {
      return NextResponse.json(
        { error: 'Forbidden — you can only open documents of your own profile or of employees you manage' },
        { status: 403 },
      );
    }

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

    const exp = Math.floor(Date.now() / 1000) + DOCUMENT_LINK_TTL_SEC;
    const token = encodeDocumentToken({ employeeId, docId, versionId, exp });
    return NextResponse.json({
      url: documentViewPath(token, {
        tenantId: url.searchParams.get('tenantId'),
        companyId: url.searchParams.get('companyId'),
      }),
      expiresAt: new Date(exp * 1000).toISOString(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[document file link GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
