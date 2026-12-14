import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

// Heartbeat: the signed-in employee pings this to mark themselves online.
export async function POST(req: Request) {
  const body = await req.json();
  const employeeId: string | undefined = body.employeeId;
  if (!employeeId) {
    return NextResponse.json({ error: "employeeId is required" }, { status: 400 });
  }
  const employee = await db.employee.update({
    where: { id: employeeId },
    data: { lastSeenAt: new Date() },
    select: { id: true, lastSeenAt: true },
  });
  return NextResponse.json({ ok: true, employee });
}
