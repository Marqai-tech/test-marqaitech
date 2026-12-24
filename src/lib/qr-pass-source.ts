/**
 * QR source linking — the QR workflows live on THREE request surfaces:
 *
 *   /attendance/permission  (legacy HourlyPermission rows)   ← employee + admin screens the
 *   /attendance/gatepass    (legacy Gatepass rows, visitors)   users actually work in
 *   /attendance/requests    (newer AttendanceRequest rows)
 *
 * A QrPass row attaches to exactly ONE source: requestId stores the source
 * row id, sourceType says which table it is ('hourly_permission' |
 * 'gatepass' | 'attendance_request'). Pure helpers here are TDD-locked in
 * qr-pass-source.test.ts.
 */

export type QrSourceType = 'hourly_permission' | 'gatepass' | 'attendance_request';

export interface QrSourceLink {
  id: string;
  sourceType: QrSourceType;
}

/**
 * Resolve the issue-for-request body to exactly one source link. Zero or
 * multiple sources → null (the API must 422 — silently picking one would
 * attach the QR to the wrong request).
 */
export function resolveQrSource(
  body: { requestId?: unknown; permissionId?: unknown; gatepassId?: unknown } | null | undefined,
): QrSourceLink | null {
  if (!body) return null;
  const pick = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const permissionId = pick(body.permissionId);
  const gatepassId = pick(body.gatepassId);
  const requestId = pick(body.requestId);
  const found: QrSourceLink[] = [];
  if (permissionId) found.push({ id: permissionId, sourceType: 'hourly_permission' });
  if (gatepassId) found.push({ id: gatepassId, sourceType: 'gatepass' });
  if (requestId) found.push({ id: requestId, sourceType: 'attendance_request' });
  return found.length === 1 ? found[0] : null;
}

export interface VisitorEntry {
  name: string;
  company: string | null;
  phone: string | null;
}

/**
 * The visitor list a QR generation covers for a gatepass row: the new
 * multi-visitor payload wins; a legacy row (single visitorName fields)
 * still yields exactly one visitor so old approved passes keep working.
 */
export function visitorsFromGatepass(row: {
  payload?: unknown;
  visitorName?: string | null;
  visitorCompany?: string | null;
  visitorPhone?: string | null;
}): VisitorEntry[] {
  let payloadVisitors: unknown = null;
  if (row && typeof row.payload === 'object' && row.payload !== null) {
    const p = row.payload as Record<string, unknown>;
    if (Array.isArray(p.visitors)) payloadVisitors = p.visitors;
  }
  if (payloadVisitors) {
    const out: VisitorEntry[] = [];
    for (const v of payloadVisitors as Record<string, unknown>[]) {
      const name = typeof v?.name === 'string' ? v.name.trim() : '';
      if (!name) continue;
      out.push({
        name: name.slice(0, 120),
        company: typeof v.company === 'string' && v.company.trim() ? v.company.trim().slice(0, 120) : null,
        phone: typeof v.phone === 'string' && v.phone.trim() ? v.phone.trim().slice(0, 20) : null,
      });
    }
    if (out.length > 0) return out;
  }
  const legacyName = typeof row?.visitorName === 'string' && row.visitorName.trim() ? row.visitorName.trim() : '';
  if (!legacyName) return [];
  return [{
    name: legacyName.slice(0, 120),
    company: typeof row.visitorCompany === 'string' && row.visitorCompany.trim() ? row.visitorCompany.trim().slice(0, 120) : null,
    phone: typeof row.visitorPhone === 'string' && row.visitorPhone.trim() ? row.visitorPhone.trim().slice(0, 20) : null,
  }];
}

/** Roles the QR SCANNER module supports when the tenant never flagged it. */
const QR_SCANNER_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead', 'manager', 'it_admin', 'security'];

/**
 * QR SCANNER module visibility (the hr-letters / genspark-onboarding
 * pattern): tenants provisioned before the module shipped have no
 * 'qr-scanner' entry in their module overrides — without a fallback the
 * section never shows for anyone. Rules:
 *   • no overrides at all → visible for supported roles
 *   • overrides without 'qr-scanner' → visible for supported roles
 *   • explicit 'qr-scanner' in overrides → that flag decides, for ANY role
 *     (so a tenant can hand the scanner to e.g. a front-desk employee role)
 */
export function qrScannerModuleVisible(role: string, enabledModules: Set<string> | null | undefined): boolean {
  if (enabledModules && enabledModules.has('qr-scanner')) return true;
  return QR_SCANNER_ROLES.includes(String(role || '').toLowerCase());
}

/**
 * TTL seconds for an hourly-permission QR: the admin's optional validity
 * wins; otherwise the approved permission window + 15 min grace; otherwise
 * the 4 h default.
 */
export function permissionWindowSeconds(
  permission: { startTime?: string | null; endTime?: string | null },
  validityMinutes?: number | null,
  defaultSeconds = 4 * 3600,
): number {
  if (validityMinutes && Number(validityMinutes) > 0) {
    return Math.min(Number(validityMinutes), 12 * 60) * 60;
  }
  const start = permission?.startTime ? Date.parse(String(permission.startTime)) : NaN;
  const end = permission?.endTime ? Date.parse(String(permission.endTime)) : NaN;
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    return Math.round((end - start) / 1000) + 15 * 60;
  }
  return defaultSeconds;
}
