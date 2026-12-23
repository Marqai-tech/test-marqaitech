/**
 * BUG_425/472 — signed, expiring document links.
 *
 * The tracker's "View" buttons pointed at raw
 * /api/employees/{id}/documents/{docId}/file URLs. Opening one in a browser
 * tab sends no Authorization header (auth is a per-tab bearer token — see
 * lib/auth.ts), so HR only ever saw {"error":"Unauthorized"}.
 *
 * Fix: an authenticated endpoint issues a short-lived HMAC-signed URL
 * (?token=&exp=) — the same query-token fallback the profile photo and
 * reports export endpoints already accept — and the file endpoint accepts the
 * signature in place of the header. The signature binds the exact
 * employeeId | docId | versionId | exp, so a link minted for one file can
 * never be replayed against another document or version.
 */
import { createHmac, timingSafeEqual } from 'crypto';

/** 10 minutes — plenty to open the document in a new tab, short enough to
 *  bound exposure of a URL that may end up in browser history. */
export const DOCUMENT_LINK_TTL_SEC = 10 * 60;

// Same secret source as lib/auth.ts (JWT_SECRET) — the secret behind the
// bearer token that lib/profile-photo.ts embeds in photo URLs.
function secret(): string {
  return process.env.JWT_SECRET || '3boxes-hrms-fallback-secret';
}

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
  return timingSafeEqual(expected, given);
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
  // Carry the super-admin tenant/company switcher scope the way
  // employeePhotoApiPath() does, so the opened tab routes to the same tenant DB.
  if (scope?.tenantId) qs.set('tenantId', scope.tenantId);
  if (scope?.companyId) qs.set('companyId', scope.companyId);
  return `/api/employees/${encodeURIComponent(employeeId)}/documents/${encodeURIComponent(docId)}/file?${qs.toString()}`;
}
