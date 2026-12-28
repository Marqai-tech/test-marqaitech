/**
 * BUG_425/472 — signed, expiring document links.
 *
 * The tracker's "View" buttons pointed at raw
 * /api/employees/{id}/documents/{docId}/file URLs. Opening one in a browser
 * tab sends no Authorization header (auth is a per-tab bearer token — see
 * lib/auth.ts), so HR only ever saw {"error":"Unauthorized"}.
 *
 * Fix: an authenticated endpoint (…/file/link) mints a short-lived OPAQUE link
 * and the view route (…/{token}/documents/view) opens it without a header.
 *
 * BUG_472 — "do not expose raw IDs in the URL": the link carries NO
 * employee / document / version id. The URL segment is an AES-256-GCM token
 * (key derived from JWT_SECRET) over { employeeId, docId, versionId, exp } —
 * opaque to the browser, unforgeable, bound to exactly one file and valid for
 * DOCUMENT_LINK_TTL_SEC. The older ?token=&exp= HMAC form is still accepted
 * by the …/file route for links minted before this change.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';

/** 10 minutes — plenty to open the document in a new tab, short enough to
 *  bound exposure of a URL that may end up in browser history. */
export const DOCUMENT_LINK_TTL_SEC = 10 * 60;

// Same secret source as lib/auth.ts (JWT_SECRET) — the secret behind the
// bearer token that lib/profile-photo.ts embeds in photo URLs.
function secret(): string {
  return process.env.JWT_SECRET || '3boxes-hrms-fallback-secret';
}

// ─── Legacy HMAC form (?token=&exp=) ───────────────────────────────────────

function sign(employeeId: string, docId: string, versionId: string, exp: number): string {
  return createHmac('sha256', secret())
    .update(`${employeeId}|${docId}|${versionId}|${exp}`)
    .digest('base64url');
}

export interface SignedDocumentLink {
  exp: number;
  token: string;
}

export function signDocumentLink(
  employeeId: string,
  docId: string,
  versionId: string,
  ttlSec: number = DOCUMENT_LINK_TTL_SEC,
): SignedDocumentLink {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  return { exp, token: sign(employeeId, docId, versionId, exp) };
}

/** Constant-time verification of a ?token= + ?exp= pair for one resource. */
export function verifyDocumentLinkToken(
  employeeId: string,
  docId: string,
  versionId: string,
  expRaw: string | null | undefined,
  token: string | null | undefined,
): boolean {
  if (!expRaw || !token) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = Buffer.from(sign(employeeId, docId, versionId, exp));
  const given = Buffer.from(token);
  if (expected.length !== given.length) return false;
  try {
    return timingSafeEqual(expected, given);
  } catch {
    return false;
  }
}

/** Relative URL of the file endpoint carrying the signature (never absolute). */
export function documentFilePath(
  employeeId: string,
  docId: string,
  versionId: string,
  signed: SignedDocumentLink,
  scope?: { tenantId?: string | null; companyId?: string | null },
): string {
  const qs = new URLSearchParams();
  if (versionId) qs.set('version', versionId);
  qs.set('exp', String(signed.exp));
  qs.set('token', signed.token);
  if (scope?.tenantId) qs.set('tenantId', scope.tenantId);
  if (scope?.companyId) qs.set('companyId', scope.companyId);
  return `/api/employees/${encodeURIComponent(employeeId)}/documents/${encodeURIComponent(docId)}/file?${qs.toString()}`;
}

// ─── Opaque view token (BUG_472 — no ids in the URL) ───────────────────────

export interface DocumentTokenPayload {
  employeeId: string;
  docId: string;
  versionId: string;
  /** Unix seconds after which the link is dead. */
  exp: number;
}

const TOKEN_VERSION = 'v1';
const IV_BYTES = 12;

function tokenKey(): Buffer {
  return createHash('sha256').update(`${secret()}:document-link:${TOKEN_VERSION}`).digest();
}

/**
 * Encrypt { employeeId, docId, versionId, exp } into an opaque, URL-safe token
 * (`v1.<iv>.<ciphertext+tag>`). Nothing in the token is readable without the
 * server secret, and GCM makes any tampering fail decryption.
 */
