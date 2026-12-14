import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const employeeId = searchParams.get("employeeId");
  if (!employeeId) {
    return NextResponse.json({ error: "employeeId is required" }, { status: 400 });
  }

  // Authorization: only rooms this employee is a member of.
  const memberships = await db.chatRoomMember.findMany({
    where: { employeeId },
    select: { roomId: true, lastReadAt: true },
  });
  const roomIds = memberships.map((m) => m.roomId);
  const lastReadMap = new Map(memberships.map((m) => [m.roomId, m.lastReadAt]));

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

  // Count unread per room (messages from others after lastReadAt).
  const unreadRooms = await db.message.groupBy({
    by: ["roomId"],
    where: {
      roomId: { in: roomIds },
      senderId: { not: employeeId },
      isDeleted: false,
    },
    _count: { _all: true },
  });
  const unreadCounts = new Map<string, number>();
  for (const u of unreadRooms) {
    const since = lastReadMap.get(u.roomId);
    if (!since) {
      unreadCounts.set(u.roomId, u._count._all);
    } else {
      // refine: count only after lastReadAt
      const c = await db.message.count({
        where: {
          roomId: u.roomId,
          senderId: { not: employeeId },
          isDeleted: false,
          createdAt: { gt: since },
        },
      });
      unreadCounts.set(u.roomId, c);
    }
  }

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
      unreadCount: unreadCounts.get(r.id) ?? 0,
    };
  });

  return NextResponse.json({ rooms: result });
}

// Create a group chat. Any signed-in employee can create a group; the creator
// is auto-added as a member.
export async function POST(req: Request) {
  const body = await req.json();
  const creatorId: string | undefined = body.creatorId;
  const name: string | undefined = body.name;
  const memberIds: string[] | undefined = body.memberIds;

  if (!creatorId) {
    return NextResponse.json({ error: "creatorId is required" }, { status: 400 });
  }
  if (!name || !name.trim()) {
    return NextResponse.json({ error: "Group name is required" }, { status: 400 });
  }
  const uniqueMemberIds = Array.from(new Set([creatorId, ...(memberIds || [])]));
  if (uniqueMemberIds.length < 2) {
    return NextResponse.json({ error: "At least 2 members are required" }, { status: 400 });
  }

  // Verify all members exist.
  const found = await db.employee.findMany({ where: { id: { in: uniqueMemberIds } }, select: { id: true } });
  if (found.length !== uniqueMemberIds.length) {
    return NextResponse.json({ error: "One or more members do not exist" }, { status: 400 });
  }

  const room = await db.chatRoom.create({
    data: {
      type: "group",
      name: name.trim(),
      members: {
        create: uniqueMemberIds.map((id) => ({ employeeId: id })),
      },
    },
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
    },
  });

  return NextResponse.json({
    room: {
      id: room.id,
      type: room.type,
      name: room.name,
      members: room.members.map((m) => m.employee),
      others: room.members.filter((m) => m.employee.id !== creatorId).map((m) => m.employee),
      lastMessage: null,
      unreadCount: 0,
    },
  });
}
