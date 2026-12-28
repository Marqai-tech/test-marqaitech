import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { buildImportSchema, type ImportSchemaBundle } from '@/lib/import-schema';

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
// GET /api/import/schema
//
// Single source of truth for the Bulk Import UI (and the import template):
// the employee field registry merged with the tenant's Employee Settings
// (/employees/configuration + /employees/settings — profile_fields
// mandatory / visible overrides) and LIVE master options from the Company
// module (companies, branches, departments, designations, grades) + policies.
//
// BUG_399 — the masters also come from the Employee Configuration masters
// (employment types, employee sub types, sub departments, grades), Attendance
// → Shifts and the Tenant Management roles (Employee Role column), and the
// response carries the Bulk Operations / Employee Code flags the import acts
// on (`settings`: auto codes, auto invite, validate-first, per-op enabled /
// max rows, manual IDs) so the dropdowns, template and import validate against
// exactly what Add Employee offers. The same builder (buildImportSchema) builds
// the template and the existing-employees export, so the three never drift.
//
// Powers: template card counts ("N fields in N sections · N mandatory ·
// N conditional" + the HR-only hrCounts mirror), the Map Fields dropdown
// (grouped by section, HR-owner fields only), server-side validation and the
// final import.
// ─────────────────────────────────────────────────────────────────────────────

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

    // BUG_390/393 — the Map Fields dropdown and the validation overrides come
    // from the SAME merged registry as the template / export (HR fields with
    // the tenant's "At Creation (HR)" required + visible settings applied).
    const bundle: ImportSchemaBundle = await buildImportSchema(db, tenantId);

    return NextResponse.json(
      {
        version: 1,
        // BUG_393 — only the HR import fields are offered to the UI; the
        // employee-owned registry keys stay server-side (they are never
        // mappable from the redesigned page).
        sections: bundle.sections.map((s) => ({
          title: s.title,
          fields: s.fields.filter((f) => (f.owner || 'hr') === 'hr').map((f) => ({ ...f, section: s.title })),
        })).filter((s) => s.fields.length > 0),
        counts: bundle.hrCounts,
        hrCounts: bundle.hrCounts,
        masters: bundle.masters,
        settings: bundle.settings,
      },
      { headers: corsHeaders() }
    );
  } catch (error: unknown) {
    console.error('[Import Schema] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