export function encodeDocumentToken(
  payload: DocumentTokenPayload,
): string {
  const iv = randomBytes(IV_BYTES);
  // Every token carries a distinct exp / id triple and a fresh random IV, so
  // GCM nonce reuse is not a concern at these volumes.
  const cipher = createCipheriv('aes-256-gcm', tokenKey(), iv);
  const plain = Buffer.from(JSON.stringify(payload), 'utf8');
  const enc = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return `${TOKEN_VERSION}.${iv.toString('base64url')}.${enc.toString('base64url')}`;
}

/**
 * Decrypt + validate an opaque token. Returns null for anything malformed,
 * tampered or expired. `maxAgeSec` caps how old the token may be even when
 * its exp is in the future (defence against a minted-with-a-far-future-exp).
 */
export function decodeDocumentToken(
  token: string,
  maxAgeSec: number = DOCUMENT_LINK_TTL_SEC,
): DocumentTokenPayload | null {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return null;
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const enc = Buffer.from(parts[2], 'base64url');
    if (iv.length !== IV_BYTES || enc.length < 16) return null;
    const decipher = createDecipheriv('aes-256-gcm', tokenKey(), iv);
    const tag = enc.subarray(enc.length - 16);
    const body = enc.subarray(0, enc.length - 16);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(body), decipher.final()]);
    const payload = JSON.parse(plain.toString('utf8')) as Partial<DocumentTokenPayload>;
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp < now) return null;
    if (payload.exp > now + maxAgeSec + 60) return null;
    if (!payload.employeeId || !payload.docId || typeof payload.versionId !== 'string') return null;
    return payload as DocumentTokenPayload;
  } catch {
    return null;
  }
}

/**
 * Relative URL of the view route for an opaque token. `scope` carries the
 * super-admin tenant / company switcher the way employeePhotoApiPath() does,
 * so the opened tab routes to the same tenant DB. No ids anywhere in the URL.
 */
export function documentViewPath(
  token: string,
  scope?: { tenantId?: string | null; companyId?: string | null },
): string {
  const qs = new URLSearchParams();
  if (scope?.tenantId) qs.set('tenantId', scope.tenantId);
  if (scope?.companyId) qs.set('companyId', scope.companyId);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return `/api/employees/${encodeURIComponent(token)}/documents/view${suffix}`;
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export function mimeFor(fileName: string, storedMime?: string | null): string {
  if ((storedMime && storedMime.startsWith('image/')) || storedMime === 'application/pdf') return storedMime!;
  const ext = String(fileName || '').split('.').pop()?.toLowerCase() || '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

type DocDb = {
  employeeDocumentVersion: {
    findFirst: (args: Record<string, unknown>) => Promise<{
      fileUrl: string | null;
      fileName: string | null;
      mimeType: string | null;
    } | null>;
  };
  document: {
    findFirst: (args: Record<string, unknown>) => Promise<{ fileUrl: string | null; name: string | null } | null>;
  };
};

/**
 * Resolve one stored file (Document or a specific EmployeeDocumentVersion) and
 * stream it with an inline disposition. Data URIs (uploads are stored as base64
 * payloads) are decoded; http(s) URLs are redirected, not proxied.
 */
export async function streamEmployeeDocument(
  db: DocDb,
  refs: { employeeId: string; docId: string; versionId: string },
): Promise<NextResponse> {
  let fileUrl: string | null = null;
  let fileName = 'document';
  let mimeType: string | null = null;

  if (refs.versionId) {
    const v = await db.employeeDocumentVersion.findFirst({
      where: { id: refs.versionId, documentId: refs.docId, employeeId: refs.employeeId },
    });
    if (!v) return NextResponse.json({ error: 'Version not found' }, { status: 404 });
    fileUrl = v.fileUrl;
    fileName = v.fileName || 'document';
    mimeType = v.mimeType;
  } else {
    const d = await db.document.findFirst({ where: { id: refs.docId, employeeId: refs.employeeId } });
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
}
