import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { transitionLifecycle, LIFECYCLE_STATUS_LABELS, LIFECYCLE_STATUS_VALUES, type LifecycleStatus } from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';

// §12 — GET the lifecycle status + history for an employee
export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get('employeeId');
    if (!employeeId) {
      return NextResponse.json({ error: 'Missing employeeId' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const [employee, history] = await Promise.all([
      db.employee.findUnique({
        where: { id: employeeId },
        select: {
          id: true,
          employeeId: true,
          firstName: true,
          lastName: true,
          lifecycleStatus: true,
          activatedAt: true,
          onboardingCompletedAt: true,
        },
      }),
      db.employeeLifecycleHistory.findMany({
        where: { employeeId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);

    if (!employee) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404 });
    }

    return NextResponse.json({
      employee,
      currentStatus: employee.lifecycleStatus || 'pending_joining',
      currentStatusLabel: LIFECYCLE_STATUS_LABELS[(employee.lifecycleStatus as LifecycleStatus) || 'pending_joining'],
      history,
      allStatuses: LIFECYCLE_STATUS_VALUES.map((s) => ({ value: s, label: LIFECYCLE_STATUS_LABELS[s] })),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[lifecycle GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// §12 — PATCH: manually transition lifecycle (HR override)
export async function PATCH(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!['admin', 'hr_admin', 'hr_head', 'tenant_admin', 'super_admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403 });
    }

    const body = await request.json();
    const { employeeId, toStatus, reason, remarks, actorName } = body as {
      employeeId: string;
      toStatus: LifecycleStatus;
      reason?: string;
      remarks?: string;
      actorName?: string;
    };

    if (!employeeId || !toStatus) {
      return NextResponse.json({ error: 'Missing employeeId or toStatus' }, { status: 400 });
    }
    if (!LIFECYCLE_STATUS_VALUES.includes(toStatus)) {
      return NextResponse.json({ error: 'Invalid toStatus' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    await transitionLifecycle(db, employeeId, toStatus, {
      actorUserId: auth.userId,
      actorName: actorName || auth.email || null,
      reason: reason || null,
      remarks: remarks || null,
    });

    return NextResponse.json({ ok: true, message: `Lifecycle transitioned to ${toStatus}` });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[lifecycle PATCH] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
