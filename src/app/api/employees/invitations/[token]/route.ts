import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { validateInvitationToken, acceptInvitation, transitionLifecycle } from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';

// §4.4 / §5.1 — Public endpoint: validate an invitation token (no auth required)
// Called by the onboarding portal landing page to check if the token is valid
// before showing the profile-completion form.
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params;
    if (!token) {
      return NextResponse.json({ error: 'Missing token' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const { employeeId, invitationId } = await validateInvitationToken(db, token);

    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: {
        id: true,
        employeeId: true,
        firstName: true,
        lastName: true,
        email: true,
        personalEmail: true,
        // Designation's display column is `title` (not `name`) — the invalid
        // select made Prisma reject the whole query, so the token lookup
        // answered 400 for every valid invitation link.
        department: { select: { name: true } },
        designation: { select: { title: true } },
        lifecycleStatus: true,
      },
    });

    if (!employee) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404 });
    }

    return NextResponse.json({
      valid: true,
      invitationId,
      employee: {
        id: employee.id,
        employeeId: employee.employeeId,
        firstName: employee.firstName,
        lastName: employee.lastName,
        email: employee.email,
        personalEmail: employee.personalEmail,
        department: employee.department?.name || null,
        designation: employee.designation?.title || null,
        lifecycleStatus: employee.lifecycleStatus || 'pending_joining',
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ valid: false, error: msg }, { status: 400 });
  }
}

// §5.1 — Public endpoint: accept the invitation (called after the employee
// completes account setup via the onboarding portal).  Transitions the
// employee to profile_in_progress.
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params;
    const body = await request.json().catch(() => ({}));
    const { accept } = body as { accept?: boolean };

    if (!accept) {
      return NextResponse.json({ error: 'Missing accept=true in body' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const { employeeId, invitationId } = await validateInvitationToken(db, token);

    await acceptInvitation(db, invitationId);

    // Transition employee from invitation_sent → profile_in_progress
    try {
      await transitionLifecycle(db, employeeId, 'profile_in_progress', {
        reason: 'Employee accepted onboarding invitation',
      });
    } catch {
      // Non-fatal — may already be in profile_in_progress
    }

    return NextResponse.json({ ok: true, message: 'Invitation accepted — you can now complete your profile' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
