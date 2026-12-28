import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

// ─────────────────────────────────────────────────────────────────────────────
// Add Employee — Drafts (BUG_503)
//
// GET  /api/employees/drafts          → list the tenant's saved drafts
// POST /api/employees/drafts          → create / update a draft (upsert)
//
// Storage: the existing Setting table (NO schema change), one row per draft:
//   category: 'employee_draft'
//   key     : 'employee_draft:<draft id>'   (draft id = 'ED-<ts>-<rand>')
//   value   : { id, payload, createdBy, createdByName, createdAt, updatedAt }
// companyId is always null (tenant-wide) — the same convention the
// employee-creation-prefs module uses, so the @@unique([tenantId, companyId,
// category, key]) constraint never collides with company-scoped rows.
//
// Auth mirrors /api/employees GET (Bearer JWT, 401 without).
// ─────────────────────────────────────────────────────────────────────────────

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

const DRAFT_CATEGORY = 'employee_draft';
const keyFor = (draftId: string) => `employee_draft:${draftId}`;

interface DraftValue {
  id: string;
  payload: Record<string, unknown>;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

function parseDraft(raw: string | null | undefined): DraftValue | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DraftValue> | null;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.id !== 'string') return null;
    return {
      id: parsed.id,
      payload: (parsed.payload && typeof parsed.payload === 'object' ? parsed.payload : {}) as Record<string, unknown>,
      createdBy: String(parsed.createdBy || ''),
      createdByName: String(parsed.createdByName || ''),
      createdAt: String(parsed.createdAt || ''),
      updatedAt: String(parsed.updatedAt || ''),
    };
  } catch {
    return null;
  }
}

function draftName(payload: Record<string, unknown>): string {
  const first = String(payload.first ?? payload.firstName ?? '').trim();
  const last = String(payload.last ?? payload.lastName ?? '').trim();
  const email = String(payload.email ?? '').trim();
  const name = `${first} ${last}`.trim();
  if (name) return name;
  if (email) return email;
  return 'Untitled draft';
}

/** Resolve the JWT identity for this request (null when unauthorized). */
async function authDrafts(request: Request): Promise<{ userId: string; role: string; tenantId: string; name: string; email: string } | null> {
  const token = getTokenFromHeaders(request);
  if (!token) return null;
  const decoded = await verifyToken(token).catch(() => null);
  if (!decoded) return null;
  const jwtTenantId = typeof decoded.tenantId === 'string' ? decoded.tenantId : '';
  // Super admins may pass ?tenantId= (CompanySwitcher / scopeQuery does this).
  let tenantId = jwtTenantId;
  if (!tenantId) {
    const q = new URL(request.url).searchParams.get('tenantId') || '';
    if (q) tenantId = q;
  }
  if (!tenantId) return null;
  return {
    userId: String(decoded.userId || ''),
    role: String(decoded.role || 'employee'),
    tenantId,
    name: String((decoded as Record<string, unknown>).name || ''),
    email: String(decoded.email || ''),
  };
}

// GET — list drafts for the tenant (newest update first).
export async function GET(request: Request) {
  const auth = await authDrafts(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
  try {
    const db = await getDb(request);
    const rows = await db.setting.findMany({
      where: { tenantId: auth.tenantId, category: DRAFT_CATEGORY, companyId: null },
      orderBy: { updatedAt: 'desc' },
    });
    const drafts: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      const value = parseDraft(row.value);
      if (!value) continue;
      drafts.push({
        id: value.id,
        name: draftName(value.payload),
        createdBy: value.createdBy,
        createdByName: value.createdByName,
        createdAt: value.createdAt || (row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt)),
        updatedAt: value.updatedAt || (row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt)),
      });
    }
    return NextResponse.json({ drafts }, { headers: corsHeaders() });
  } catch (e) {
    console.error('[employee drafts GET] failed:', e);
    return NextResponse.json({ error: 'Failed to list drafts', details: e instanceof Error ? e.message : 'Unknown' }, { status: 500, headers: corsHeaders() });
  }
}

// POST — create or update a draft. Body: { id?: string, payload: object }.
export async function POST(request: Request) {
  const auth = await authDrafts(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
  try {
    const db = await getDb(request);
    const body = await request.json().catch(() => ({}));
    const payload = body && typeof body === 'object' && body.payload && typeof body.payload === 'object'
      ? (body.payload as Record<string, unknown>)
      : null;
    if (!payload) {
      return NextResponse.json({ error: 'payload object is required' }, { status: 400, headers: corsHeaders() });
    }
    const requestedId = body && typeof body.id === 'string' ? body.id.trim() : '';
    const now = new Date().toISOString();
    // BUG_503 — the Drafts list shows WHO saved a draft. The JWT rarely carries
    // a display name, so fall back to the acting user's account name / email.
    let createdByName = auth.name || auth.email || '';
    if (!createdByName && auth.userId) {
      try {
        const acct = await db.user.findUnique({ where: { id: auth.userId }, select: { name: true, email: true } });
        createdByName = String(acct?.name || acct?.email || '');
      } catch { /* creator label optional */ }
    }

    if (requestedId) {
      // Update the existing draft (also bumps updatedAt).
      const key = keyFor(requestedId);
      const existing = await db.setting.findFirst({
        where: { tenantId: auth.tenantId, category: DRAFT_CATEGORY, companyId: null, key },
      });
      const existingValue = existing ? parseDraft(existing.value) : null;
      const value = JSON.stringify({
        id: requestedId,
        payload,
        createdBy: existingValue?.createdBy || auth.userId,
        createdByName: existingValue?.createdByName || createdByName,
        createdAt: existingValue?.createdAt || now,
        updatedAt: now,
      });
      if (existing) {
        await db.setting.update({ where: { id: existing.id }, data: { value, dataType: 'json', version: { increment: 1 } } });
      } else {
        await db.setting.create({
          data: { key, value, category: DRAFT_CATEGORY, dataType: 'json', tenantId: auth.tenantId, companyId: null, description: `Add Employee draft ${requestedId}` },
        });
      }
      return NextResponse.json({ id: requestedId }, { headers: corsHeaders() });
    }

    // Create — id format: ED-<timestamp>-<random>
    const rand = Math.random().toString(36).slice(2, 8);
    const id = `ED-${Date.now()}-${rand}`;
    const value = JSON.stringify({ id, payload, createdBy: auth.userId, createdByName, createdAt: now, updatedAt: now });
    await db.setting.create({
      data: { key: keyFor(id), value, category: DRAFT_CATEGORY, dataType: 'json', tenantId: auth.tenantId, companyId: null, description: 'Add Employee draft' },
    });
    return NextResponse.json({ id }, { status: 201, headers: corsHeaders() });
  } catch (e) {
    console.error('[employee drafts POST] failed:', e);
    return NextResponse.json({ error: 'Failed to save draft', details: e instanceof Error ? e.message : 'Unknown' }, { status: 500, headers: corsHeaders() });
  }
}
