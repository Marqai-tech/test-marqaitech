import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string; messageId: string }> }
) {
  const { id, messageId } = await params;
  const body = await req.json();
  const text: string | undefined = body.body;
  const senderId: string | undefined = body.senderId;

  if (!senderId) {
    return NextResponse.json({ error: "senderId is required" }, { status: 400 });
  }
  if (!text || !text.trim()) {
    return NextResponse.json({ error: "body cannot be empty" }, { status: 400 });
  }

  const message = await db.message.findUnique({ where: { id: messageId } });
  if (!message || message.roomId !== id) {
    return NextResponse.json({ error: "Message not found" }, { status: 404 });
  }
  if (message.senderId !== senderId) {
    return NextResponse.json(
      { error: "You can only edit your own messages" },
      { status: 403 }
    );
  }

  const updated = await db.message.update({
    where: { id: messageId },
    data: { body: text.trim(), isEdited: true },
  });

  return NextResponse.json({ message: updated });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string; messageId: string }> }
) {
  const { id, messageId } = await params;
  const { searchParams } = new URL(req.url);
  const senderId = searchParams.get("senderId");

  if (!senderId) {
    return NextResponse.json({ error: "senderId is required" }, { status: 400 });
  }

  const message = await db.message.findUnique({ where: { id: messageId } });
  if (!message || message.roomId !== id) {
    return NextResponse.json({ error: "Message not found" }, { status: 404 });
  }
  if (message.senderId !== senderId) {
    return NextResponse.json(
      { error: "You can only delete your own messages" },
      { status: 403 }
    );
  }

  const updated = await db.message.update({
    where: { id: messageId },
    data: { isDeleted: true, body: null, attachments: null },
  });

  return NextResponse.json({ message: updated });
}
