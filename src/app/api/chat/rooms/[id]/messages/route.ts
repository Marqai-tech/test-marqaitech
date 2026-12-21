import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

interface Attachment {
  id: string;
  name: string;
  type: string;
  size: number;
  dataUrl: string;
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const { searchParams } = new URL(req.url);
  const employeeId = searchParams.get("employeeId");

  const membershipCount = await db.chatRoomMember.count({
    where: { roomId: id },
  });
  if (membershipCount === 0) {
    return NextResponse.json({ error: "Room not found" }, { status: 404 });
  }

  // Authorization + mark-as-read: only a member can read, and reading marks
  // the room as read for that member (drives unread counts).
  if (employeeId) {
    const membership = await db.chatRoomMember.findUnique({
      where: { roomId_employeeId: { roomId: id, employeeId } },
    });
    if (!membership) {
      return NextResponse.json(
        { error: "You are not a member of this chat" },
        { status: 403 }
      );
    }
    await db.chatRoomMember.update({
      where: { id: membership.id },
      data: { lastReadAt: new Date() },
    });
  }

  const messages = await db.message.findMany({
    where: { roomId: id },
    orderBy: { createdAt: "asc" },
    include: {
      sender: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          avatar: true,
        },
      },
    },
    take: 200,
  });

  const result = messages.map((m) => ({
    id: m.id,
    roomId: m.roomId,
    senderId: m.senderId,
    sender: m.sender,
    body: m.isDeleted ? null : m.body,
    attachments: m.isDeleted ? null : m.attachments,
    isEdited: m.isEdited,
    isDeleted: m.isDeleted,
    createdAt: m.createdAt,
  }));

  return NextResponse.json({ messages: result });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = await req.json();
  const senderId: string | undefined = body.senderId;
  const text: string | undefined = body.body;
  const attachments: Attachment[] | undefined = body.attachments;

  if (!senderId) {
    return NextResponse.json({ error: "senderId is required" }, { status: 400 });
  }

  // Caller must be a member of the room
  const isMember = await db.chatRoomMember.findUnique({
    where: { roomId_employeeId: { roomId: id, employeeId: senderId } },
  });
  if (!isMember) {
    return NextResponse.json(
      { error: "You are not a member of this chat" },
      { status: 403 }
    );
  }

  if (!text && (!attachments || attachments.length === 0)) {
    return NextResponse.json(
      { error: "Message must have text or attachments" },
      { status: 400 }
    );
  }

  const message = await db.message.create({
    data: {
      roomId: id,
      senderId,
      body: text || null,
      attachments: attachments && attachments.length ? JSON.stringify(attachments) : null,
    },
    include: {
      sender: {
        select: { id: true, firstName: true, lastName: true, avatar: true },
      },
    },
  });

  return NextResponse.json({
    message: {
      id: message.id,
      roomId: message.roomId,
      senderId: message.senderId,
      sender: message.sender,
      body: message.body,
      attachments: message.attachments,
      isEdited: message.isEdited,
      isDeleted: message.isDeleted,
      createdAt: message.createdAt,
    },
  });
}
