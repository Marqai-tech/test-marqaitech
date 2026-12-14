import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const employees = await db.employee.findMany({
    orderBy: [{ firstName: "asc" }],
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      avatar: true,
      title: true,
      department: true,
      role: true,
      lastSeenAt: true,
    },
  });
  return NextResponse.json({ employees });
}
