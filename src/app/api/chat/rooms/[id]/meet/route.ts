import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { createMeetSpace, hasGoogleConfig } from "@/lib/google-meet";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = await req.json();
  const senderId: string | undefined = body.senderId;

  if (!senderId) {
    return NextResponse.json({ error: "senderId is required" }, { status: 400 });
  }

  // Caller must be signed in (an employee) and a member of the chat.
  const isMember = await db.chatRoomMember.findUnique({
    where: { roomId_employeeId: { roomId: id, employeeId: senderId } },
  });
  if (!isMember) {
    return NextResponse.json(
      { error: "You are not a member of this chat" },
      { status: 403 }
    );
  }

  const space = await createMeetSpace();

  // Deliver the meeting link to the chat using the existing messaging system:
  // it is stored as a normal message with a "meeting" attachment so both
  // participants see it (and polling/realtime will surface it).
  const attachment = {
    id: `meet-${Date.now()}`,
    type: "meeting",
    name: space.method === "google" ? "Google Meet" : "Video Meeting",
    url: space.meetingUri,
    code: space.meetingCode,
    method: space.method,
  };

  const message = await db.message.create({
    data: {
      roomId: id,
      senderId,
      body: "started a video meeting",
      attachments: JSON.stringify([attachment]),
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
    meetingUrl: space.meetingUri,
    method: space.method,
    googleConfigured: hasGoogleConfig(),
  });
}
