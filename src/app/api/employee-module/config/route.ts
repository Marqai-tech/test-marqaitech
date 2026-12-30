import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { withSchemaSync } from '@/lib/schema-sync';
import {
  SECTION_KEYS,
  SECTION_DEFAULTS,
  mergeSection,
  normalizeInviteSections,
  type SectionKey,
} from '@/lib/employee-module-defaults';
import {
  bustEmpRulesCache,
  findSeriesOverlap,
  seriesOverlapMessage,
  type SeriesOverlapRow,
} from '@/lib/employee-module-rules';

/**
 * Employee Module — Configuration & Settings API (new UI, Dec 2026).
 *
 * Backs /employees/configuration and /employees/settings.
 *
 * GET  → { sections: {...all sections (SECTION_KEYS) merged with defaults...},
 *          series: [...EmployeeCodeSeries rows...],
 *          customFields: [...EmployeeCustomField rows...],
 *          departments: [{ id, name, code }],
 *          companies: [{ id, name, code, status, branches, employees }] }
 *
 * PUT  → { section, value } upserts one settings section (admin only).
 *         Saving 'employee_code' also syncs the tenant's "Default" code series
 *         so the Existing Series table stays consistent with the format panel.
 */

const ADMIN_ROLES = ['super_admin', 'tenant_admin', 'admin'];

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

// Seeded on first read so the Existing Series table matches the reference design.
const SEED_SERIES = [
  { name: 'Default', prefix: 'MQ', suffix: null, startNumber: 1, digits: 4, separator: '-', includeDepartmentCode: true, appliesTo: 'Full-time, Part-time', scope: 'Per company', resetPolicy: 'Never', allowManual: false, lastIssuedNumber: 48, lastIssuedCode: 'MQ-SD-0048', sortOrder: 0 },
  { name: 'Contractors', prefix: 'MQC', suffix: null, startNumber: 1, digits: 3, separator: '-', includeDepartmentCode: false, appliesTo: 'Contract', scope: 'Per company', resetPolicy: 'Never', allowManual: false, lastIssuedNumber: 12, lastIssuedCode: 'MQC-012', sortOrder: 1 },
  { name: 'Interns', prefix: 'MQI', suffix: null, startNumber: 1, digits: 3, separator: '-', includeDepartmentCode: false, appliesTo: 'Intern', scope: 'Per company', resetPolicy: 'Never', allowManual: false, lastIssuedNumber: 7, lastIssuedCode: 'MQI-007', sortOrder: 2 },
];

