import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';

/**
 * BUG_461/468 — LIGHT document list for the joiner's Documents step.
 *
 *   GET /api/employees/onboarding-portal/documents
 *     → { documents: [{ id, name, category, type, status, uploadedAt, createdAt,
 *                       hasFile, versionNumber }] }
 *
 * /api/employees/[id]/documents returns every row WITH its data-URL `fileUrl`
 * (megabytes of base64 per file) — the reason the Documents step sat on
 * "Loading documents…" for so long (QA v10). This route returns the same rows
 * WITHOUT the file bytes: the mandatory-slot check only needs category / type /
 * status / "has a file" (DocumentRowLike.hasFile), and View streams exactly one
 * file on demand through the signed-link endpoint
 * (.../documents/[docId]/file/link — no Authorization header in a new tab).
 *
 * `versionNumber` (BUG_468) is the latest EmployeeDocumentVersion row of the
 * document — the joiner sees v1 / v2 … after a replace; the status history
 * (active / superseded) lives on those version rows, written by the documents API.
 *
 * Only the authenticated employee's OWN rows are ever returned.
 */

export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const db = await getDb(request);

    const employee = await db.employee.findFirst({
      where: { userId: auth.userId },
      select: { id: true },
    });
    if (!employee) {
      return NextResponse.json({ error: 'Employee record not found' }, { status: 404 });
    }

    const rows = await db.document.findMany({
      where: { employeeId: employee.id },
      select: {
        id: true,
        name: true,
        category: true,
        type: true,
        status: true,
        uploadedAt: true,
        createdAt: true,
        // Read only to derive `hasFile` — never serialised to the client.
        fileUrl: true,
        versions: { select: { versionNumber: true }, orderBy: { versionNumber: 'desc' }, take: 1 },
      },
      orderBy: { createdAt: 'desc' },
    });

    const documents = rows.map((d) => ({
      id: d.id,
      name: d.name,
      category: d.category,
      type: d.type,
      status: d.status,
      uploadedAt: d.uploadedAt,
      createdAt: d.createdAt,
      hasFile: !!d.fileUrl,
      versionNumber: d.versions[0]?.versionNumber ?? (d.fileUrl ? 1 : 0),
    }));

    return NextResponse.json({ documents });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[onboarding-portal/documents GET] error:', msg);
    return NextResponse.json({ error: 'Could not load your documents' }, { status: 500 });
  }
}
