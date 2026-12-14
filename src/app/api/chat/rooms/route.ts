import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const employeeId = searchParams.get("employeeId");
  if (!employeeId) {
    return NextResponse.json({ error: "employeeId is required" }, { status: 400 });
  }

  const memberships = await db.chatRoomMember.findMany({
    where: { employeeId },
    select: { roomId: true },
  });
  const roomIds = memberships.map((m) => m.roomId);

  const rooms = await db.chatRoom.findMany({
    where: { id: { in: roomIds } },
    include: {
      members: {
        include: {
          employee: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              avatar: true,
              title: true,
              department: true,
              lastSeenAt: true,
            },
          },
        },
      },
      messages: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          id: true,
          body: true,
          attachments: true,
          senderId: true,
          createdAt: true,
          isDeleted: true,
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  const result = rooms.map((r) => {
    const others = r.members
      .filter((m) => m.employee.id !== employeeId)
      .map((m) => m.employee);
    const last = r.messages[0];
    return {
      id: r.id,
      type: r.type,
      name: r.name,
      members: r.members.map((m) => m.employee),
      others,
      lastMessage: last
        ? {
            id: last.id,
            body: last.isDeleted ? "This message was deleted" : last.body,
            attachments: last.attachments,
            senderId: last.senderId,
            createdAt: last.createdAt,
            isDeleted: last.isDeleted,
          }
        : null,
    };
  });

  return NextResponse.json({ rooms: result });
}
