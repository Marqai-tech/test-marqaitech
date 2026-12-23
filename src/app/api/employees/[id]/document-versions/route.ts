import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { ensureSchemaSynced } from '@/lib/schema-sync';

// §8 — GET all versions of an employee's documents (with version history)
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id: employeeId } = await params;
    const { searchParams } = new URL(request.url);
    const documentId = searchParams.get('documentId');

    const db = await getDb(request);
    await ensureSchemaSynced();

    // Fetch documents for this employee
    const where: { employeeId: string; id?: string } = { employeeId };
    if (documentId) where.id = documentId;

    const documents = await db.document.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        versions: {
          orderBy: { versionNumber: 'desc' },
        },
      },
    });

    // BUG_423/425 — fileUrl may be a full base64 data URI (uploads are stored
    // inline). Shipping every version's bytes in this JSON made the Document
    // Versions popup crawl. Strip the payloads here and let the modal stream
    // each file on demand from /api/employees/[id]/documents/[docId]/file.
    const leanUrl = (u: string | null | undefined): string =>
      u && !u.startsWith('data:') ? u : '';

    // BUG_423 — the version history must show WHO uploaded each file. Rows
    // created by the ESS wizard carry uploadedById but not always a name, so
    // resolve the display name from the User row as a fallback.
    const uploaderIds = Array.from(
      new Set(
        documents.flatMap((d) =>
          [d.uploadedById, ...d.versions.map((v) => v.uploadedById)],
        ).filter((id): id is string => !!id),
      ),
    );
    let uploaderNames = new Map<string, string>();
    if (uploaderIds.length > 0) {
      try {
        const users = await db.user.findMany({
          where: { id: { in: uploaderIds } },
          select: { id: true, name: true, email: true },
        });
        uploaderNames = new Map(users.map((u) => [u.id, u.name || u.email]));
      } catch {
        // non-fatal — fall back to the stored uploadedByName
      }
    }
    const uploaderName = (version: { uploadedById: string | null; uploadedByName?: string | null }) =>
      version.uploadedByName || uploaderNames.get(version.uploadedById || '') || null;

    return NextResponse.json({
      documents: documents.map((d) => ({
        id: d.id,
        name: d.name,
        type: d.type,
        category: d.category,
        fileUrl: leanUrl(d.fileUrl),
        hasFile: !!d.fileUrl,
        status: d.status,
        uploadedAt: d.uploadedAt,
        uploadedById: d.uploadedById,
        uploadedByName: uploaderName(d),
        currentVersion: d.versions.find((v) => v.status === 'active') || d.versions[0] || null,
        versions: d.versions.map((v) => ({
          id: v.id,
          versionNumber: v.versionNumber,
          fileName: v.fileName,
          fileUrl: leanUrl(v.fileUrl),
          hasFile: !!v.fileUrl,
          mimeType: v.mimeType,
          fileSize: v.fileSize,
          fileHash: v.fileHash,
          uploadedById: v.uploadedById,
          uploadedByName: uploaderName(v),
          status: v.status,
          remarks: v.remarks,
          supersededAt: v.supersededAt,
          createdAt: v.createdAt,
        })),
      })),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[document-versions GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
