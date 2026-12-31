import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { canAccessEmployeeSettings, canEditEmployeeRecords } from '@/lib/roleAccess';
import { toUserFacingEmailError } from '@/lib/email-failure';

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

/**
 * HRMS_BUG_621 / 622 / 623 / 630 — data backend for the Employee Dashboard
 * widgets.
 *
 * GET /api/employees/dashboard
 *   - counts         : headcount over EVERY employee row (the client list is
 *                      capped at 100 rows, so the Overview numbers were wrong
 *                      once the company passed 100 people — BUG_630).
 *   - birthdays      : employees whose date-of-birth DAY+MONTH falls within the
 *                      next 30 days (queried from employees.dateOfBirth, never
 *                      by year — BUG_622).
 *   - anniversaries  : next work anniversary from employees.dateOfJoining with
 *                      the completed years and the exact date (BUG_622).
 *   - probation      : employees on probation whose probation end (DOJ + the
 *                      default probation months) is due within the window or
 *                      already overdue (BUG_621 — "Coming up" used to list
 *                      every probation employee, even ones not due yet).
 *
 * POST /api/employees/dashboard { action: 'remind-profile' }
 *   HRMS_BUG_623 — "Remind employees" in the Profile health widget. Creates an
 *   in-app Notification row for every employee with an incomplete required
 *   profile section, attempts a completion-reminder email (honest delivery
 *   result), and writes an audit row logging date, count and failures. The old
 *   button only fired a client-side toast — nobody received anything.
 */

const DAY_MS = 86400000;
/** "Coming up" window (days) — birthdays / anniversaries / probation ends. */
const WINDOW_DAYS = 30;
/** Default probation length used when no explicit end date is stored. */
const PROBATION_MONTHS = 6;

type EmpRow = {
  id: string;
  employeeId: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  personalEmail: string | null;
  userId: string | null;
  phone: string | null;
  gender: string | null;
  maritalStatus: string | null;
  address: string | null;
  departmentId: string | null;
  designationId: string | null;
  employeeType: string | null;
  bankName: string | null;
  bankAccountNo: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  status: string | null;
  employeeStatus: string | null;
  dateOfJoining: Date | null;
  dateOfBirth: Date | null;
  department?: { name: string | null } | null;
  designation?: { title: string | null } | null;
  branch?: { name: string | null } | null;
};

const SELECT = {
  id: true,
  employeeId: true,
  firstName: true,
  lastName: true,
  email: true,
  personalEmail: true,
  userId: true,
  phone: true,
  gender: true,
  maritalStatus: true,
  address: true,
  departmentId: true,
  designationId: true,
  employeeType: true,
  bankName: true,
  bankAccountNo: true,
  emergencyContactName: true,
  emergencyContactPhone: true,
  status: true,
  employeeStatus: true,
  dateOfJoining: true,
  dateOfBirth: true,
  department: { select: { name: true } },
  designation: { select: { title: true } },
  branch: { select: { name: true } },
} as const;

const fullName = (e: { firstName?: string | null; lastName?: string | null; employeeId?: string | null; id?: string }): string =>
  `${e.firstName || ''} ${e.lastName || ''}`.trim() || e.employeeId || e.id || '—';

/** Display status shared with the dashboard client (mapEmployee). */
function displayStatus(e: { status?: string | null; employeeStatus?: string | null }): string {
  const raw = String(e.status || 'active').toLowerCase();
  const emp = String(e.employeeStatus || '').toLowerCase();
  if (['terminated', 'resigned', 'inactive'].includes(raw)) return 'Inactive';
  if (emp === 'probation') return 'Probation';
  if (emp.includes('notice') || raw === 'notice' || raw === 'on_leave') return 'Notice';
  return 'Active';
}

const REQUIRED_SECTION_NAMES = ['Overview', 'Personal', 'Address', 'Employment', 'Bank', 'Emergency'];

function requiredMissing(e: EmpRow): string[] {
  // Indices 0..5 = the required DNA sections that remain after Health /
  // Statutory were removed from onboarding (BUG_377/439). Mirrors the client
  // computeDNA required half exactly.
  const filled = [
    !!(e.firstName && e.lastName && (e.email || e.employeeId)), // 0 Overview
    !!(e.gender || e.maritalStatus || e.phone),                 // 1 Personal
    !!(e.address),                                              // 2 Address
    !!(e.departmentId && e.designationId && e.employeeType),    // 3 Employment
    !!(e.bankName || e.bankAccountNo),                          // 4 Bank
    !!(e.emergencyContactName || e.emergencyContactPhone),      // 5 Emergency
  ];
  return filled.map((ok, i) => (ok ? '' : REQUIRED_SECTION_NAMES[i])).filter(Boolean);
}

