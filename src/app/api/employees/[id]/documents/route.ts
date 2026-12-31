/**
 * Employee Documents API — upload, list, request, delete
 *
 *   GET    /api/employees/[id]/documents          — list all docs for an employee
 *   POST   /api/employees/[id]/documents          — upload a new document (JSON with fileUrl)
 *   POST   /api/employees/[id]/documents?action=request — HR requests a document from employee
 *
 * Document categories (centralized document management):
 *   identification  — passports, driver's licenses, national ID, Aadhaar, PAN, visa
 *   onboarding      — offer letters, employment contracts, NDAs, job descriptions
 *   qualifications  — educational certificates, professional licenses, training proofs
 *   financial       — tax forms, PAN/social security, banking info
 *   lifecycle       — appraisal reports, promotion letters, confirmation letters, exit docs
 *   other           — misc
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { sanitizeMultiLineText, isSafeDocumentUrl } from '@/lib/sanitize';
import { canEditEmployeeRecords } from '@/lib/roleAccess';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { writeAuditLog, hashFileBuffer } from '@/lib/employee-lifecycle';
import { activeDocumentTypeKeys, loadDocumentRequirements } from '@/lib/document-requirements';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

const VALID_CATEGORIES = ['identification', 'onboarding', 'qualifications', 'financial', 'lifecycle', 'other'];
// BUG_460/429 — two-sided Aadhaar: the wizard uploads the front and the back
// as separate typed documents (aadhaar_front / aadhaar_back); the legacy
// single 'aadhaar' type stays valid. 'payslip' backs the experienced-joiner
// payslip slot of the Documents step (BUG_459).
const VALID_TYPES = ['offer_letter', 'id_proof', 'contract', 'certificate', 'policy', 'aadhaar', 'aadhaar_front', 'aadhaar_back', 'pan_card', 'bank_proof', 'payslip', 'passport', 'visa', 'education', 'experience', 'resume', 'medical', 'other',
  // HRMS_BUG_295 — 10th / 12th marks card slots of the Documents step.
  'tenth_marks_card', 'twelfth_marks_card',
  // Document Requirements — Voter ID built-in slot.
  'voter_id'];
const CATEGORY_TYPES: Record<string, string[]> = {
  identification: ['id_proof', 'aadhaar', 'aadhaar_front', 'aadhaar_back', 'pan_card', 'passport', 'visa', 'voter_id'],
  onboarding: ['offer_letter', 'contract', 'policy'],
  qualifications: ['certificate', 'education', 'experience', 'resume', 'tenth_marks_card', 'twelfth_marks_card'],
  financial: ['pan_card', 'bank_proof', 'payslip'],
  lifecycle: ['policy', 'medical', 'other'],
  other: ['other'],
};

function validFilePayload(fileUrl: string): boolean {
  if (!fileUrl.startsWith('data:')) return true;
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/i.exec(fileUrl);
  if (!match || !match[2] || match[2].length < 8) return false;
  const allowed = ['application/pdf', 'image/jpeg', 'image/png', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
  return allowed.includes(match[1].toLowerCase());
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const { id } = await params;

    const documents = await db.document.findMany({
      where: { employeeId: id },
      orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json({ documents }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Employee docs GET error:', error);
    return NextResponse.json({ documents: [] }, { headers: corsHeaders() });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const { id } = await params;
    const body = await req.json();
    const action = body.action as string | undefined;

    const target = await db.employee.findUnique({ where: { id }, select: { userId: true } }).catch(() => null);
    const isOwnRecord = Boolean(target?.userId && target.userId === auth.userId);
    const canManage = canEditEmployeeRecords(auth.role) || isOwnRecord;
    if (!canManage) {
      return NextResponse.json({ error: 'You can view this profile but cannot change its documents' }, { status: 403, headers: corsHeaders() });
    }

    // Document Requirements — a document HR requests must keep the configured
    // slot type (custom rows HR added included), otherwise the employee's upload
    // against the request could never satisfy that slot.
    const configuredTypes = activeDocumentTypeKeys(await loadDocumentRequirements(db, auth.tenantId));
    const isConfiguredType = (category: string, type: string) => configuredTypes.has(`${category}/${type}`);

    // ─── Document Request mode (HR requests a document from employee) ───
    if (action === 'request') {
      if (!['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin'].includes(auth.role)) {
        return NextResponse.json({ error: 'Admin only' }, { status: 403, headers: corsHeaders() });
      }
     
      const category = VALID_CATEGORIES.includes(String(body.category)) ? String(body.category) : 'other';
      const requestedType = String(body.type || '');
      const type = VALID_TYPES.includes(requestedType) || isConfiguredType(category, requestedType) ? requestedType : 'other';
      const requiredFormat = body.requiredFormat || 'pdf';
      const maxFileSizeMb = Math.max(1, Math.min(50, Number(body.maxFileSizeMb) || 10));
      const description = sanitizeMultiLineText(body.description, 500);
      const name = sanitizeMultiLineText(body.name, 200).replace(/[<>]/g, '') || `${category} - ${type}`;

      const doc = await db.document.create({
        data: {
          employeeId: id,
          name,
          type,
          category,
          status: 'requested',
          description,
          isRequested: true,
          requestedById: auth.userId,
          requestedAt: new Date(),
          requiredFormat,
          maxFileSizeMb,
        },
      });
      return NextResponse.json({ document: doc }, { status: 201, headers: corsHeaders() });
    }

    // ─── Upload mode (employee or admin uploads a document) ───
    // fileUrl is optional: a document entry may represent a physical/offline
    // document (e.g. collected during onboarding) with no digital file yet.
    const fileUrl = String(body.fileUrl || '');
    const category = VALID_CATEGORIES.includes(String(body.category)) ? String(body.category) : 'other';
    // Document Requirements — a custom document type HR configured (type =
    // slug of its label) is accepted for its category; anything else outside
    // the whitelist falls back to 'other'.
    const requestedType = String(body.type || '');
    const configuredOk = isConfiguredType(category, requestedType);
    const type = VALID_TYPES.includes(requestedType) || configuredOk ? requestedType : 'other';
    const name = sanitizeMultiLineText(body.name, 200).replace(/[<>]/g, '') || `${category} - ${type}`;
    const description = sanitizeMultiLineText(body.description, 500);
    const expiryDate = body.expiryDate ? new Date(body.expiryDate) : null;
    const fileNodeId = body.fileNodeId ? String(body.fileNodeId) : null;

    if (!name) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400, headers: corsHeaders() });
    }
    if (!CATEGORY_TYPES[category]?.includes(type) && !configuredOk) {
      return NextResponse.json({ error: 'The selected document type is not valid for this category.' }, { status: 400, headers: corsHeaders() });
    }
    // QA — Document Link Security: only safe http(s) URLs and non-executable
    // data: payloads (PDFs/images/office files) may be persisted. Blocks
    // javascript:, vbscript:, data:text/html, data:image/svg+xml, etc. so an
    // unsafe link can never be stored — even via a direct API call.
    if (fileUrl && !isSafeDocumentUrl(fileUrl)) {
      return NextResponse.json({ error: 'fileUrl must be a safe http(s) URL or a non-executable file (data URL). javascript:, data:text/html and similar schemes are not allowed.' }, { status: 400, headers: corsHeaders() });
    }
    if (fileUrl && !validFilePayload(fileUrl)) {
      return NextResponse.json({ error: 'Invalid or corrupted file. Please upload a valid document.' }, { status: 400, headers: corsHeaders() });
    }
    if (expiryDate && isNaN(expiryDate.getTime())) {
      return NextResponse.json({ error: 'Invalid expiry date' }, { status: 400, headers: corsHeaders() });
    }

    // §8 — Document version management: when a document of the same type already
    // exists for this employee, create a new version instead of blocking.  The
    // previous version is marked "superseded" and a new version row is created.
    // The Document row itself is updated to point to the new file.
    await ensureSchemaSynced();
    const existing = await db.document.findFirst({
      where: { employeeId: id, category, type, status: { not: 'archived' } },
      include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
    });

    let doc;
    let versionNumber = 1;

    if (existing) {
      // §8 — Re-upload: supersede the previous version, create a new one
      const now = new Date();
      const nextVersionNumber = (existing.versions[0]?.versionNumber || 0) + 1;

      // Mark all prior active versions as superseded
      await db.employeeDocumentVersion.updateMany({
        where: { documentId: existing.id, status: 'active' },
        data: { status: 'superseded', supersededAt: now },
      });

      // Create the new version row
      await db.employeeDocumentVersion.create({
        data: {
          documentId: existing.id,
          employeeId: id,
          versionNumber: nextVersionNumber,
          fileName: name,
          fileUrl: fileUrl || '',
          mimeType: fileUrl.startsWith('data:') ? (fileUrl.split(';')[0].split(':')[1] || null) : null,
          fileSize: fileUrl.startsWith('data:') ? Math.floor((fileUrl.length - fileUrl.indexOf(',') - 1) * 0.75) : null,
          fileHash: fileUrl.startsWith('data:') ? hashFileBuffer(Buffer.from(fileUrl.split(',')[1] || '', 'base64')) : null,
          uploadedById: auth.userId,
          uploadedByName: auth.email || null,
          status: 'active',
        },
      });

      // Update the Document row to point to the new file
      doc = await db.document.update({
        where: { id: existing.id },
        data: {
          name,
          fileUrl: fileUrl || null,
          description,
          expiryDate,
          fileNodeId,
          uploadedById: auth.userId,
          uploadedAt: now,
          status: 'active',
        },
      });
      versionNumber = nextVersionNumber;

      await writeAuditLog(db, {
        userId: auth.userId,
        action: 'EMPLOYEE_DOCUMENT_VERSION_UPLOADED',
        module: 'employees',
        details: `Document "${name}" re-uploaded as version ${nextVersionNumber}`,
        targetEmployeeId: id,
        section: 'documents',
        fieldName: type,
        newValue: `v${nextVersionNumber}`,
      });
    } else {
      // First upload — create the Document row + version 1
      doc = await db.document.create({
        data: {
          employeeId: id,
          name,
          type,
          category,
          fileUrl: fileUrl || null,
          description,
          expiryDate,
          status: 'active',
          fileNodeId,
          uploadedById: auth.userId,
          uploadedAt: new Date(),
        },
      });

      if (fileUrl) {
        await db.employeeDocumentVersion.create({
          data: {
            documentId: doc.id,
            employeeId: id,
            versionNumber: 1,
            fileName: name,
            fileUrl,
            mimeType: fileUrl.startsWith('data:') ? (fileUrl.split(';')[0].split(':')[1] || null) : null,
            fileSize: fileUrl.startsWith('data:') ? Math.floor((fileUrl.length - fileUrl.indexOf(',') - 1) * 0.75) : null,
            fileHash: fileUrl.startsWith('data:') ? hashFileBuffer(Buffer.from(fileUrl.split(',')[1] || '', 'base64')) : null,
            uploadedById: auth.userId,
            uploadedByName: auth.email || null,
            status: 'active',
          },
        });
      }

      await writeAuditLog(db, {
        userId: auth.userId,
        action: 'EMPLOYEE_DOCUMENT_UPLOADED',
        module: 'employees',
        details: `Document "${name}" uploaded (v1)`,
        targetEmployeeId: id,
        section: 'documents',
        fieldName: type,
      });
    }

    return NextResponse.json({ document: doc, versionNumber }, { status: 201, headers: corsHeaders() });
  } catch (error) {
    console.error('Employee docs POST error:', error);
    return NextResponse.json({ error: 'Failed to upload document' }, { status: 500, headers: corsHeaders() });
  }
}

/** HRMS_BUG_294 — Document.status values HR sets when verifying an upload. */
const HR_VERIFICATION_ACTIONS: Record<string, { status: string; label: string }> = {
  verify: { status: 'verified', label: 'verified' },
  needs_correction: { status: 'needs_correction', label: 'sent back for re-upload' },
};

