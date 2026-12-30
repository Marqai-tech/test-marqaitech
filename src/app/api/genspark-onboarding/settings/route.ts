/**
 * GENSPARK ONBOARDING — settings endpoint.
 *
 * Persists the module's dynamic approval workflow (same configurable-tier
 * engine as Requisition approvals) as a Setting row:
 *   category = 'genspark-onboarding', key = 'approvalWorkflow'
 *   value = JSON { tiers: [{ tier, approverType, approverUserId?, label? }] }
 *
 * Default when nothing is saved: one tier — Tenant Admin.
 * Start Onboarding "Submit for Approval" routes to tier 1.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';
import { getDb, getPlatformDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { withSchemaSync } from '@/lib/schema-sync';
import { GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

const CATEGORY = 'genspark-onboarding';
const KEY = 'approvalWorkflow';
const KEY_MODULE = 'moduleSettings';

const ALLOWED_APPROVER_TYPES = [
  'reporting_manager', 'department_head', 'hr_admin', 'tenant_admin', 'finance', 'specific_user',
];

const DEFAULT_TIERS = [{ tier: 1, approverType: 'tenant_admin', approverUserId: null, label: 'Tenant Admin' }];

function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: GO_CORS });
}

async function resolveTenantId(db: any, req: NextRequest, decoded: any): Promise<string | null> {
  const platformDb = getPlatformDb();
  const slug = req.headers.get('x-tenant-slug');
  if (slug) {
    const t = await platformDb.tenant.findUnique({ where: { slug } }).catch(() => null);
    if (t) return t.id;
  }
  if (decoded?.tenantId) return String(decoded.tenantId);
  const user = await platformDb.user.findUnique({ where: { id: decoded.userId } }).catch(() => null);
  return user?.tenantId ?? null;
}

function normalizeTiers(input: unknown): { ok: true; tiers: any[] } | { ok: false; error: string } {
  if (!Array.isArray(input) || input.length === 0) return { ok: false, error: 'tiers must be a non-empty array' };
  const tiers = input.map((raw: any, i: number) => {
    const approverType = String(raw?.approverType || '');
    if (!ALLOWED_APPROVER_TYPES.includes(approverType)) {
      return { error: `Tier ${i + 1}: unknown approver type "${approverType}"` };
    }
    if (approverType === 'specific_user' && !raw?.approverUserId) {
      return { error: `Tier ${i + 1}: pick a specific approver user` };
    }
    return {
      tier: i + 1,
      approverType,
      approverUserId: raw?.approverUserId ? String(raw.approverUserId) : null,
      label: String(raw?.label || '').slice(0, 80),
    };
  });
  const bad = tiers.find((t: any) => t.error);
  if (bad) return { ok: false, error: (bad as any).error };
  return { ok: true, tiers };
}

async function readSetting(db: any, tenantId: string, companyId: string | null) {
  const row = await db.setting
    .findFirst({
      where: { tenantId, category: CATEGORY, key: KEY, companyId: companyId ?? null },
      select: { value: true, updatedAt: true },
    })
    .catch(() => null);
  if (!row) return { tiers: DEFAULT_TIERS, source: 'default', updatedAt: null };
  try {
    const parsed = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    return { tiers: parsed?.tiers?.length ? parsed.tiers : DEFAULT_TIERS, source: 'saved', updatedAt: row.updatedAt };
  } catch {
    return { tiers: DEFAULT_TIERS, source: 'default', updatedAt: null };
  }
}

/* The module's own Settings-tab configuration (general timeline, workflow
   stages, notification rules, payroll rules, BGV, training, portal toggles,
   master data) — stored as one JSON Setting row so every HR user and every
   device sees the same configuration (was browser-local only). */
async function readModuleSettings(db: any, tenantId: string, companyId: string | null) {
  const row = await db.setting
    .findFirst({
      where: { tenantId, category: CATEGORY, key: KEY_MODULE, companyId: companyId ?? null },
      select: { value: true, updatedAt: true },
    })
    .catch(() => null);
  if (!row) return { source: 'default', settings: null, updatedAt: null };
  try {
    const parsed = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    return { source: 'saved', settings: parsed?.settings ?? parsed, updatedAt: row.updatedAt };
  } catch {
    return { source: 'default', settings: null, updatedAt: null };
  }
}

