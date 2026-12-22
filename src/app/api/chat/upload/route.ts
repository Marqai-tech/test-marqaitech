import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { scanContentForPII } from '@/lib/dlp';

/**
 * POST /api/chat/upload — Teams-style chat attachment upload (multipart/
 * form-data, field name `file`). Stores the bytes as a base64 data URL in a
 * ChatFile row (same convention as employee photos — Vercel read-only FS
 * safe) and returns a payload-light reference the client then sends as a
 * message: { fileUrl: '/api/chat/files/<id>', fileName, messageType,
 * fileSize, mimeType }.
 *
 * Allow-list: pdf, png, jpg/jpeg, docx, zip — 15 MB hard cap (413), wrong
 * type 415, DLP-blocked filenames 422.
 */
const ALLOWED_EXTENSIONS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'docx', 'zip']);
const EXT_TO_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  zip: 'application/zip',
};
// Windows browsers sometimes report zip with this vendor alias.
const ALLOWED_MIME = new Set([...Object.values(EXT_TO_MIME), 'application/x-zip-compressed']);
const MAX_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_NAME_LENGTH = 200;

/** Strip path components and control chars, clamp length — never trust client filenames. */
function sanitizeFileName(name: string): string {
  const base = name
    .replace(/[\\/]+/g, '_')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return (base || 'file').slice(0, MAX_NAME_LENGTH);
}

export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
    const employee = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const form = await request.formData().catch(() => null);
    if (!form) {
      return NextResponse.json(
        { error: 'multipart/form-data with a "file" field is required' },
        { status: 400 },
      );
    }
    const file = form.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'file field is required' }, { status: 400 });
    }

    // ─── Type validation: extension MUST be allow-listed; a concrete MIME
    // must be allow-listed too (a generic octet-stream is tolerated only
    // alongside a valid extension, since some OSes label docx/zip vaguely). ──
    const originalName = file.name || 'file';
    const ext = (originalName.split('.').pop() || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return NextResponse.json(
        { error: 'Unsupported file type (allowed: pdf, png, jpg, jpeg, docx, zip)' },
        { status: 415 },
      );
    }
    const mime = (file.type || '').toLowerCase();
    if (mime && mime !== 'application/octet-stream' && !ALLOWED_MIME.has(mime)) {
      return NextResponse.json(
        { error: 'Unsupported file type (allowed: pdf, png, jpg, jpeg, docx, zip)' },
        { status: 415 },
      );
    }

    if (file.size <= 0) {
      return NextResponse.json({ error: 'Empty file' }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'File exceeds the 15 MB limit' }, { status: 413 });
    }

    const fileName = sanitizeFileName(originalName);

    // DLP on the filename — mirrors the legacy chat attachment path.
    const scan = scanContentForPII(fileName);
    if (scan.action === 'block') {
      return NextResponse.json(
        { error: 'File blocked by DLP policy', dlpReason: scan.reason, patterns: scan.patterns },
        { status: 422 },
      );
    }

    const mimeType =
      mime && mime !== 'application/octet-stream' && ALLOWED_MIME.has(mime) ? mime : EXT_TO_MIME[ext];
    const buf = Buffer.from(await file.arrayBuffer());
    const dataUrl = `data:${mimeType};base64,${buf.toString('base64')}`;

    const row = await db.chatFile.create({
      data: {
        uploaderId: employee.id,
        fileName,
        mimeType,
        sizeBytes: file.size,
        dataUrl,
      },
    });

    return NextResponse.json(
      {
        fileUrl: `/api/chat/files/${row.id}`,
        fileName,
        messageType: mimeType.startsWith('image/') ? 'image' : 'file',
        fileSize: row.sizeBytes,
        mimeType,
      },
      { status: 201 },
    );
  } catch (error) {
    console.error('POST chat upload error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
