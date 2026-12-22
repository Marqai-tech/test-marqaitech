import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';

/**
 * GET /api/chat/files/[id]?token=<jwt>&download=1 — stream a stored chat
 * attachment (teams-chat contract).
 *
 * Auth mirrors /api/employees/[id]/photo: <img> tags cannot send an
 * Authorization header, so the same short-lived bearer token is accepted as
 * a `?token=` query param, with the Bearer header as the primary path.
 * Missing token → 401; invalid token → 403; missing row → 404.
 *
 * The bytes are private per-tenant chat uploads, so Cache-Control is
 * `private` — browsers may cache per-user (immutable content: ChatFile rows
 * are never rewritten) but proxies must not. `download=1` flips the
 * Content-Disposition to attachment.
 */
function contentDisposition(kind: 'inline' | 'attachment', fileName: string): string {
  // RFC 6266: ASCII fallback (quotes stripped) + UTF-8 percent-encoded name.
  const ascii = fileName
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_')
    .trim();
  return `${kind}; filename="${ascii || 'file'}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const token =
    getTokenFromHeaders(request) || new URL(request.url).searchParams.get('token') || '';
  if (!token) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const decoded = await verifyToken(token);
  if (!decoded) {
    return NextResponse.json({ error: 'Invalid token' }, { status: 403 });
  }

  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const { id: rawId } = await params;
    const id = decodeURIComponent(rawId);

    const row = await db.chatFile.findUnique({ where: { id } });
    if (!row) {
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }
    if (!row.dataUrl.startsWith('data:') || row.dataUrl.indexOf(',') < 0) {
      // Corrupt storage row — treat like a missing file.
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }

    const comma = row.dataUrl.indexOf(',');
    const bytes = Buffer.from(row.dataUrl.slice(comma + 1), 'base64');
    const download = new URL(request.url).searchParams.get('download') === '1';

    return new NextResponse(bytes, {
      status: 200,
      headers: {
        'Content-Type': row.mimeType || 'application/octet-stream',
        'Content-Length': String(bytes.length),
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Disposition': contentDisposition(download ? 'attachment' : 'inline', row.fileName),
      },
    });
  } catch (error) {
    console.error('GET chat file error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
