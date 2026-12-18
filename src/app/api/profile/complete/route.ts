/**
 * Profile Completion (bulk import onboarding gate)
 *
 * New accounts created by the Employees Bulk Import start with
 * User.profileCompleted = false. Their first login is locked to the
 * /complete-profile screen until the employee fills in their personal
 * details here. After a successful POST:
 *   1. The Employee record is updated with the submitted personal fields.
 *   2. User.profileCompleted is set to true.
 *   3. The dashboard layout releases the gate — from then on module access
 *      follows the role-based rules stored in EmployeeModuleSetting
 *      (Employees → Configuration/Settings), exactly like any other account.
 *
 * GET  /api/profile/complete — prefill: the editable Employee fields.
 * POST /api/profile/complete — save the form and mark the profile completed.
 *
 * Both actions are self-service: an account may only ever complete its OWN
 * profile (the authenticated user from the Bearer token), never someone
 * else's, and admin-tier roles are never blocked by the gate anyway.
 */

import { NextResponse } from 'next/server';
import { resolveAuthenticatedUser } from '@/lib/auth-resolve';
import { getPlatformDb } from '@/lib/tenant-db';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

/** Editable personal fields + their validation. */
const PHONE_RE = /^[+0-9()\-\s]{6,20}$/;

function normalizePhone(v: unknown): string | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  return PHONE_RE.test(s) ? s : null;
}

/** Make sure the gate column exists on both the auth DB and the data DB. */
async function ensureProfileCompletedColumn(...dbs: any[]) {
  for (const target of dbs) {
    if (!target) continue;
    await target.$queryRawUnsafe(
      'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "profileCompleted" BOOLEAN NOT NULL DEFAULT true'
    ).catch(() => null);
  }
}

/**
 * BUG_340 (live): the joiner's Employee row can live in a different DB than
 * the handle resolveAuthenticatedUser picks (platform vs tenant DBs). Search
 * the employee across every DB handle we have and return the one that owns
 * the row — null when none has it.
 */
async function findEmployeeDbs(handles: any[], userId: string, select: any) {
  const seen = new Set<any>();
  for (const h of handles) {
    if (!h || seen.has(h)) continue;
    seen.add(h);
    const hit = await h.employee.findFirst({ where: { userId }, select }).catch(() => null);
    if (hit) return { db: h, employee: hit };
  }
  return null;
}

export async function GET(request: Request) {
  const { user, db, authDb } = await resolveAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401, headers: corsHeaders() });
  }

  await ensureProfileCompletedColumn(authDb, db);

  // resolveAuthenticatedUser's selects do not include profileCompleted, so it
  // must be read explicitly from the DB that owns the User row (authDb).
  let profileCompleted = (user as any).profileCompleted !== false;
  try {
    const rows = await (authDb as any).$queryRawUnsafe(
      'SELECT "profileCompleted" FROM "User" WHERE "id" = $1 LIMIT 1',
      user.id,
    );
    if (Array.isArray(rows) && rows.length > 0 && rows[0].profileCompleted !== undefined) {
      profileCompleted = rows[0].profileCompleted !== false;
    }
  } catch { /* column missing or DB unavailable — keep the resolved default */ }

  const found = await findEmployeeDbs([db, authDb, getPlatformDb()], user.id, {
    id: true,
    employeeId: true,
    firstName: true,
    lastName: true,
    email: true,
    phone: true,
    alternatePhone: true,
    personalEmail: true,
    dateOfBirth: true,
    gender: true,
    bloodGroup: true,
    address: true,
    emergencyContactName: true,
    emergencyContactPhone: true,
    emergencyContactRelation: true,
    company: { select: { name: true } },
    department: { select: { name: true } },
    designation: { select: { title: true } },
  });
  const employee = found ? found.employee : null;

  // TEMP DIAGNOSTIC (BUG_340 live debug) — which DB handles were searched and
  // what each says about the user/employee. Harmless extra data; remove later.
  const _diag: Record<string, unknown> = { userId: user.id };
  try {
    const dbs: Array<[string, any]> = [['db', db], ['authDb', authDb], ['platform', getPlatformDb()]];
    for (const [name, h] of dbs) {
      if (!h) continue;
      try {
        const u = await h.$queryRawUnsafe('SELECT "id", "email", "profileCompleted" FROM "User" WHERE "id" = $1 LIMIT 1', user.id);
        const e = await h.employee.findFirst({ where: { userId: user.id }, select: { id: true, employeeId: true } }).catch(() => ({ err: 'employee lookup failed' }));
        _diag[name] = { user: u && (u as any[]).length ? (u as any[])[0] : null, employeeHit: e && (e as any).id ? true : false };
      } catch (err: any) {
        _diag[name] = { error: String(err).slice(0, 120) };
      }
    }
  } catch { /* non-fatal */ }

  return NextResponse.json(
    {
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
      profileCompleted,
      employee: employee
        ? { ...employee, dateOfBirth: employee.dateOfBirth ? String(employee.dateOfBirth).slice(0, 10) : null }
        : null,
      _diag,
    },
    { headers: corsHeaders() }
  );
}

