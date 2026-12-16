import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { writeAuditLog } from '@/lib/employee-lifecycle';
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

    return NextResponse.json({
      documents: documents.map((d) => ({
        id: d.id,
        name: d.name,
        type: d.type,
        category: d.category,
        fileUrl: d.fileUrl,
        status: d.status,
        uploadedAt: d.uploadedAt,
        uploadedById: d.uploadedById,
        currentVersion: d.versions.find((v) => v.status === 'active') || d.versions[0] || null,
        versions: d.versions.map((v) => ({
          id: v.id,
          versionNumber: v.versionNumber,
          fileName: v.fileName,
          fileUrl: v.fileUrl,
          mimeType: v.mimeType,
          fileSize: v.fileSize,
          fileHash: v.fileHash,
          uploadedById: v.uploadedById,
          uploadedByName: v.uploadedByName,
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