/**
 * HRMS_BUG_294 — PATCH /api/employees/[id]/documents?docId=…
 * Body: { action: 'verify' | 'needs_correction', remarks?: string }
 *
 * HR verification status of ONE uploaded document (Document.status →
 * 'verified' | 'needs_correction'); the employee sees it on the Documents
 * step / My Profile and may replace a document sent back. HR only — the
 * employee cannot verify their own upload. Archived / requested rows cannot
 * be verified.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const { id } = await params;
    if (!canEditEmployeeRecords(auth.role)) {
      return NextResponse.json({ error: 'Only HR can verify documents' }, { status: 403, headers: corsHeaders() });
    }
    const docId = new URL(req.url).searchParams.get('docId');
    if (!docId) return NextResponse.json({ error: 'docId query param is required' }, { status: 400, headers: corsHeaders() });
    const body = await req.json().catch(() => ({}));
    const action = HR_VERIFICATION_ACTIONS[String(body.action || '')];
    if (!action) {
      return NextResponse.json({ error: "action must be 'verify' or 'needs_correction'", code: 'INVALID_ACTION' }, { status: 400, headers: corsHeaders() });
    }
    const existing = await db.document.findFirst({ where: { id: docId, employeeId: id }, select: { id: true, status: true, description: true } });
    if (!existing) return NextResponse.json({ error: 'Document not found' }, { status: 404, headers: corsHeaders() });
    if (existing.status === 'archived' || existing.status === 'requested') {
      return NextResponse.json({ error: 'An archived or requested document cannot be verified' }, { status: 400, headers: corsHeaders() });
    }
    const remarks = typeof body.remarks === 'string' ? sanitizeMultiLineText(body.remarks, 500).replace(/[<>]/g, '').trim() : '';
    await db.document.update({
      where: { id: docId },
      data: { status: action.status, ...(remarks ? { description: remarks } : {}) },
    });
    // Keep the live version row in step with the document (BUG_468 history).
    await db.employeeDocumentVersion.updateMany({
      where: { documentId: docId, status: 'active' },
      data: { status: action.status },
    }).catch(() => null);
    await writeAuditLog(db as unknown as Parameters<typeof writeAuditLog>[0], {
      action: action.status === 'verified' ? 'document_verified' : 'document_needs_correction',
      module: 'employee_documents',
      userId: auth.userId,
      targetEmployeeId: id,
      details: `HR marked employee document ${docId} as ${action.label}${remarks ? ` — ${remarks}` : ''}`,
    }).catch(() => null);
    const document = await db.document.findUnique({ where: { id: docId } });
    return NextResponse.json({ document, message: `Document marked as ${action.label}` }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Employee docs PATCH error:', error);
    return NextResponse.json({ error: 'Failed to update the verification status' }, { status: 500, headers: corsHeaders() });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const { id } = await params;
    const url = new URL(req.url);
    const docId = url.searchParams.get('docId');
    if (!docId) return NextResponse.json({ error: 'docId query param is required' }, { status: 400, headers: corsHeaders() });

    const target = await db.employee.findUnique({ where: { id }, select: { userId: true } }).catch(() => null);
    const isOwnRecord = Boolean(target?.userId && target.userId === auth.userId);
    if (!canEditEmployeeRecords(auth.role) && !isOwnRecord) {
      return NextResponse.json({ error: 'You can view this profile but cannot change its documents' }, { status: 403, headers: corsHeaders() });
    }

    // BUG_468/460 — "Remove" must keep the version history: every upload,
    // replacement and removal has to stay traceable for HR. A hard delete
    // cascaded the EmployeeDocumentVersion rows, so the history was lost.
    // Archive the document and mark its live versions superseded instead.
    const existing = await db.document.findFirst({ where: { id: docId, employeeId: id }, select: { id: true, status: true } });
    if (!existing) return NextResponse.json({ error: 'Document not found' }, { status: 404, headers: corsHeaders() });

    await db.$transaction([
      db.document.update({ where: { id: docId }, data: { status: 'archived' } }),
      db.employeeDocumentVersion.updateMany({
        where: { documentId: docId, status: { in: ['active', 'needs_correction'] } },
        data: { status: 'superseded', supersededAt: new Date() },
      }),
    ]);
    return NextResponse.json({ message: 'Document removed (kept in the version history as archived)' }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Employee docs DELETE error:', error);
    return NextResponse.json({ error: 'Failed to delete document' }, { status: 500, headers: corsHeaders() });
  }
}
