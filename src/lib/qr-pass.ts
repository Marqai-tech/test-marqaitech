/**
 * QR Pass engine — free stack, no API keys, no per-scan fees.
 *
 * Owner's R&D plan (2026-12-22):
 *   • QR drawing: the `qrcode` npm package (dual MIT) — SVG output with a
 *     generous quiet zone so phone cameras scan reliably under glare.
 *   • Token minting: node:crypto randomBytes(32) → base64url; only the
 *     SHA-256 of the raw token is stored (a leaked DB backup cannot forge
 *     an active pass — the raw token lives only inside the QR image).
 *   • Expiry & use rules: enforced SERVER-SIDE by an atomic guarded UPDATE
 *     (revokedAt IS NULL AND expiresAt > NOW() AND usedCount < maxUses)
 *     so two people scanning the same screenshot at the same second cannot
 *     both succeed.
 *   • Payloads stay tiny: `hrms://v1/<43-char-token>` → few QR modules →
 *     big, fast-scanning squares even on dimmed phone screens.
 *
 * Scanner side (html5-qrcode, Apache-2.0) lives in the guard console page:
 * src/app/(dashboard)/attendance/gate-scan/page.tsx
 */
import { randomBytes, createHash } from 'node:crypto';

/** The R&D workflows and their expiry/use rules. */
export const TTL_POLICY = {
  /** Gate pass — approved exit window; OUT at the gate + IN on return. */
  gate_pass: { ttlSeconds: 4 * 3600, maxUses: 2 },
  /** Short permission — approved slot + 15 min grace, single use. */
  short_permission: { ttlSeconds: 75 * 60, maxUses: 1 },
  /** Temporary employee login — auto-refreshing 90 s window, strictly
   * single use (used_count must still be 0). */
  temp_login: { ttlSeconds: 90, maxUses: 1 },
  /** Visitor gate pass (S2) — entry scan (selfie reference captured) +
   * exit scan (selfie compared); validity set by the admin, default 4 h. */
  visitor_pass: { ttlSeconds: 4 * 3600, maxUses: 2 },
} as const;

export type QrPurpose = keyof typeof TTL_POLICY;

/** 32 random bytes → 43-char base64url token (the QR payload core). */
export function mintToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Only ever stored: SHA-256 hex digest of the raw token. */
export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** Tiny QR payload — `hrms://v1/<token>` (no spaces, < 60 chars). */
export function buildQrPayload(raw: string): string {
  return `hrms://v1/${raw}`;
}

/**
 * Extract the raw token from a scanned string. Accepts the canonical
 * `hrms://v1/<token>` URI and a bare token; passes legacy `GP-…` gate-pass
 * tokens straight through (AttendanceRequest.qrToken compatibility);
 * rejects anything else (external URLs, junk, empty).
 */
export function parseQrPayload(scanned: string): string | null {
  const s = (scanned || '').trim();
  if (!s) return null;
  const m = /^hrms:\/\/v1\/([A-Za-z0-9_-]{20,64})$/.exec(s);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{43}$/.test(s)) return s; // bare base64url token
  if (/^GP-[A-Z0-9-]{4,32}$/.test(s)) return s; // legacy gate-pass token
  return null;
}

/** TTL seconds for a purpose; callers may stretch per request context. */
export function ttlSecondsFor(
  purpose: QrPurpose,
  ctx: { durationMinutes?: number; slotMinutes?: number } = {},
): number {
  if ((purpose === 'gate_pass' || purpose === 'visitor_pass') && ctx.durationMinutes && ctx.durationMinutes > 0) {
    // Admin-chosen validity window (e.g. 2–4 h), capped at 12 h.
    return Math.min(ctx.durationMinutes, 12 * 60) * 60;
  }
  if (purpose === 'short_permission' && ctx.slotMinutes && ctx.slotMinutes > 0) {
    // Approved slot + 15 min grace.
    return (ctx.slotMinutes + 15) * 60;
  }
  return TTL_POLICY[purpose].ttlSeconds;
}

/**
 * The single atomic consume statement. ONE UPDATE with all guards in the
 * WHERE clause — if zero rows update, the scan is rejected immediately.
 * This is what blocks two devices scanning the same screenshot in the
 * same second: the first UPDATE wins, the second matches 0 rows.
 */
export function consumePredicateSql(table = 'QrPass'): string {
  return `UPDATE "${table}"
     SET "usedCount" = "usedCount" + 1, "lastUsedAt" = NOW()
   WHERE "tokenHash" = $1
     AND "revokedAt" IS NULL
     AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
     AND "usedCount" < "maxUses"
   RETURNING *`;
}

/** QR render options — SVG, quiet zone, error correction (qrcode pkg). */
export function qrCodeOptions(): {
  type: 'svg';
  margin: number;
  errorCorrectionLevel: 'M';
  width?: number;
} {
  return { type: 'svg', margin: 3, errorCorrectionLevel: 'M' };
}
