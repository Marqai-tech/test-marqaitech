/**
 * Onboarding module settings — shared reader (BRD §10.2).
 *
 * The /onboarding/settings screen persists 20 keys as Setting rows
 * (category='onboarding'). This lib is the SINGLE read path used by every
 * workflow consumer (convert-to-employee checklist generation, apply-template,
 * completion evidence gate, reminders cron) so the configured values actually
 * drive behaviour instead of being write-only.
 */
export const ONB_SETTING_KEYS: Record<string, 'boolean' | 'number' | 'string' | 'json'> = {
  autoAssignBuddy: 'boolean',
  itProvisioning: 'boolean',
  welcomeEmail: 'boolean',
  defaultDeadlineDays: 'number',
  escalationOwner: 'string',
  documentReminders: 'boolean',
  bgvMode: 'string',
  accessTierPolicy: 'string',
  retentionMonths: 'number',
  requireEvidenceForCompletion: 'boolean',
  autoGenerateFromTemplates: 'boolean',
  waiverRequiresAdmin: 'boolean',
  autoAllocateLaptop: 'boolean',
  defaultAssetCategory: 'string',
  emailPattern: 'string',
  autoAssignBasicTrainings: 'boolean',
  buddyDurationDays: 'number',
  followUpDays: 'json',
  taskReminders: 'boolean',
  escalationReminders: 'boolean',
};

export const ONB_DEFAULTS: Record<string, unknown> = {
  autoAssignBuddy: true,
  itProvisioning: true,
  welcomeEmail: true,
  defaultDeadlineDays: 7,
  escalationOwner: 'hr',
  documentReminders: true,
  bgvMode: 'parallel',
  accessTierPolicy: 'standard',
  retentionMonths: 36,
  requireEvidenceForCompletion: false,
  autoGenerateFromTemplates: true,
  waiverRequiresAdmin: true,
  autoAllocateLaptop: false,
  defaultAssetCategory: 'laptop',
  emailPattern: '',
  autoAssignBasicTrainings: true,
  buddyDurationDays: 30,
  followUpDays: [1, 7, 15, 30, 60, 90],
  taskReminders: true,
  escalationReminders: true,
};

function coerce(dataType: string, raw: string): unknown {
  try {
    if (dataType === 'boolean') return raw === 'true';
    if (dataType === 'number') { const n = Number(raw); return Number.isFinite(n) ? n : raw; }
    if (dataType === 'json') { try { return JSON.parse(raw); } catch { return raw; } }
    return raw;
  } catch { return raw; }
}

function sanitize(key: string, dataType: string, value: unknown): unknown {
  if (key === 'bgvMode') return value === 'strict' ? 'strict' : 'parallel';
  if (key === 'escalationOwner') return String(value || 'hr');
  if (key === 'accessTierPolicy') return String(value || 'standard');
  if (dataType === 'number') return Math.max(0, Math.round(Number(value) || 0));
  if (dataType === 'boolean') return value === true || value === 'true';
  return value;
}

type Db = { $queryRawUnsafe: (q: string, ...p: any[]) => Promise<any> };

async function readRows(db: Db, tenantId: string | null | undefined): Promise<Record<string, unknown>> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT "key", "value", "dataType", "tenantId" FROM "Setting"
       WHERE "category" = 'onboarding' AND "companyId" IS NULL
         AND ($1::text IS NULL OR "tenantId" = $1::text OR "tenantId" IS NULL)`,
    tenantId ?? null,
  ).catch(() => [])) as any[];

  // Tenant-specific rows win over global rows for the same key.
  const stored: Record<string, unknown> = {};
  for (const row of rows.sort((a: any) => (a.tenantId ? -1 : 1))) {
    const key = String(row.key || '');
    if (!ONB_SETTING_KEYS[key]) continue;
    if (stored[key] !== undefined && row.tenantId && tenantId && String(row.tenantId) !== String(tenantId)) continue;
    if (stored[key] === undefined || (tenantId && String(row.tenantId || '') === String(tenantId))) {
      stored[key] = coerce(String(row.dataType || 'string'), String(row.value ?? ''));
    }
  }
  return stored;
}

/** Read the effective onboarding settings for a tenant (defaults applied). */
export async function readOnboardingSettings(
  db: Db,
  tenantId: string | null | undefined,
): Promise<Record<string, any>> {
  const stored = await readRows(db, tenantId);
  const settings: Record<string, unknown> = {};
  for (const [key, dataType] of Object.entries(ONB_SETTING_KEYS)) {
    const value = stored[key] !== undefined ? stored[key] : ONB_DEFAULTS[key];
    settings[key] = sanitize(key, dataType, value);
  }
  // followUpDays: normalize to a sorted list of valid check-in days.
  const days = Array.isArray(settings.followUpDays) ? settings.followUpDays : [];
  const valid = days.map(Number).filter((d) => Number.isFinite(d) && d >= 0);
  settings.followUpDays = Array.from(new Set(valid)).sort((a, b) => a - b);
  return settings;
}
