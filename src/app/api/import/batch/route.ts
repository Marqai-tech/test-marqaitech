import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureSchemaSynced } from '@/lib/schema-sync';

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

// ─────────────────────────────────────────────────────────────────────────────
// Import History — persistent batch records.
//
// GET    /api/import/batch?limit=20&q=…   → list batches (newest first)
// POST   /api/import/batch                → create / record a batch outcome
//                                            (called by /api/import/bulk after
//                                            every import; also accepts manual
//                                            patches for invitation updates)
//
// Storage: the tenant Setting table under the key `employee_import_batches`
// (JSON array) — the same DB-backed pattern the Employee Settings pages use,
// so no schema migration is required on deployed databases.
//
// Batch shape (mirrors the reference design):
//   { id: 'BI-2026-0087', file, mode: 'new'|'update', by, at,
//     total, success, failed, updated, skipped, warnings, duplicates, invites,
//     status: 'Completed' | 'Completed with errors' | 'Failed',
//     errors: [{ row, employeeId, name, field, value, error, expected?, fix?, type?, sev? }],
//     changes: [{ emp, name, section, field, old, nu, state }],
//     invitations: [{ id, name, email, status, sentAt?, reason? }] }
// ─────────────────────────────────────────────────────────────────────────────

export const BATCH_KEY = 'employee_import_batches';

type Db = Awaited<ReturnType<typeof getDb>>;

export async function readBatches(db: Db, tenantId: string): Promise<Record<string, unknown>[]> {
  const rows = await db.setting.findMany({
    where: { key: BATCH_KEY, tenantId },
    take: 1,
  });
  if (!rows.length) return [];
  try {
    const parsed = JSON.parse(rows[0].value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function writeBatches(db: Db, tenantId: string, batches: Record<string, unknown>[]): Promise<void> {
  const value = JSON.stringify(batches);
  const existing = await db.setting.findFirst({ where: { key: BATCH_KEY, tenantId } });
  if (existing) {
    await db.setting.update({ where: { id: existing.id }, data: { value } });
  } else {
    await db.setting.create({
      data: { key: BATCH_KEY, value, category: 'employee', dataType: 'json', tenantId },
    });
  }
}

export async function nextBatchId(batches: Record<string, unknown>[]): Promise<string> {
  const year = new Date().getFullYear();
  const nums = batches
    .map((b) => Number(String(b.id || '').split('-')[2] || 0))
    .filter((n) => Number.isFinite(n));
  const next = Math.max(0, ...nums) + 1;
  return `BI-${year}-${String(next).padStart(4, '0')}`;
}

export async function recordBatch(db: Db, tenantId: string, batch: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const batches = await readBatches(db, tenantId);
  const list = [batch, ...batches.filter((b) => b.id !== batch.id)].slice(0, 200);
  await writeBatches(db, tenantId, list);
  return list;
}

// ── GET — list history ──────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  try {
    const token = getTokenFromHeaders(req);
    if (!token) {
      return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    }
    const decoded = await verifyToken(token);
    if (!decoded) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });
    }
    const tenantId = decoded.tenantId as string;
    const db = await getDb(req);
    await ensureSchemaSynced();

    const { searchParams } = new URL(req.url);
    const limit = Math.min(Number(searchParams.get('limit') || 50), 200);
    const q = (searchParams.get('q') || '').toLowerCase();

    let batches = await readBatches(db, tenantId);
    if (q) {
      batches = batches.filter((b) =>
        `${b.id} ${b.file} ${b.by}`.toLowerCase().includes(q)
      );
    }
    // BUG_399/402 — "Invites" counts REAL sends only: when a batch carries its
    // invitation rows, derive the number from the ones the provider actually
    // delivered (sandbox / failed sends were never real sends). Older records
    // without the per-invitation detail keep their stored counter.
    const list = batches.slice(0, limit).map((b) => {
      const inv = b.invitations;
      if (Array.isArray(inv) && inv.length) {
        const delivered = inv.filter((i) => (i as { status?: string } | null)?.status === 'Sent').length;
        return { ...b, invites: delivered };
      }
      return b;
    });

    return NextResponse.json({ imports: list, total: batches.length }, { headers: corsHeaders() });
  } catch (error: unknown) {
    console.error('[Import Batch] GET error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}

// ── POST — record / update a batch ──────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const token = getTokenFromHeaders(req);
    if (!token) {
      return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    }
    const decoded = await verifyToken(token);
    if (!decoded) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });
    }
    const tenantId = decoded.tenantId as string;
    const userId = decoded.userId as string;
    const db = await getDb(req);
    await ensureSchemaSynced();

    const body = await req.json();
    const batches = await readBatches(db, tenantId);

    // Resolve the importing admin's name for the "Uploaded By" column
    let by = body.by || 'HR Admin';
    if (!body.by && userId) {
      const user = await db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
      if (user?.name) by = user.name;
      else if (user?.email) by = user.email.split('@')[0];
    }

    const id = body.id || (await nextBatchId(batches));
    const batch = {
      id,
      file: body.file || '—',
      mode: body.mode === 'update' ? 'update' : 'new',
      by,
      at: body.at || new Date().toISOString(),
      total: Number(body.total || 0),
      success: Number(body.success || 0),
      failed: Number(body.failed || 0),
      updated: Number(body.updated || 0),
      skipped: Number(body.skipped || 0),
      warnings: Number(body.warnings || 0),
      duplicates: Number(body.duplicates || 0),
      invites: Number(body.invites || 0),
      status: body.status || ((Number(body.success || 0) + Number(body.updated || 0)) === 0 ? 'Failed' : Number(body.failed || 0) ? 'Completed with errors' : 'Completed'),
      errors: Array.isArray(body.errors) ? body.errors.slice(0, 500) : [],
      changes: Array.isArray(body.changes) ? body.changes.slice(0, 500) : [],
      invitations: Array.isArray(body.invitations) ? body.invitations.slice(0, 500) : [],
    };

    const list = [batch, ...batches.filter((b) => b.id !== batch.id)].slice(0, 200);
    await writeBatches(db, tenantId, list);

    return NextResponse.json({ ok: true, batch, total: list.length }, { headers: corsHeaders() });
  } catch (error: unknown) {
    console.error('[Import Batch] POST error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}

// ── DELETE — clear history (admin convenience) ──────────────────────────────

export async function DELETE(req: NextRequest) {
  try {
    const token = getTokenFromHeaders(req);
    if (!token) {
      return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    }
    const decoded = await verifyToken(token);
    if (!decoded) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });
    }
    if (!['admin', 'hr_admin', 'hr_head', 'tenant_admin', 'super_admin'].includes(String(decoded.role || ''))) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403, headers: corsHeaders() });
    }
    const tenantId = decoded.tenantId as string;
    const db = await getDb(req);
    await writeBatches(db, tenantId, []);
    return NextResponse.json({ ok: true }, { headers: corsHeaders() });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
