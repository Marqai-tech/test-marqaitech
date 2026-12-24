import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

// ─────────────────────────────────────────────────────────────────────────────
// Add Employee — single Draft (BUG_503)
//
// GET    /api/employees/drafts/[id] → full draft (id + payload + meta) for Resume
// DELETE /api/employees/drafts/[id] → delete (creator or admin only)
//
// Storage: the existing Setting table — category 'employee_draft',
// key 'employee_draft:<id>', companyId null (tenant-wide), same as the
// collection route. NO schema change.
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

const ADMIN_ROLES = ['super_admin', 'tenant_admin', 'admin', 'hr_admin', 'ceo'];

async function authDraft(request: Request): Promise<{ userId: string; role: string; tenantId: string } | null> {
  const token = getTokenFromHeaders(request);
  if (!token) return null;
  const decoded = await verifyToken(token).catch(() => null);
  if (!decoded) return null;
  let tenantId = typeof decoded.tenantId === 'string' ? decoded.tenantId : '';
  if (!tenantId) {
    const q = new URL(request.url).searchParams.get('tenantId') || '';
    if (q) tenantId = q;
  }
  if (!tenantId) return null;
  return { userId: String(decoded.userId || ''), role: String(decoded.role || 'employee'), tenantId };
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authDraft(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
  try {
    const { id } = await params;
    const db = await getDb(request);
    const row = await db.setting.findFirst({
      where: { tenantId: auth.tenantId, category: DRAFT_CATEGORY, companyId: null, key: keyFor(id) },
    });
    const value = row ? parseDraft(row.value) : null;
    if (!value) return NextResponse.json({ error: 'Draft not found' }, { status: 404, headers: corsHeaders() });
    return NextResponse.json({ draft: value }, { headers: corsHeaders() });
  } catch (e) {
    console.error('[employee draft GET] failed:', e);
    return NextResponse.json({ error: 'Failed to load draft', details: e instanceof Error ? e.message : 'Unknown' }, { status: 500, headers: corsHeaders() });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authDraft(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
  try {
    const { id } = await params;
    const db = await getDb(request);
    const row = await db.setting.findFirst({
      where: { tenantId: auth.tenantId, category: DRAFT_CATEGORY, companyId: null, key: keyFor(id) },
    });
    const value = row ? parseDraft(row.value) : null;
    if (!row || !value) return NextResponse.json({ error: 'Draft not found' }, { status: 404, headers: corsHeaders() });
    // Only the creator (or an admin) may delete a draft.
    if (value.createdBy && value.createdBy !== auth.userId && !ADMIN_ROLES.includes(auth.role)) {
      return NextResponse.json({ error: 'Only the draft creator or an admin can delete this draft' }, { status: 403, headers: corsHeaders() });
    }
    await db.setting.delete({ where: { id: row.id } });
    return NextResponse.json({ ok: true, id }, { headers: corsHeaders() });
  } catch (e) {
    console.error('[employee draft DELETE] failed:', e);
    return NextResponse.json({ error: 'Failed to delete draft', details: e instanceof Error ? e.message : 'Unknown' }, { status: 500, headers: corsHeaders() });
  }
}