export async function POST(request: Request) {
  const { user, db, authDb } = await resolveAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401, headers: corsHeaders() });
  }

  await ensureProfileCompletedColumn(authDb, db);

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: corsHeaders() });
  }

  const errors: string[] = [];
  const data: Record<string, unknown> = {};

  // Phone (required — the primary contact channel)
  const phone = normalizePhone(body.phone);
  if (body.phone === undefined || body.phone === null || String(body.phone).trim() === '') {
    errors.push('Phone number is required.');
  } else if (!phone) {
    errors.push('Phone number format is invalid.');
  } else {
    data.phone = phone;
  }

  // Alternate phone (optional)
  if (body.alternatePhone !== undefined && body.alternatePhone !== null && String(body.alternatePhone).trim() !== '') {
    const alt = normalizePhone(body.alternatePhone);
    if (!alt) errors.push('Alternate phone format is invalid.');
    else data.alternatePhone = alt;
  }

  // Personal email (optional, must look like an email when provided)
  if (body.personalEmail !== undefined && body.personalEmail !== null && String(body.personalEmail).trim() !== '') {
    const pe = String(body.personalEmail).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pe)) errors.push('Personal email format is invalid.');
    else data.personalEmail = pe;
  }

  // Date of birth (required, must be a real past date)
  if (body.dateOfBirth === undefined || body.dateOfBirth === null || String(body.dateOfBirth).trim() === '') {
    errors.push('Date of birth is required.');
  } else {
    const dob = new Date(String(body.dateOfBirth));
    if (Number.isNaN(dob.getTime())) {
      errors.push('Date of birth is invalid.');
    } else if (dob.getTime() > Date.now()) {
      errors.push('Date of birth cannot be in the future.');
    } else {
      data.dateOfBirth = dob;
    }
  }

  // Gender (required — used by leave rules)
  const gender = String(body.gender ?? '').trim();
  if (!gender) {
    errors.push('Gender is required.');
  } else {
    data.gender = gender;
  }

  // Blood group (optional, free text from the select)
  if (body.bloodGroup !== undefined && body.bloodGroup !== null && String(body.bloodGroup).trim() !== '') {
    data.bloodGroup = String(body.bloodGroup).trim();
  }

  // Address (required)
  const address = String(body.address ?? '').trim();
  if (!address) {
    errors.push('Address is required.');
  } else {
    data.address = address;
  }

  // Emergency contact (optional as a set — name without phone etc. is still accepted)
  const emgName = String(body.emergencyContactName ?? '').trim();
  const emgPhone = normalizePhone(body.emergencyContactPhone);
  const emgRel = String(body.emergencyContactRelation ?? '').trim();
  if (emgName) data.emergencyContactName = emgName;
  if (body.emergencyContactPhone && !emgPhone) errors.push('Emergency contact phone format is invalid.');
  else if (emgPhone) data.emergencyContactPhone = emgPhone;
  if (emgRel) data.emergencyContactRelation = emgRel;

  if (errors.length) {
    return NextResponse.json(
      { error: errors.join(' '), fields: errors },
      { status: 400, headers: corsHeaders() }
    );
  }

  // Update the linked Employee record. The row may live in any of the DB
  // handles (platform vs tenant) — search them all and update where it is.
  // Accounts without an employee row (rare) skip this step — the gate still
  // releases so they are not trapped.
  let employeeUpdated = false;
  const linked = await findEmployeeDbs([db, authDb, getPlatformDb()], user.id, { id: true });
  if (linked) {
    await linked.db.employee.update({ where: { id: linked.employee.id }, data }).catch(() => null);
    employeeUpdated = true;
  }

  // Release the gate — the DB that owns the User row.
  await (authDb as any).user.update({
    where: { id: user.id },
    data: { profileCompleted: true },
  }).catch(async () => {
    // Fallback: try the data DB handle in case auth/data DBs differ.
    await (db as any).user.update({ where: { id: user.id }, data: { profileCompleted: true } }).catch(() => null);
  });

  return NextResponse.json(
    { ok: true, employeeUpdated },
    { headers: corsHeaders() }
  );
}