export async function GET(request: NextRequest) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });

    const db = await getDb(request);
    await withSchemaSync(() => Promise.resolve());
    const tenantId = (decoded.tenantId as string) || 'shared';

    // ── Settings sections (merged with defaults) ──
    const rows = await db.employeeModuleSetting.findMany({ where: { tenantId } }).catch(() => []);
    const stored = new Map<string, unknown>();
    for (const r of rows) {
      try { stored.set(r.section, JSON.parse(r.value)); } catch { /* skip bad JSON */ }
    }
    const sections: Record<string, unknown> = {};
    for (const key of SECTION_KEYS) {
      sections[key] = mergeSection(SECTION_DEFAULTS[key as SectionKey], stored.get(key));
    }
    // BUG_353: normalise stored invite sections — legacy labels map to the
    // redesigned wizard's section names so the chips and the onboarding
    // portal always show the current list.
    const inviteSec = sections.invite as { sections?: unknown } | undefined;
    if (inviteSec) {
      sections.invite = { ...inviteSec, sections: normalizeInviteSections(inviteSec.sections) };
    }
    // BUG_349/350/351: legacy stored values that are no longer offered snap
    // back to the supported options on read (Mobile Number username,
    // guessable Name+DOB password, SMS/WhatsApp/Print-slip channels).
    const creds = sections.login_credentials as Record<string, unknown> | undefined;
    if (creds) {
      const fixed: Record<string, unknown> = { ...creds };
      if (fixed.usernameFormat === 'Mobile Number') fixed.usernameFormat = 'Employee Code';
      if (fixed.initialPassword === 'Pattern (Name + DOB)') fixed.initialPassword = 'Auto-generate random';
      if (Array.isArray(fixed.channels)) {
        fixed.channels = ['Email'];
      } else {
        fixed.channels = ['Email'];
      }
      sections.login_credentials = fixed;
    }
    // Document Requirements — `slots` is stored as a whole array, so a built-in
    // slot shipped AFTER the tenant saved the list (e.g. Voter ID) is appended
    // on read; HR then decides to keep, deactivate or make it optional.
    const docReq = sections.document_requirements as { slots?: unknown } | undefined;
    if (docReq) {
      const storedSlots = Array.isArray(docReq.slots) ? (docReq.slots as Array<{ key?: unknown }>) : [];
      const storedKeys = new Set(storedSlots.map((s) => String(s?.key ?? '')));
      const newBuiltins = (SECTION_DEFAULTS.document_requirements as { slots: Array<{ key: string }> }).slots.filter((s) => !storedKeys.has(s.key));
      sections.document_requirements = { ...docReq, slots: [...storedSlots, ...newBuiltins] };
    }

    // ── ID series (seed on first read) ──
    let series = await db.employeeCodeSeries.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }).catch(() => []);
    if (!series.length) {
      for (const s of SEED_SERIES) {
        await db.employeeCodeSeries.create({ data: { ...s, tenantId } }).catch(() => null);
      }
      series = await db.employeeCodeSeries.findMany({
        where: { tenantId },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }).catch(() => []);
    }

    // ── Custom fields (global scope) ──
    const customFields = await db.employeeCustomField.findMany({
      where: { scope: 'global' },
      orderBy: [{ displayOrder: 'asc' }, { label: 'asc' }],
    }).catch(() => []);

    // ── Departments (name + code → employee-code dept preview) ──
    const departments = await db.department.findMany({
      where: { status: 'active' },
      select: { id: true, name: true, code: true },
      orderBy: { name: 'asc' },
    }).catch(() => []);

    // ── Companies (Map Company table) ──
    const companiesRaw = await db.company.findMany({
      select: {
        id: true, name: true, code: true, status: true,
        _count: { select: { branches: true } },
      },
      orderBy: { name: 'asc' },
    }).catch(() => []);

    // Employee head-count per company. Employee.companyId is a scalar
    // FK (no declared back-relation on Company), so count via groupBy
    // and merge into each company row as _count.employees for the UI.
    const empCounts = await db.employee.groupBy({
      by: ['companyId'],
      _count: { _all: true },
    }).catch(() => [] as { companyId: string | null; _count: { _all: number } }[]);
    const empByCompany = new Map<string, number>(
      empCounts.filter(e => !!e.companyId).map(e => [e.companyId as string, e._count._all])
    );
    const companies = companiesRaw.map(c => ({
      ...c,
      _count: { ...c._count, employees: empByCompany.get(c.id) || 0 },
    }));

    return NextResponse.json({
      sections,
      series,
      customFields,
      departments,
      companies,
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('GET /api/employee-module/config error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });

    if (!ADMIN_ROLES.includes(decoded.role as string)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }

    const db = await getDb(request);
    await withSchemaSync(() => Promise.resolve());
    const tenantId = (decoded.tenantId as string) || 'shared';
    const userId = (decoded.userId as string) || null;

    const body = await request.json();
    const updates: Array<{ section: string; value: unknown }> = Array.isArray(body?.sections)
      ? body.sections
      : body?.section
        ? [{ section: body.section, value: body.value }]
        : [];
    if (!updates.length) {
      return NextResponse.json({ error: 'Missing required fields: section, value' }, { status: 400, headers: corsHeaders() });
    }

    for (const { section, value } of updates) {
      if (!SECTION_KEYS.includes(section as SectionKey)) {
        return NextResponse.json({ error: `Unknown section: ${section}` }, { status: 400, headers: corsHeaders() });
      }
      // Shape guard: every section payload must be a JSON object/structure,
      // not a scalar — protects the stored rules from malformed saves.
      if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
        return NextResponse.json({ error: `Section "${section}" must be saved as an object` }, { status: 400, headers: corsHeaders() });
      }

      // BUG_437 — saving the code format changes the tenant's "Default" series
      // prefix. Validate BEFORE anything is persisted so the format panel and
      // the series table can never end up overlapping another active series
      // (same/nested prefix + overlapping Applies To scope).
      if (section === 'employee_code') {
        const c = value as { prefix?: string; sep?: string };
        const defaultRow = await db.employeeCodeSeries.findFirst({ where: { tenantId, name: 'Default' } });
        if (defaultRow) {
          const candidate: SeriesOverlapRow = {
            id: defaultRow.id,
            name: 'Default',
            prefix: String(c?.prefix ?? defaultRow.prefix ?? '').toUpperCase().trim().slice(0, 6),
            appliesTo: (defaultRow.appliesTo as string | null) || 'All employees',
            isActive: defaultRow.isActive !== false,
          };
          const others = (await db.employeeCodeSeries.findMany({ where: { tenantId, id: { not: defaultRow.id } } }).catch(() => [])) as SeriesOverlapRow[];
          const overlap = findSeriesOverlap(others, candidate, defaultRow.id);
          if (overlap) {
            return NextResponse.json({ error: `Company Prefix "${candidate.prefix}" cannot be saved: ${seriesOverlapMessage(candidate, overlap)}` }, { status: 400, headers: corsHeaders() });
          }
        }
      }

      const payload = JSON.stringify(value ?? null);
      await db.employeeModuleSetting.upsert({
        where: { tenantId_section: { tenantId, section } },
        create: { tenantId, section, value: payload, updatedById: userId },
        update: { value: payload, updatedById: userId },
      });

      // Saving the code format keeps the tenant's primary ("Default") series in sync.
      if (section === 'employee_code') {
        const c = value as { prefix?: string; sep?: string; digits?: number; suffix?: string; incDept?: boolean; start?: string; manual?: boolean; scope?: string; reset?: string };
        const startNumber = Math.max(1, parseInt(String(c?.start || '1'), 10) || 1);
        const existing = await db.employeeCodeSeries.findFirst({ where: { tenantId, name: 'Default' } });
        if (existing) {
          await db.employeeCodeSeries.update({
            where: { id: existing.id },
            data: {
              prefix: c?.prefix ?? existing.prefix,
              separator: c?.sep ?? existing.separator,
              digits: c?.digits ?? existing.digits,
              suffix: c?.suffix || null,
              includeDepartmentCode: c?.incDept ?? existing.includeDepartmentCode,
              startNumber,
              allowManual: c?.manual ?? existing.allowManual,
              scope: c?.scope ?? existing.scope,
              resetPolicy: c?.reset ?? existing.resetPolicy,
            },
          }).catch(() => null);
        }
      }
    }

    // Audit log (best-effort)
    await db.auditLog.create({
      data: {
        userId: (decoded.userId as string) || 'unknown',
        action: 'update',
        module: 'EmployeeModuleSettings',
        details: `Employee module settings updated: ${updates.map(u => u.section).join(', ')}`,
      },
    }).catch(() => null);

    // Rules are enforced from these rows — drop the cached copy immediately.
    bustEmpRulesCache(tenantId);

    return NextResponse.json({ success: true, sections: updates.map(u => u.section) }, { headers: corsHeaders() });
  } catch (error) {
    console.error('PUT /api/employee-module/config error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