export async function GET(req: NextRequest) {
  try {
    const db = await getDb(req);
    const token = getTokenFromHeaders(req);
    if (!token) return goErr('No token provided', 401);
    const decoded = (await verifyToken(token).catch(() => null)) as any;
    if (!decoded?.userId) return goErr('Invalid or expired token', 401);
    await withSchemaSync(() => Promise.resolve());
    const tenantId = await resolveTenantId(db, req, decoded);
    if (!tenantId) return NextResponse.json({ approvalWorkflow: { tiers: DEFAULT_TIERS, source: 'default' }, moduleSettings: { source: 'default', settings: null } }, { headers: GO_CORS });
    const { searchParams } = new URL(req.url);
    const companyId = searchParams.get('companyId') || null;
    const wf = await readSetting(db, tenantId, companyId);
    const mod = await readModuleSettings(db, tenantId, companyId);
    return NextResponse.json({ approvalWorkflow: wf, moduleSettings: mod }, { headers: GO_CORS });
  } catch (error) {
    console.error('[genspark-onboarding/settings] GET error:', error);
    return goErr('Failed to load approval workflow', 500);
  }
}

export async function PUT(req: NextRequest) {
  try {
    const db = await getDb(req);
    const token = getTokenFromHeaders(req);
    if (!token) return goErr('No token provided', 401);
    const decoded = (await verifyToken(token).catch(() => null)) as any;
    if (!decoded?.userId) return goErr('Invalid or expired token', 401);

    const MANAGE_ROLES = ['super_admin', 'tenant_admin', 'admin', 'hr_admin', 'company_hr_admin', 'ceo'];
    if (!MANAGE_ROLES.includes(String(decoded.role || ''))) {
      return goErr('You do not have permission to change the approval workflow', 403);
    }

    const tenantId = await resolveTenantId(db, req, decoded);
    if (!tenantId) return goErr('Tenant could not be resolved', 400);

    const body = await req.json().catch(() => null);

    /* ── Module settings save (Settings tab → Save Settings) ──
       { moduleSettings: { general, workflow, notif, payroll, bgv, training, portal, masters, roles } }
       — stored under key 'moduleSettings'. No tier normalization here. */
    if (body?.moduleSettings && typeof body.moduleSettings === 'object' && !body?.tiers) {
      const { searchParams } = new URL(req.url);
      const companyId = searchParams.get('companyId') || null;
      const serialized = JSON.stringify({ settings: body.moduleSettings });
      const existing = await db.setting
        .findFirst({ where: { tenantId, category: CATEGORY, key: KEY_MODULE, companyId } })
        .catch(() => null);
      if (existing) {
        await db.setting.update({ where: { id: existing.id }, data: { value: serialized, dataType: 'json', version: { increment: 1 } } });
      } else {
        await db.setting.create({
          data: {
            tenantId, companyId, category: CATEGORY, key: KEY_MODULE,
            value: serialized, dataType: 'json', description: 'Onboarding module settings (timeline, workflow, notifications, rules, masters)',
          },
        });
      }
      await db.auditLog.create({
        data: {
          userId: decoded.userId,
          action: 'UPDATE_ONBOARDING_MODULE_SETTINGS',
          module: 'onboarding',
          details: 'Onboarding module settings saved from the Settings tab',
        },
      }).catch(() => null);
      const mod = await readModuleSettings(db, tenantId, companyId);
      return NextResponse.json({ moduleSettings: mod }, { headers: GO_CORS });
    }

    const norm = normalizeTiers(body?.tiers);
    if (!norm.ok) return goErr(norm.error, 400);

    const { searchParams } = new URL(req.url);
    const companyId = searchParams.get('companyId') || null;
    const serialized = JSON.stringify({ tiers: norm.tiers });

    const existing = await db.setting
      .findFirst({ where: { tenantId, category: CATEGORY, key: KEY, companyId: companyId ?? null } })
      .catch(() => null);
    if (existing) {
      await db.setting.update({
        where: { id: existing.id },
        data: { value: serialized, dataType: 'json', version: { increment: 1 } },
      });
    } else {
      await db.setting.create({
        data: {
          tenantId, companyId: companyId ?? null, category: CATEGORY, key: KEY,
          value: serialized, dataType: 'json', description: 'Onboarding start-approval workflow (dynamic tiers)',
        },
      });
    }

    await db.auditLog
      .create({
        data: {
          userId: decoded.userId,
          action: 'UPDATE_ONBOARDING_APPROVAL_WORKFLOW',
          module: 'onboarding',
          details: `Approval workflow saved — ${norm.tiers.length} tier(s): ${norm.tiers.map((t: any) => t.approverType).join(' → ')}`,
        },
      })
      .catch(() => null);

    const wf = await readSetting(db, tenantId, companyId);
    return NextResponse.json({ approvalWorkflow: wf }, { headers: GO_CORS });
  } catch (error) {
    console.error('[genspark-onboarding/settings] PUT error:', error);
    return goErr('Failed to save approval workflow', 500);
  }
}