/** Next occurrence of a month/day (1-based), from `now`. days 0 = today. */
function nextOccurrence(month: number, day: number, now: Date): { next: Date; days: number } {
  const y = now.getFullYear();
  let next = new Date(y, month - 1, day);
  const startOfToday = new Date(y, now.getMonth(), now.getDate());
  if (next.getTime() < startOfToday.getTime()) {
    next = new Date(y + 1, month - 1, day);
  }
  const days = Math.round((next.getTime() - startOfToday.getTime()) / DAY_MS);
  return { next, days };
}

function fmtDate(d: Date): string {
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

export async function GET(request: Request) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const db = await getDb(request);
    const employees = (await db.employee.findMany({ select: SELECT }).catch(() => [])) as EmpRow[];
    const now = new Date();

    const activeEmployees = employees.filter((e) => displayStatus(e) !== 'Inactive');
    const counts = {
      total: employees.length,
      active: activeEmployees.length,
      probation: activeEmployees.filter((e) => displayStatus(e) === 'Probation').length,
      notice: activeEmployees.filter((e) => displayStatus(e) === 'Notice').length,
      exited: employees.length - activeEmployees.length,
      incompleteProfiles: employees.filter((e) => displayStatus(e) !== 'Inactive' && requiredMissing(e).length > 0).length,
    };

    // ─── Birthdays (BUG_622): day+month of dateOfBirth within the window ───
    const birthdays = activeEmployees
      .filter((e) => e.dateOfBirth)
      .map((e) => {
        const dob = new Date(e.dateOfBirth as Date);
        const { next, days } = nextOccurrence(dob.getMonth() + 1, dob.getDate(), now);
        return {
          id: e.id,
          name: fullName(e),
          employeeId: e.employeeId || null,
          date: fmtDate(next),
          daysUntil: days,
          turning: next.getFullYear() - dob.getFullYear(),
          dept: e.department?.name || '—',
          designation: e.designation?.title || '—',
          branch: e.branch?.name || '—',
        };
      })
      .filter((b) => b.daysUntil <= WINDOW_DAYS)
      .sort((a, b) => a.daysUntil - b.daysUntil);

    // ─── Work anniversaries (BUG_622): next anniversary of dateOfJoining ───
    const anniversaries = activeEmployees
      .filter((e) => e.dateOfJoining)
      .map((e) => {
        const doj = new Date(e.dateOfJoining as Date);
        const { next, days } = nextOccurrence(doj.getMonth() + 1, doj.getDate(), now);
        return {
          id: e.id,
          name: fullName(e),
          employeeId: e.employeeId || null,
          date: fmtDate(next),
          daysUntil: days,
          years: next.getFullYear() - doj.getFullYear(),
          joinedOn: fmtDate(doj),
          dept: e.department?.name || '—',
          designation: e.designation?.title || '—',
          branch: e.branch?.name || '—',
        };
      })
      .filter((a) => a.daysUntil <= WINDOW_DAYS && a.years >= 1)
      .sort((a, b) => a.daysUntil - b.daysUntil);

    // ─── Probation endings (BUG_621): only ones due within the window ───
    const probation = activeEmployees
      .filter((e) => String(e.employeeStatus || '').toLowerCase() === 'probation' && e.dateOfJoining)
      .map((e) => {
        const doj = new Date(e.dateOfJoining as Date);
        const end = new Date(doj);
        end.setMonth(end.getMonth() + PROBATION_MONTHS);
        const daysLeft = Math.round((end.getTime() - now.getTime()) / DAY_MS);
        return {
          id: e.id,
          name: fullName(e),
          employeeId: e.employeeId || null,
          end: fmtDate(end),
          daysLeft,
          overdue: daysLeft < 0,
          dept: e.department?.name || '—',
          designation: e.designation?.title || '—',
        };
      })
      .filter((p) => p.daysLeft <= WINDOW_DAYS)
      .sort((a, b) => a.daysLeft - b.daysLeft);

    return NextResponse.json(
      { counts, birthdays, anniversaries, probation, windowDays: WINDOW_DAYS, generatedAt: now.toISOString() },
      { headers: corsHeaders() },
    );
  } catch (error) {
    console.error('[EmployeeDashboard GET] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/** POST { action: 'remind-profile' } — HRMS_BUG_623 profile-completion reminders. */
export async function POST(request: Request) {
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const jwtRole = String(decoded.role || 'employee');
    if (!canAccessEmployeeSettings(jwtRole) && !canEditEmployeeRecords(jwtRole)) {
      return NextResponse.json({ error: 'You do not have permission to send profile reminders' }, { status: 403, headers: corsHeaders() });
    }

    const body = await request.json().catch(() => ({}));
    const action = String((body as { action?: string }).action || 'remind-profile');
    if (action !== 'remind-profile') {
      return NextResponse.json({ error: 'Unknown action' }, { status: 400, headers: corsHeaders() });
    }

    const db = await getDb(request);
    const employees = (await db.employee.findMany({ select: SELECT }).catch(() => [])) as EmpRow[];

    // Only current (non-exited) employees with at least one missing required section
    const targets = employees.filter((e) => displayStatus(e) !== 'Inactive' && requiredMissing(e).length > 0);

    let notifTenantId = '';
    try {
      const t = await db.tenant.findFirst({ select: { id: true } }).catch(() => null);
      notifTenantId = t?.id || '';
    } catch { /* best effort */ }

    const origin = new URL(request.url).origin;
    let notified = 0;
    let emailSent = 0;
    let emailFailed = 0;
    let skipped = 0;
    const failures: string[] = [];

    for (const emp of targets) {
      const name = fullName(emp);
      const missing = requiredMissing(emp).join(', ');
      const recipient = (emp.email || emp.personalEmail || '').trim();
      const profileUrl = `${origin}/my-profile`;

      // 1) In-app notification (visible in the bell) — needs a login account
      if (emp.userId && notifTenantId) {
        try {
          await db.notification.create({
            data: {
              tenantId: notifTenantId,
              userId: emp.userId,
              title: 'Please complete your employee profile',
              message: `Your profile is missing these required sections: ${missing}. Open My Profile to complete them.`,
              type: 'info',
              category: 'system',
              link: '/my-profile',
              isRead: false,
              isEmailSent: false,
            },
          });
          notified += 1;
        } catch (nErr) {
          console.warn(`[EmployeeDashboard POST] notification failed for ${name}:`, nErr instanceof Error ? nErr.message : nErr);
        }
      }

      // 2) Email — honest delivery result (provider misconfiguration counts as failed)
      if (recipient) {
        try {
          const { sendEmail } = await import('@/lib/email');
          const result = await sendEmail({
            to: recipient,
            subject: 'Action needed — complete your employee profile',
            html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0f172a">
              <p>Hi ${emp.firstName || name},</p>
              <p>Your employee profile is missing some required sections: <b>${missing}</b>.</p>
              <p>Please complete them here: <a href="${profileUrl}">${profileUrl}</a></p>
              <p>— HR team</p>
            </div>`,
          });
          const sandboxFallback = Boolean(result.usedFallbackFrom);
          if (result.success && !sandboxFallback) {
            emailSent += 1;
          } else {
            emailFailed += 1;
            const raw = result.error || (sandboxFallback ? result.sandboxWarning : '') || 'Email service failed to deliver';
            failures.push(`${name}: ${toUserFacingEmailError(raw).message}`);
          }
        } catch (mErr) {
          emailFailed += 1;
          failures.push(`${name}: ${mErr instanceof Error ? mErr.message : 'Email failed'}`);
        }
      } else if (!emp.userId) {
        skipped += 1; // no login account AND no address on file — nothing could be delivered
      }
    }

    // 3) Audit the reminder run — date, count, failed (BUG_623 expected result)
    await db.auditLog
      .create({
        data: {
          userId: String(decoded.userId || ''),
          action: 'PROFILE_REMINDER_SENT',
          module: 'employees',
          details: `Profile completion reminder run at ${new Date().toISOString()} — ${targets.length} employee(s) with incomplete profiles; ${notified} in-app notification(s) sent, ${emailSent} email(s) delivered, ${emailFailed} failed${skipped ? `, ${skipped} skipped (no address / account)` : ''}`,
        },
      })
      .catch(() => null);

    return NextResponse.json(
      {
        ok: true,
        total: targets.length,
        notified,
        emailSent,
        emailFailed,
        skipped,
        failures: failures.slice(0, 5),
      },
      { headers: corsHeaders() },
    );
  } catch (error) {
    console.error('[EmployeeDashboard POST] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
