/**
 * QR Pass policy layer — the tenant admin's pre-configuration + the pure
 * decision rules for the scenario workflows (owner's requirements
 * 2026-12-24):
 *
 *  S1 Hourly permission — punch type that validates the permission
 *     (selfie | biometric | web | QR) is pre-configured by the tenant
 *     admin; when QR is chosen, selfie can be made MANDATORY so a
 *     colleague who receives the shared QR still fails face verification
 *     (the anti-pass-sharing loophole).
 *
 *  S2 Visitor gate pass — per-visitor QR with optional validity; optional
 *     selfie proof: the ENTRY scan captures the visitor's selfie as the
 *     reference, and the FINAL scan compares a fresh selfie against it
 *     (dHash perceptual compare, src/lib/selfie-face-match.ts). Expiry
 *     alerts fire 10 minutes before the end; the employee can request an
 *     extension with a reason and the admin approves/rejects it.
 *
 * Storage: Setting rows (category 'attendance', key = these policy keys)
 * — merged over DEFAULTS by mergeQrPolicy, exactly like the punch-config
 * master switches in /api/attendance/punch-config.
 */

export interface QrPolicyConfig {
  /** Which punch channel validates an approved hourly permission (S1). */
  permissionPunchType: 'selfie' | 'biometric' | 'web' | 'qr';
  /** Selfie mandatory on QR permission scans (S1 anti-share rule). */
  permissionQrSelfieMandatory: boolean;
  /** Visitor QRs capture an entry selfie and compare it at exit (S2). */
  visitorSelfieProof: boolean;
  /** Default QR validity (minutes) when the admin leaves it optional. */
  visitorQrDefaultMinutes: number;
  /** Pre-expiry alert window for QR passes (S2 "before 10 mins"). */
  extensionAlertMinutes: number;
}

export const QR_POLICY_DEFAULTS: QrPolicyConfig = {
  permissionPunchType: 'web',
  permissionQrSelfieMandatory: true,
  visitorSelfieProof: true,
  visitorQrDefaultMinutes: 240,
  extensionAlertMinutes: 10,
};

const PERMISSION_PUNCH_TYPES = ['selfie', 'biometric', 'web', 'qr'] as const;

export function coerceQrPolicyValue(
  key: string,
  raw: unknown,
): { value: unknown; dataType: string } | { error: string } {
  switch (key) {
    case 'permissionPunchType': {
      if (typeof raw !== 'string' || !(PERMISSION_PUNCH_TYPES as readonly string[]).includes(raw)) {
        return { error: `permissionPunchType must be one of: ${PERMISSION_PUNCH_TYPES.join(', ')}` };
      }
      return { value: raw, dataType: 'string' };
    }
    case 'visitorQrDefaultMinutes':
    case 'extensionAlertMinutes': {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 1 || n > 1440) {
        return { error: `${key} must be a number between 1 and 1440` };
      }
      return { value: Math.round(n), dataType: 'number' };
    }
    default: {
      if (typeof raw !== 'boolean') return { error: `${key} must be a boolean` };
      return { value: raw, dataType: 'boolean' };
    }
  }
}

/** Stored Setting rows → full policy (defaults for anything missing/junk). */
export function mergeQrPolicy(
  rows: { key: string; value: string; dataType: string }[],
): QrPolicyConfig {
  const out: QrPolicyConfig = { ...QR_POLICY_DEFAULTS };
  for (const row of rows) {
    if (!(row.key in QR_POLICY_DEFAULTS)) continue;
    let decoded: unknown;
    if (row.dataType === 'json' || row.dataType === 'array') {
      try { decoded = JSON.parse(row.value); } catch { continue; }
    } else if (row.dataType === 'number') {
      decoded = Number(row.value);
      if (!Number.isFinite(decoded)) continue;
    } else if (row.dataType === 'boolean') {
      decoded = row.value === 'true';
    } else {
      decoded = row.value;
    }
    const coerced = coerceQrPolicyValue(row.key, decoded);
    if (!('error' in coerced)) {
      (out as Record<string, unknown>)[row.key] = coerced.value;
    }
  }
  return out;
}

