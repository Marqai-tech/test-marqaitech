/**
 * PUNCH CONFIGURATION (master settings) API — Attendance module
 *
 * One tenant-admin screen (Attendance → Punch Configuration) now owns every
 * punch setting that used to live across "Selfie & Web Punch", "Punch
 * Configuration", "Geofences" and "Biometric Devices". The per-employee
 * matrix lives in /api/attendance/remote-permissions; THIS route persists
 * the tenant-wide master switches in the Setting table:
 *
 *   webPunchEnabled        — employees can punch from the browser at all
 *   selfieRequired         — 'none' | 'optional' | 'wfh_od' | 'all'
 *   allowedPunchModes      — { web, mobile, biometric, qr }
 *   failedVerification     — 'block' | 'pending_approval'
 *   ipRestriction          — office IP whitelist enforcement
 *   ipWhitelist            — string[] of IPv4 / CIDR entries
 *   autoBypassOnWfh        — skip IP check on approved WFH/OD days
 *   geofenceEnabled        — mobile punch only inside office radius
 *   biometricEnabled       — office face/finger terminals accepted
 *   qrPunchEnabled         — office QR code scans accepted
 *   qrRotateMinutes        — QR code rotation window (minutes)
 *   syncIntervalMinutes    — biometric device log sync cadence
 *   duplicateWindowMinutes — ignore duplicate punches within N minutes
 *   antiPassback           — block second 'In' without an 'Out'
 *   missedPunchAlert       — alert employees on missed punch
 *
 *  GET   /api/attendance/punch-config — read all settings (admin; any
 *        signed-in employee may read for the "Rules set by admin" card via
 *        the same route — values are non-sensitive)
 *  PATCH /api/attendance/punch-config — update any subset (tenant admin
 *        only, audited)
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { safeAuditLog } from '@/lib/audit-safe';

export { OPTIONS };

const CATEGORY = 'attendance';
const SELFIE_MASTER_LEVELS = ['none', 'optional', 'wfh_od', 'all'] as const;
const FALLBACK_LEVELS = ['block', 'pending_approval'] as const;

type PunchConfig = Record<string, unknown>;

const DEFAULTS: PunchConfig = {
  webPunchEnabled: true,
  selfieRequired: 'wfh_od',
  allowedPunchModes: { web: true, mobile: true, biometric: true, qr: true },
  failedVerification: 'pending_approval',
  ipRestriction: true,
  ipWhitelist: [],
  autoBypassOnWfh: true,
  geofenceEnabled: true,
  biometricEnabled: true,
  qrPunchEnabled: false,
  qrRotateMinutes: 5,
  syncIntervalMinutes: 5,
  duplicateWindowMinutes: 5,
  antiPassback: true,
  missedPunchAlert: true,
  // ─── QR Pass policies (owner's scenarios 2026-12-24) ───
  // S1: which punch channel validates an approved hourly permission.
  permissionPunchType: 'web',
  // S1: selfie mandatory on permission QR scans — closes the pass-sharing
  // loophole (a colleague with the shared QR still fails face verification).
  permissionQrSelfieMandatory: true,
  // S2: visitor QR selfie proof — entry selfie captured, compared at exit.
  visitorSelfieProof: true,
  // S2: default QR validity (minutes) when the admin leaves it optional.
  visitorQrDefaultMinutes: 240,
};

const KEYS = Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[];

const PERMISSION_PUNCH_TYPES = ['selfie', 'biometric', 'web', 'qr'] as const;

function coerceValue(key: string, raw: unknown): { value: unknown; dataType: string } | { error: string } {
  switch (key) {
    case 'selfieRequired':
      if (typeof raw !== 'string' || !(SELFIE_MASTER_LEVELS as readonly string[]).includes(raw)) {
        return { error: `selfieRequired must be one of: ${SELFIE_MASTER_LEVELS.join(', ')}` };
      }
      return { value: raw, dataType: 'string' };
    case 'permissionPunchType':
      if (typeof raw !== 'string' || !(PERMISSION_PUNCH_TYPES as readonly string[]).includes(raw)) {
        return { error: `permissionPunchType must be one of: ${PERMISSION_PUNCH_TYPES.join(', ')}` };
      }
      return { value: raw, dataType: 'string' };
    case 'failedVerification':
      if (typeof raw !== 'string' || !(FALLBACK_LEVELS as readonly string[]).includes(raw)) {
        return { error: `failedVerification must be one of: ${FALLBACK_LEVELS.join(', ')}` };
      }
      return { value: raw, dataType: 'string' };
    case 'ipWhitelist': {
      if (!Array.isArray(raw)) return { error: 'ipWhitelist must be an array of IP / CIDR strings' };
      for (const entry of raw) {
        if (typeof entry !== 'string' || !/^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(entry.trim())) {
          return { error: `Invalid IP or CIDR entry: ${String(entry)}` };
        }
      }
      return { value: raw.map((e: string) => e.trim()), dataType: 'json' };
    }
    case 'allowedPunchModes': {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { error: 'allowedPunchModes must be an object' };
      const modes = raw as Record<string, unknown>;
      const out: Record<string, boolean> = {};
      for (const m of ['web', 'mobile', 'biometric', 'qr']) {
        if (m in modes) {
          if (typeof modes[m] !== 'boolean') return { error: `allowedPunchModes.${m} must be a boolean` };
          out[m] = modes[m];
        }
      }
      return { value: out, dataType: 'json' };
    }
    case 'qrRotateMinutes':
    case 'syncIntervalMinutes':
    case 'duplicateWindowMinutes':
    case 'visitorQrDefaultMinutes': {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 1 || n > 1440) return { error: `${key} must be a number between 1 and 1440` };
      return { value: Math.round(n), dataType: 'number' };
    }
    default: {
      if (typeof raw !== 'boolean') return { error: `${key} must be a boolean` };
      return { value: raw, dataType: 'boolean' };
    }
  }
}

function decode(dataType: string, value: string): unknown {
  if (dataType === 'json' || dataType === 'array') {
    try { return JSON.parse(value); } catch { return null; }
  }
  if (dataType === 'number') { const n = Number(value); return Number.isFinite(n) ? n : null; }
  if (dataType === 'boolean') return value === 'true';
  return value;
}

export async function GET(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  try {
    // Settings are tenant-scoped; the tenantId on the request's DB context
    // (from the token) scopes the query.
    const tenantId = (user.tenantId as string | undefined) || undefined;
    const rows = await db.setting.findMany({
      where: { tenantId, companyId: null, category: CATEGORY, key: { in: KEYS as string[] } },
      select: { key: true, value: true, dataType: true },
    }).catch(() => []);
    const out: PunchConfig = { ...DEFAULTS };
    for (const row of rows as { key: string; value: string; dataType: string }[]) {
      const decoded = decode(row.dataType, row.value);
      if (decoded !== null && row.key in DEFAULTS) out[row.key] = decoded;
    }
    return ok({ config: out });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to load punch configuration', 500);
  }
}

export async function PATCH(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  // Punch configuration is the tenant admin's domain — the whole point of
  // the screen. Other roles keep the read-only GET above.
  if (!isAdminRole(user.role)) return fail('Admin only — punch configuration can only be changed by admin/management.', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    const tenantId = (user.tenantId as string | undefined) || undefined;
    if (!tenantId) return fail('Tenant context missing from your session', 422);

    const applied: Record<string, unknown> = {};
    for (const key of KEYS) {
      if (!(key in body)) continue;
      const coerced = coerceValue(key, body[key]);
      if ('error' in coerced) return fail(coerced.error, 422);
      const serialized = coerced.dataType === 'json' || coerced.dataType === 'array'
        ? JSON.stringify(coerced.value)
        : String(coerced.value);
      const existing = await db.setting.findFirst({ where: { tenantId, companyId: null, category: CATEGORY, key } });
      if (existing) {
        await db.setting.update({ where: { id: existing.id }, data: { value: serialized, dataType: coerced.dataType } });
      } else {
        await db.setting.create({
          data: { tenantId, companyId: null, category: CATEGORY, key, value: serialized, dataType: coerced.dataType },
        });
      }
      applied[key] = coerced.value;
    }
    if (Object.keys(applied).length === 0) {
      return fail('Nothing to update — provide any of: ' + KEYS.join(', '), 422);
    }

    await safeAuditLog(db, {
      userId: user.userId || user.id,
      action: 'PUNCH_CONFIGURATION_UPDATED',
      module: 'attendance',
      details: `Punch configuration master settings changed: ${Object.entries(applied).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')}`,
    }).catch(() => null);

    // Return the fully-merged config so the UI keeps one source of truth.
    const rows = await db.setting.findMany({
      where: { tenantId, companyId: null, category: CATEGORY, key: { in: KEYS as string[] } },
      select: { key: true, value: true, dataType: true },
    }).catch(() => []);
    const out: PunchConfig = { ...DEFAULTS };
    for (const row of rows as { key: string; value: string; dataType: string }[]) {
      const decoded = decode(row.dataType, row.value);
      if (decoded !== null && row.key in DEFAULTS) out[row.key] = decoded;
    }
    return ok({ config: out, applied });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to update punch configuration', 500);
  }
}
