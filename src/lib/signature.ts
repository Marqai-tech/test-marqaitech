/**
 * Shared helpers for hand-drawn digital signatures (SignaturePad).
 *
 * - sanitizeSignatureImage: validate + clamp a client-supplied PNG data URL.
 * - SIGNATURE_SCHEMA_STATEMENTS: idempotent ALTER TABLE statements that add
 *   the signature columns; applied at build time by scripts/schema-sync.js
 *   and at runtime (belt-and-suspenders) by the routes that write signatures
 *   via ensureSchemaSynced({ statements }).
 */

/** Allowed prefix for stored signature images (SignaturePad exports PNG). */
const SIG_PREFIX = 'data:image/png;base64,';

/** Hard cap: a 1000×300 pen stroke PNG is typically 5–40 KB; allow generous headroom. */
const SIG_MAX_BYTES = 1_500_000;

/**
 * Returns a safe data-URL string, or null when the value is absent/invalid.
 * Only `data:image/png;base64,...` produced by our own SignaturePad is
 * accepted; anything else is dropped (never trusted blindly).
 */
export function sanitizeSignatureImage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v.startsWith(SIG_PREFIX)) return null;
  if (v.length < SIG_PREFIX.length + 32) return null; // too small to be a drawing
  if (v.length > SIG_MAX_BYTES) return null; // reject oversized payloads
  // Base64 charset check for the payload (defence-in-depth).
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(v.slice(SIG_PREFIX.length))) return null;
  return v;
}

/** True when the given value is NOT a usable stored signature image. */
export function isBlankSignatureValue(v: string | null | undefined): boolean {
  return !v || !v.startsWith('data:image/');
}

/**
 * Idempotent DDL for the signature columns. Safe to run on every request —
 * ADD COLUMN IF NOT EXISTS is a no-op once applied.
 */
export const SIGNATURE_SCHEMA_STATEMENTS: string[] = [
  `ALTER TABLE "PolicyAcknowledgment" ADD COLUMN IF NOT EXISTS "signatureData" TEXT`,
  `ALTER TABLE "OnboardingAgreement" ADD COLUMN IF NOT EXISTS "signatureData" TEXT`,
  `ALTER TABLE "Offer" ADD COLUMN IF NOT EXISTS "signatureData" TEXT`,
  `ALTER TABLE "PreboardingCandidate" ADD COLUMN IF NOT EXISTS "declarationSignature" TEXT`,
  `ALTER TABLE "PreboardingCandidate" ADD COLUMN IF NOT EXISTS "bgvConsentSignature" TEXT`,
];
