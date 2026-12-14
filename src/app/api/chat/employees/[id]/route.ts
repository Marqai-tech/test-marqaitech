import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

// Update the signed-in employee's own profile photo. The avatar is stored as a
// data URL (works on read-only serverless filesystems too) and immediately
// reflected in every chat surface.
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = await req.json();
  const avatar: string | undefined = body.avatar;

  if (!avatar || !avatar.startsWith("data:image/")) {
    return NextResponse.json({ error: "A valid image data URL is required" }, { status: 400 });
  }

  // Keep data URLs reasonable in size.
  if (avatar.length > 1_500_000) {
    return NextResponse.json(
      { error: "Image is too large. Please use an image under ~1MB." },
      { status: 413 }
    );
  }

  const employee = await db.employee.update({
    where: { id },
    data: { avatar },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      avatar: true,
      title: true,
      department: true,
    },
  });

  return NextResponse.json({ employee });
}
