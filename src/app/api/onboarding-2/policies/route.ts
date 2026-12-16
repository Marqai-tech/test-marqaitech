/**
 * /api/onboarding-2/policies — Policy assignments (screen 4).
 *
 * Uses the EXISTING company Policy catalog (source of truth — its category
 * identifies the owning module: leave → Leave module, attendance →
 * Attendance module, everything else → Employee module). No onboarding
 * copies of policy content are created; only the assignment state lives
 * here. Employee acknowledgement reuses the existing PolicyAcknowledgment
 * record (policyId + employeeId + policyVersion).
 *
 * GET   ?employeeId=… → published catalog (source module, version) + this
 *                        employee's assignment states
 * GET   ?mine=1       → EMPLOYEE self-service: the caller's own assigned
 *                        policies with live acknowledgment state (server-
 *                        scoped by User→Employee.userId). Powers the
 *                        "My Onboarding" acknowledgement view.
 *
 * 2026-12-15 (cross-module ack sync): GET also reads the SHARED
 * PolicyAcknowledgment table (the same records employees create in the
 * Employee handbook, Leave and Attendance module flows via
 * /api/policies/acknowledgments). An assignment/policy is reported
 * "acknowledged" as soon as an accepted ack for (policy, employee, version)
 * exists ANYWHERE — so acknowledgements made in the source modules surface
 * here automatically, and vice-versa. No copies, read-time merge only.
 *
 * POST  { employeeId, policyId } → assign + notify the employee
 * PATCH { id, action: 'remind'|'acknowledge', note? }
 *         remind      → HR only; notification to the employee (tracked)
 *         acknowledge → employee self-service OR HR admin_marked; also
 *                       writes the existing PolicyAcknowledgment record
 *
 * Roles: GET — HR (all). POST/remind — HR Admin tier + hrhead.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { getCompanyFilter } from '@/lib/companyScope';
import {
  ensureOnboarding2Schema,
  canViewOnb2Hr,
  canManageOnb2,
  isOnb2HrAdmin,
  onb2EmailHtml,
} from '@/lib/onboarding2';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

type Decoded = { userId?: string; role?: string; tenantId?: string };

const LEAVE_CATEGORIES = ['leave'];
const ATTENDANCE_CATEGORIES = ['attendance'];

function mineHint(request: NextRequest): boolean {
  try { return new URL(request.url).searchParams.get('mine') === '1'; } catch { return false; }
}

function sourceModuleOf(category: string): 'employee' | 'leave' | 'attendance' {
  const c = String(category || '').toLowerCase();
  if (LEAVE_CATEGORIES.includes(c)) return 'leave';
  if (ATTENDANCE_CATEGORIES.includes(c)) return 'attendance';
  return 'employee';
}

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');

    // ── Employee self-service: own assigned policies + live ack state ──
    if (mineHint(request)) {
      await ensureOnboarding2Schema(db);
      const own = await db.employee.findFirst({ where: { userId: String(decoded.userId) }, select: { id: true, firstName: true, lastName: true, employeeId: true } });
      if (!own) return NextResponse.json({ error: 'No employee record is linked to your account' }, { status: 404, headers: CORS });
      const assignments = await db.onboarding2PolicyAssignment.findMany({
        where: { employeeId: own.id },
        orderBy: { createdAt: 'asc' },
        include: { policy: { select: { id: true, title: true, category: true, description: true, version: true, fileUrl: true, fileName: true } } },
      });
      // Live acknowledgment state from the SHARED table (any module).
      const acks = await db.policyAcknowledgment.findMany({
        where: { employeeId: own.id },
        orderBy: { acknowledgedAt: 'desc' },
        select: { policyId: true, policyVersion: true, action: true, method: true, acknowledgedAt: true },
        take: 500,
      });
      const ackByPolicy = new Map<string, { action: string; method: string; at: Date; version: string | null }>();
      for (const a of acks) {
        if (ackByPolicy.has(a.policyId)) continue;
        ackByPolicy.set(a.policyId, { action: a.action || 'accepted', method: a.method, at: a.acknowledgedAt, version: a.policyVersion });
      }
      const items = assignments.map((a) => {
        const ack = ackByPolicy.get(a.policyId) || null;
        const ackAccepted = Boolean(ack && ack.action === 'accepted');
        return {
          id: a.id,
          policyId: a.policyId,
          title: a.policy?.title || '',
          category: a.policy?.category || '',
          description: a.policy?.description || null,
          version: a.policyVersion || a.policy?.version || '1.0',
          sourceModule: a.sourceModule || sourceModuleOf(a.policy?.category || ''),
          fileUrl: a.policy?.fileUrl || null,
          fileName: a.policy?.fileName || null,
          status: a.status,
          effectiveStatus: ackAccepted ? 'acknowledged' : a.status,
          acknowledgedAt: ackAccepted ? (ack as { at: Date }).at : a.acknowledgedAt,
          acknowledgedVia: ackAccepted ? (ack as { method: string }).method : a.acknowledgedVia,
        };
      });
      return NextResponse.json({
        items,
        employee: { id: own.id, employeeId: own.employeeId, name: `${own.firstName} ${own.lastName}`.trim() },
        viewer: { role, selfService: true },
      }, { headers: CORS });
    }

    if (!canViewOnb2Hr(role)) {
      return NextResponse.json({ error: 'Forbidden — HR/Admin access only' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get('employeeId');
    if (!employeeId) return NextResponse.json({ error: 'employeeId is required' }, { status: 400, headers: CORS });

    const companyFilter = await getCompanyFilter(request).catch(() => ({}));
    const [policies, assignments, employee] = await Promise.all([
      db.policy.findMany({
        where: { status: 'active', ...(companyFilter && Object.keys(companyFilter).length ? companyFilter : {}) },
        select: { id: true, title: true, category: true, description: true, version: true, effectiveDate: true, fileUrl: true, fileName: true },
        orderBy: { title: 'asc' },
        take: 200,
      }),
      db.onboarding2PolicyAssignment.findMany({
        where: { employeeId },
        orderBy: { createdAt: 'asc' },
        include: { policy: { select: { id: true, title: true, category: true, version: true } } },
      }),
      db.employee.findUnique({
        where: { id: employeeId },
        select: { id: true, employeeId: true, firstName: true, lastName: true, email: true, userId: true, preboardingCandidateId: true, designation: { select: { title: true } }, department: { select: { name: true } } },
      }),
    ]);
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: CORS });

    // ── Cross-module acknowledgment sync ──
    // The shared PolicyAcknowledgment table is written by EVERY module that
    // lets employees acknowledge policies (Employee handbook, Leave,
    // Attendance, Onboarding 2 itself). Build the latest-accepted-ack map per
    // policyId (version-aware: null version counts as current-version ack).
    const acks = await db.policyAcknowledgment.findMany({
      where: { employeeId },
      orderBy: { acknowledgedAt: 'desc' },
      select: { policyId: true, policyVersion: true, action: true, method: true, acknowledgedAt: true },
      take: 500,
    });
    const policyVersionById = new Map(policies.map((p) => [p.id, p.version]));
    const ackByPolicy = new Map<string, { action: string; method: string; at: Date; version: string | null }>();
    for (const a of acks) {
      if (ackByPolicy.has(a.policyId)) continue; // first (latest) wins
      const currentVersion = policyVersionById.get(a.policyId) || null;
      // An older-version ack does NOT satisfy the current version; a null
      // version is treated as a current-version ack (legacy rows).
      if (a.policyVersion && currentVersion && a.policyVersion !== currentVersion) continue;
      ackByPolicy.set(a.policyId, { action: a.action || 'accepted', method: a.method, at: a.acknowledgedAt, version: a.policyVersion });
    }

    const catalog = policies.map((p) => {
      const ack = ackByPolicy.get(p.id) || null;
      return {
        ...p,
        sourceModule: sourceModuleOf(p.category),
        myAck: ack ? { acknowledged: ack.action === 'accepted', rejected: ack.action === 'rejected', method: ack.method, acknowledgedAt: ack.at, version: ack.version } : null,
      };
    });

    // Effective assignment status = assignment row OR any accepted ack from
    // any module (read-time merge — the assignment row is NOT rewritten).
    const enrichedAssignments = assignments.map((a) => {
      const ack = ackByPolicy.get(a.policyId) || null;
      const ackAccepted = Boolean(ack && ack.action === 'accepted');
      const effectiveStatus = ackAccepted ? 'acknowledged' : a.status;
      return {
        ...a,
        effectiveStatus,
        acknowledgedOutsideOnb2: ackAccepted && a.status !== 'acknowledged',
        ackMethod: ackAccepted ? (ack as { method: string }).method : null,
        ackAt: ackAccepted ? (ack as { at: Date }).at : a.acknowledgedAt,
      };
    });

    return NextResponse.json({
      catalog,
      assignments: enrichedAssignments,
      // Always return the employee payload — the picker on this screen is
      // already scoped to ONBOARDING employees server-side (dashboard
      // ?scope=policies), so every employee that can be selected here is a
      // valid onboarding subject. fromPreboarding tells the UI whether the
      // hire arrived through the Preboarding handoff.
      employee: {
        id: employee.id,
        employeeId: employee.employeeId,
        firstName: employee.firstName,
        lastName: employee.lastName,
        email: employee.email,
        userId: employee.userId,
        preboardingCandidateId: employee.preboardingCandidateId,
        designation: employee.designation,
        department: employee.department,
        name: `${employee.firstName} ${employee.lastName}`.trim(),
        fromPreboarding: Boolean(employee.preboardingCandidateId),
      },
      viewer: { role, canManage: canManageOnb2(role) },
    }, { headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/policies] GET failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}

export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });
    if (!canManageOnb2(String(decoded.role || ''))) {
      return NextResponse.json({ error: 'Forbidden — only HR Admin can assign policies' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    const body = await request.json().catch(() => ({}));
    const employeeId = String(body.employeeId || '');
    const policyId = String(body.policyId || '');
    if (!employeeId || !policyId) return NextResponse.json({ error: 'employeeId and policyId are required' }, { status: 400, headers: CORS });

    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, firstName: true, lastName: true, email: true, userId: true, preboardingCandidateId: true, status: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: CORS });
    if (['terminated', 'resigned'].includes(String(employee.status || ''))) {
      return NextResponse.json({ error: 'Employee is terminated or resigned' }, { status: 409, headers: CORS });
    }

    const policy = await db.policy.findUnique({ where: { id: policyId } });
    if (!policy) return NextResponse.json({ error: 'Policy not found' }, { status: 404, headers: CORS });
    if (policy.status !== 'active') return NextResponse.json({ error: 'Only published (active) policies can be assigned' }, { status: 409, headers: CORS });

    const existing = await db.onboarding2PolicyAssignment.findUnique({ where: { employeeId_policyId: { employeeId, policyId } } });
    if (existing) return NextResponse.json({ error: 'This policy is already assigned to this employee', code: 'ALREADY_ASSIGNED' }, { status: 409, headers: CORS });

    const actor = await db.user.findUnique({ where: { id: String(decoded.userId) }, select: { name: true } });
    const sourceModule = sourceModuleOf(policy.category);

    const assignment = await db.onboarding2PolicyAssignment.create({
      data: {
        tenantId: (decoded.tenantId as string) || null,
        employeeId,
        policyId,
        policyVersion: policy.version,
        sourceModule,
        status: 'awaiting_ack',
        assignedByUserId: String(decoded.userId),
        assignedByName: actor?.name || null,
      },
    });

    const empName = `${employee.firstName} ${employee.lastName}`.trim();
    if (employee.userId) {
      await createNotification({
        tenantId: String(decoded.tenantId || ''),
        userId: employee.userId,
        title: `New policy assigned: ${policy.title}`,
        message: `Please read and acknowledge "${policy.title}" (v${policy.version}) in your onboarding policies.`,
        type: 'info',
        category: 'system',
        link: '/onboarding-2/policies',
      }).catch(() => 0);
    }
    if (employee.email) {
      await sendNotificationEmail(db, String(decoded.tenantId || ''), employee.userId ? { id: 'email-only' } : null, employee.email, `Policy assigned · Onboarding 2`, onb2EmailHtml(`A company policy was assigned to you`, `Please review and acknowledge the policy below. It is published in its source module — no separate copy is created.`, [
        ['Policy', policy.title],
        ['Version', policy.version || '1.0'],
        ['Source module', sourceModule === 'leave' ? 'Leave' : sourceModule === 'attendance' ? 'Attendance' : 'Employee'],
        ['New hire', empName],
      ])).catch(() => 0);
    }

    return NextResponse.json({ assignment, message: `Policy assigned. ${empName} has been notified.` }, { status: 201, headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/policies] POST failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}

export async function PATCH(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });
    await ensureOnboarding2Schema(db);

    const body = await request.json().catch(() => ({}));
    const id = String(body.id || '');
    const action = String(body.action || '');
    if (!id || !action) return NextResponse.json({ error: 'id and action are required' }, { status: 400, headers: CORS });

    const assignment = await db.onboarding2PolicyAssignment.findUnique({ where: { id }, include: { policy: true, employee: { select: { id: true, firstName: true, lastName: true, email: true, userId: true } } } });
    if (!assignment) return NextResponse.json({ error: 'Assignment not found' }, { status: 404, headers: CORS });

    const role = String(decoded.role || '');
    const isHrManager = canManageOnb2(role);
    const isHrAdmin = isOnb2HrAdmin(role);

    if (action === 'remind') {
      if (!isHrManager) return NextResponse.json({ error: 'Forbidden — only HR Admin can send reminders' }, { status: 403, headers: CORS });
      const updated = await db.onboarding2PolicyAssignment.update({
        where: { id },
        data: { reminderCount: { increment: 1 }, reminderSentAt: new Date() },
      });
      const emp = assignment.employee;
      const empName = `${emp.firstName} ${emp.lastName}`.trim();
      if (emp.userId) {
        await createNotification({
          tenantId: String(decoded.tenantId || ''),
          userId: emp.userId,
          title: `Reminder: acknowledge "${assignment.policy.title}"`,
          message: `Please read and acknowledge this policy (v${assignment.policyVersion || assignment.policy.version}). Reminder ${updated.reminderCount}.`,
          type: 'warning',
          category: 'system',
          link: '/onboarding-2/policies',
        }).catch(() => 0);
      }
      if (emp.email) {
        await sendNotificationEmail(db, String(decoded.tenantId || ''), emp.userId ? { id: 'email-only' } : null, emp.email, `Policy acknowledgement reminder · Onboarding 2`, onb2EmailHtml(`Reminder: policy acknowledgement needed`, `Please read and acknowledge the policy below.`, [
          ['Policy', assignment.policy.title],
          ['Version', assignment.policyVersion || assignment.policy.version || '1.0'],
          ['Reminder number', String(updated.reminderCount)],
        ])).catch(() => 0);
      }
      return NextResponse.json({ assignment: updated, message: `Reminder sent to ${empName}` }, { headers: CORS });
    }

    if (action === 'acknowledge') {
      // Employee self-service (own assignment) OR HR admin_marked.
      let method: 'self_service' | 'admin_marked' = 'admin_marked';
      let allowed = isHrAdmin;
      if (!allowed) {
        const own = await db.employee.findFirst({ where: { userId: String(decoded.userId) }, select: { id: true } });
        if (own && own.id === assignment.employeeId) { allowed = true; method = 'self_service'; }
      }
      if (!allowed) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: CORS });

      const version = assignment.policyVersion || assignment.policy.version;
      const actor = await db.user.findUnique({ where: { id: String(decoded.userId) }, select: { name: true } });
      // Reuse the existing acknowledgment model (source-of-truth ack record).
      const existingAck = await db.policyAcknowledgment.findFirst({ where: { policyId: assignment.policyId, employeeId: assignment.employeeId, policyVersion: version || null } });
      if (!existingAck) {
        await db.policyAcknowledgment.create({
          data: {
            policyId: assignment.policyId,
            employeeId: assignment.employeeId,
            policyVersion: version || null,
            action: 'accepted',
            method,
            acknowledgedAt: new Date(),
            acknowledgedById: String(decoded.userId),
            comments: body.note ? String(body.note).trim() : null,
          },
        });
      }
      const updated = await db.onboarding2PolicyAssignment.update({
        where: { id },
        data: { status: 'acknowledged', acknowledgedAt: new Date(), acknowledgedVia: method },
      });
      const label = method === 'self_service' ? 'Policy acknowledged' : `Policy acknowledged on behalf of employee (by ${actor?.name || 'HR'})`;
      return NextResponse.json({ assignment: updated, message: label }, { headers: CORS });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400, headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/policies] PATCH failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}
