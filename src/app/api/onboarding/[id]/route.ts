import { NextResponse } from 'next/server';
import { getDb, getPlatformDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

const HR_ROLES_ONBOARD = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'manager'];
const VALID_STATUSES = ['pending', 'in_progress', 'completed', 'skipped', 'blocked', 'waived', 'submitted'];

async function auth(request: Request) {
  const token = getTokenFromHeaders(request);
  if (!token) return { decoded: null, error: 'No token provided' };
  const decoded = await verifyToken(token).catch(() => null);
  if (!decoded) return { decoded: null, error: 'Invalid or expired token' };
  return { decoded, error: null };
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    const { id } = await params;
    const { decoded, error } = await auth(request);
    if (!decoded) return NextResponse.json({ error }, { status: 401, headers: corsHeaders() });

    const task = await db.onboardingTask.findUnique({
      where: { id },
      include: { employee: { select: { id: true, firstName: true, lastName: true, employeeId: true } } },
    });
    if (!task) return NextResponse.json({ error: 'Task not found' }, { status: 404, headers: corsHeaders() });

    // Employees may read their own tasks; staff roles read any task.
    if (!HR_ROLES_ONBOARD.includes(String(decoded.role || ''))) {
      const emp = await db.employee.findFirst({ where: { userId: decoded.userId as string }, select: { id: true } });
      if (!emp || emp.id !== (task as any).employeeId) {
        return NextResponse.json({ error: 'You can only view your own tasks' }, { status: 403, headers: corsHeaders() });
      }
    }
    return NextResponse.json({ task }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Get onboarding task error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    const { id } = await params;
    const { decoded, error } = await auth(request);
    if (!decoded) return NextResponse.json({ error }, { status: 401, headers: corsHeaders() });

    // C-004 fix: only HR/Admin/managers may transition task status from the
    // staff side. Employees can advance their OWN task (start/submit) but
    // never complete/approve/waive others' work.
    const body = await request.json();
    const taskRow = await db.onboardingTask.findUnique({ where: { id }, include: { employee: { select: { id: true, employeeId: true } } } });
    if (!taskRow) return NextResponse.json({ error: 'Task not found' }, { status: 404, headers: corsHeaders() });

    const isManagerial = HR_ROLES_ONBOARD.includes(String(decoded.role || ''));
    let ownEmployeeId: string | null = null;
    if (!isManagerial) {
      const emp = await db.employee.findFirst({ where: { userId: decoded.userId as string }, select: { id: true } });
      ownEmployeeId = emp?.id || null;
      if (!ownEmployeeId || ownEmployeeId !== (taskRow as any).employeeId) {
        return NextResponse.json({ error: 'Only HR/Admin/Managers (or the task owner) can update this task' }, { status: 403, headers: corsHeaders() });
      }
      // Owner-side allowed transitions: start + submit own work only.
      const ownerAllowed = ['in_progress', 'submitted'];
      if (body.status && !ownerAllowed.includes(body.status)) {
        return NextResponse.json({ error: `Task owners may only start or submit their own task (${ownerAllowed.join(', ')}). Completion/approval is an HR/manager action.` }, { status: 403, headers: corsHeaders() });
      }
    }

    const data: Record<string, unknown> = {};
    if (body.status) {
      if (!VALID_STATUSES.includes(body.status)) {
        return NextResponse.json({ error: `Invalid status. Must be one of: ${VALID_STATUSES.join(', ')}` }, { status: 400, headers: corsHeaders() });
      }
      data.status = body.status;
      if (body.status === 'completed') data.completedDate = new Date();
      if (body.status === 'submitted') data.submittedAt = new Date();
    }
    if (body.evidenceNote !== undefined) data.evidenceNote = String(body.evidenceNote).slice(0, 1000);

    const task = await db.onboardingTask.update({
      where: { id },
      data,
      include: { employee: { select: { firstName: true, lastName: true, employeeId: true } } },
    });

    return NextResponse.json({ task }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Update onboarding task error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    const { id } = await params;
    const { decoded, error } = await auth(request);
    if (!decoded) return NextResponse.json({ error }, { status: 401, headers: corsHeaders() });

    // C-004 fix: Only HR/Admin/managers can fully edit onboarding tasks
    const HR_ROLES_EDIT = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'manager'];
    if (!HR_ROLES_EDIT.includes((decoded.role as string) || '')) {
      return NextResponse.json({ error: 'Only HR/Admin/Managers can update onboarding tasks' }, { status: 403, headers: corsHeaders() });
    }

    const body = await request.json();

    // C-005 fix: Validate status transitions
    if (body.status !== undefined) {
      const validStatuses = ['pending', 'in_progress', 'completed', 'skipped', 'blocked', 'waived', 'submitted'];
      if (!validStatuses.includes(body.status)) {
        return NextResponse.json({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` }, { status: 400, headers: corsHeaders() });
      }
    }

    const data: Record<string, unknown> = {};
    if (body.task !== undefined) data.task = body.task;
    if (body.category !== undefined) data.category = body.category;
    if (body.status !== undefined) {
      data.status = body.status;
      // C-005 fix: Only set completedDate when transitioning TO completed, clear it when leaving
      if (body.status === 'completed') data.completedDate = new Date();
      else data.completedDate = null;
    }
    if (body.dueDate !== undefined) data.dueDate = body.dueDate ? new Date(body.dueDate) : null;
    if (body.notes !== undefined) data.notes = body.notes;
    // Role alignment + reminder fields
    if (body.priority !== undefined) data.priority = ['low', 'medium', 'high'].includes(body.priority) ? body.priority : 'medium';
    if (body.kra !== undefined) data.kra = body.kra || null;
    if (body.trainingModule !== undefined) data.trainingModule = body.trainingModule || null;
    if (body.mentorEmployeeId !== undefined) data.mentorEmployeeId = body.mentorEmployeeId || null;
    if (body.remindersEnabled !== undefined) data.remindersEnabled = Boolean(body.remindersEnabled);
    if (body.ownerRole !== undefined) data.ownerRole = body.ownerRole || null;
    if (body.evidenceNote !== undefined) data.evidenceNote = String(body.evidenceNote).slice(0, 1000);
    // Waiver fields — reason + actor recorded for audit (PB-39 / OB-40)
    if (body.waivedReason !== undefined) data.waivedReason = String(body.waivedReason).slice(0, 500);
    if (body.waivedByName !== undefined) data.waivedByName = String(body.waivedByName).slice(0, 200);
    if (body.status === 'waived') {
      if (!body.waivedReason || String(body.waivedReason).trim().length < 5) {
        return NextResponse.json({ error: 'A meaningful waiver reason (min 5 chars) is required' }, { status: 400, headers: corsHeaders() });
      }
      data.waivedById = decoded.userId as string;
      data.waivedAt = new Date();
    }

    const task = await db.onboardingTask.update({
      where: { id },
      data,
      include: { employee: { select: { firstName: true, lastName: true, employeeId: true } } },
    });

    return NextResponse.json({ task }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Update onboarding task error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    const { id } = await params;
    const { decoded, error } = await auth(request);
    if (!decoded) return NextResponse.json({ error }, { status: 401, headers: corsHeaders() });

    // Check if user is admin
    const user = await db.user.findUnique({ where: { id: decoded.userId as string } });
    if (!user || !['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(user.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }

    await db.onboardingTask.delete({ where: { id } });

    return NextResponse.json({ success: true }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Delete onboarding task error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