/** S1: selfie is required on permission QR scans ⇔ punch type is QR and the mandatory toggle is on. */
export function permissionQrNeedsSelfie(cfg: Partial<QrPolicyConfig>): boolean {
  return cfg.permissionPunchType === 'qr' && cfg.permissionQrSelfieMandatory === true;
}

/** S2: visitor QR selfie proof toggle. */
export function visitorSelfieProofEnabled(cfg: Partial<QrPolicyConfig>): boolean {
  return cfg.visitorSelfieProof === true;
}

/**
 * S2: should the holder be alerted that the QR is about to expire?
 * True only inside the last `extensionAlertMinutes` (default 10) of the
 * pass's validity, while it is still live.
 */
export function needsExpiryAlert(
  expiresAt: Date | string,
  now: Date = new Date(),
  alertMinutes = QR_POLICY_DEFAULTS.extensionAlertMinutes,
): boolean {
  const exp = typeof expiresAt === 'string' ? new Date(expiresAt) : expiresAt;
  const ms = exp.getTime() - now.getTime();
  return ms > 0 && ms <= alertMinutes * 60 * 1000;
}

/**
 * Deterministic scan role from the atomic UPDATE's post-increment count:
 * the FIRST scan of a visitor pass is the entry (selfie reference
 * captured), the FINAL scan is the exit (selfie compared). Employee
 * permission/gate passes: first scan = OUT, final = IN. No manual
 * toggles for the guard to get wrong.
 */
/**
 * Selfie plan for an EMPLOYEE permission QR (2026-12-24 flow re-do):
 *  - pass doesn't require a selfie            → 'none'
 *  - requester HAS an approved face training  → 'enrollment' (every punch
 *    verifies against the enrollment — the strict, unchanged path)
 *  - requester has NO enrolled face           → the FIRST punch CAPTURES the
 *    selfie as the pass's reference; the SECOND punch verifies against that
 *    first-punch selfie. The same person must hold the QR both times — a
 *    shared QR still fails on the second punch.
 */
export type PermissionSelfiePlan =
  | 'none'
  | 'enrollment'
  | 'capture_reference'
  | 'verify_first_punch';

export function permissionSelfiePlan(input: {
  selfieRequired: boolean;
  hasEnrollment: boolean;
  usedCount: number;
}): PermissionSelfiePlan {
  if (!input.selfieRequired) return 'none';
  if (input.hasEnrollment) return 'enrollment';
  return input.usedCount === 0 ? 'capture_reference' : 'verify_first_punch';
}

export function scanRoleFor(
  purpose: string,
  maxUses: number,
  usedCountAfterUpdate: number,
): 'entry' | 'exit' | 'out' | 'in' | 'single' {
  if (maxUses <= 1) return 'single';
  // 2026-12-28 punches-per-QR: beyond the default 2, punches keep
  // alternating (OUT → IN → OUT → IN / entry → exit → entry → exit).
  const odd = usedCountAfterUpdate % 2 === 1;
  if (purpose === 'visitor_pass') return odd ? 'entry' : 'exit';
  return odd ? 'out' : 'in';
}

/**
 * Punches per QR (2026-12-28 request): the admin decides how many punches a
 * generated QR may record. Default 2 (first punch + second punch — either
 * in→out or out→in); clamped to 1–10. Anything unset or junk → the default.
 */
export function punchesPerQr(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return 2;
  return Math.min(10, Math.max(1, Math.round(n)));
}

/** S2: an extension request may only be (re)filed when no other one is pending. */
export function extensionDecision(
  currentStatus: string | null | undefined,
): 'allowed' | 'blocked' {
  return currentStatus === 'pending' ? 'blocked' : 'allowed';
}

/** Light-weight data-URL check for scanner uploads (jpeg/png/webp, ≤ 1 MB). */
export function validateSelfieDataUrlLight(dataUrl: string): boolean {
  if (typeof dataUrl !== 'string') return false;
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) return false;
  const base64 = dataUrl.split(',')[1] || '';
  // base64 → bytes ≈ len * 3/4
  return base64.length * 0.75 <= 1024 * 1024;
}
