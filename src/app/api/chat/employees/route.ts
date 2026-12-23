import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';

/**
 * GET /api/chat/employees — lightweight employee directory for the
 * Teams-style chat sidebar (teams-chat contract). Payload-safe avatar
 * references only; `jobTitle` is mapped from the Designation relation
 * (Employee has no jobTitle column) and `department` from the Department
 * relation — the @-mention popover (Issue 1) shows "department · role"
 * under each candidate's name. Capped at 500 rows — the sidebar is
 * a directory, not a full HR export.
 */
export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
    const employee = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const rows = await db.employee.findMany({
      orderBy: [{ firstName: 'asc' }],
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        avatar: true,
        status: true,
        designation: { select: { title: true } },
        department: { select: { name: true } },
      },
      take: 500,
    });

    const employees = rows.map((e) => {
      const ref = avatarRef(e.avatar, e.id, request.url);
      return {
        id: e.id,
        firstName: e.firstName,
        lastName: e.lastName,
        email: e.email,
        avatar: ref.url,
        photoVersion: ref.version,
        status: e.status,
        jobTitle: e.designation?.title ?? null,
        department: e.department?.name ?? null,
      };
    });

    return NextResponse.json({ viewerId: employee.id, employees });
  } catch (error) {
    console.error('GET chat employees error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
