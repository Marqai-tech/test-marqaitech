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
import { randomBytes, randomInt, createHash } from 'node:crypto';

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

/* ─── Manual entry code (2026-12-28 request) ────────────────────────────
 * Every generated QR carries a UNIQUE human-readable code — 3 uppercase
 * letters + 4 digits (owner's pattern, ex. RTS8990) — printed BELOW the
 * QR image. When the scanner camera cannot read the QR (glare, damaged
 * print, technical issues), the guard types this code into the QR Scanner's
 * "Manual token entry" field. The code is resolved to the SAME pass and
 * flows through the identical guards: once the QR is revoked, expired or
 * its punch limit is used up, the code is dead too — it can never validate
 * another pass (unique index, one code per pass, never recycled). */

/** Manual entry code shape — `^[A-Z]{3}\d{4}$` (ex. RTS8990). */
export const MANUAL_CODE_RE = /^[A-Z]{3}\d{4}$/;

/** Mint a random manual code — 3 uppercase letters + 4 digits. */
export function mintManualCode(): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let s = '';
  for (let i = 0; i < 3; i++) s += letters[randomInt(0, letters.length)];
  for (let i = 0; i < 4; i++) s += String(randomInt(0, 10));
  return s;
}

/**
 * Normalize a TYPED code for lookup: uppercase and strip every
 * non-alphanumeric (users type 'rts 8990', 'RTS-8990', '(RTS8990)').
 * Returns the clean `LLLDDDD` code, or null when the input cannot be a
 * manual code (a token, a URL, junk…). A bare manual code is intentionally
 * NOT accepted by parseQrPayload — only this resolver handles it.
 */
export function normalizeManualCode(input: string): string | null {
  const s = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return MANUAL_CODE_RE.test(s) ? s : null;
}

/**
 * Mint a manual code verified unique against the existing passes (the
 * table's unique index is the final arbiter; this loop makes the
 * astronomically rare collision a non-event). 175.76M combinations exist.
 */
export async function mintUniqueManualCode(db: any): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const code = mintManualCode();
    const clash = await db.qrPass
      .findUnique({ where: { manualCode: code }, select: { id: true } })
      .catch(() => null);
    if (!clash) return code;
  }
  return mintManualCode(); // last resort — the unique index rejects it if truly taken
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
 * `matchColumn` selects the lookup key: the QR token hash (camera scan)
 * or the manual entry code (guard-typed, ex. RTS8990) — the guards are
 * identical either way.
 */
export function consumePredicateSql(
  table = 'QrPass',
  matchColumn: 'tokenHash' | 'manualCode' = 'tokenHash',
): string {
  return `UPDATE "${table}"
     SET "usedCount" = "usedCount" + 1, "lastUsedAt" = NOW()
   WHERE "${matchColumn}" = $1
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
