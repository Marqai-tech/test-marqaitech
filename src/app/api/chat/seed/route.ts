import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import fs from "fs";
import path from "path";

export const dynamic = "force-dynamic";

const EMPLOYEES = [
  { id: "e1", firstName: "Aarav", lastName: "Sharma", email: "aarav.sharma@3boxes.com", avatar: "/avatars/e1.png", title: "HR Manager", department: "Human Resources", role: "Admin" },
  { id: "e2", firstName: "Priya", lastName: "Nair", email: "priya.nair@3boxes.com", avatar: "/avatars/e2.png", title: "IT Administrator", department: "Information Technology", role: "Admin" },
  { id: "e3", firstName: "Daniel", lastName: "Chen", email: "daniel.chen@3boxes.com", avatar: "/avatars/e3.png", title: "Engineering Lead", department: "Engineering", role: "Employee" },
  { id: "e4", firstName: "Sofia", lastName: "Okafor", email: "sofia.okafor@3boxes.com", avatar: "/avatars/e4.png", title: "Product Designer", department: "Design", role: "Employee" },
  { id: "e5", firstName: "Marcus", lastName: "Bennett", email: "marcus.bennett@3boxes.com", avatar: "/avatars/e5.png", title: "Finance Analyst", department: "Finance", role: "Employee" },
];

export async function POST() {
  for (const e of EMPLOYEES) {
    await db.employee.upsert({
      where: { email: e.email },
      create: e,
      update: {
        firstName: e.firstName,
        lastName: e.lastName,
        avatar: e.avatar,
        title: e.title,
        department: e.department,
        role: e.role,
      },
    });
  }

  const findId = async (email: string) =>
    (await db.employee.findUnique({ where: { email } }))!.id;

  const e1 = await findId("aarav.sharma@3boxes.com");
  const e2 = await findId("priya.nair@3boxes.com");
  const e3 = await findId("daniel.chen@3boxes.com");
  const e4 = await findId("sofia.okafor@3boxes.com");
  const e5 = await findId("marcus.bennett@3boxes.com");

  const ensureDirect = async (a: string, b: string) => {
    const existing = await db.chatRoom.findFirst({
      where: { type: "direct", members: { every: { employeeId: { in: [a, b] } } } },
      include: { _count: { select: { members: true } } },
    });
    if (existing && existing._count.members === 2) return existing.id;
    const room = await db.chatRoom.create({
      data: {
        type: "direct",
        members: { create: [{ employeeId: a }, { employeeId: b }] },
      },
    });
    return room.id;
  };

  const r12 = await ensureDirect(e1, e2);
  await ensureDirect(e1, e3);
  await ensureDirect(e1, e4);
  await ensureDirect(e1, e5);
  await ensureDirect(e2, e3);

  let groupRoom = await db.chatRoom.findFirst({ where: { type: "group", name: "Engineering Team" } });
  if (!groupRoom) {
    groupRoom = await db.chatRoom.create({
      data: {
        type: "group",
        name: "Engineering Team",
        members: { create: [{ employeeId: e1 }, { employeeId: e2 }, { employeeId: e3 }, { employeeId: e4 }, { employeeId: e5 }] },
      },
    });
  }

  const count = await db.message.count({ where: { roomId: r12 } });
  if (count === 0) {
    const imgPath = path.join(process.cwd(), "public", "avatars", "e4.png");
    let imgDataUrl = "";
    try {
      const buf = fs.readFileSync(imgPath);
      imgDataUrl = `data:image/png;base64,${buf.toString("base64")}`;
    } catch {
      imgDataUrl = "";
    }

    await db.message.create({
      data: {
        roomId: r12,
        senderId: e2,
        body: "Hi Aarav, I've uploaded the new org chart. Can you review it?",
        createdAt: new Date(Date.now() - 1000 * 60 * 60 * 2),
      },
    });

    if (imgDataUrl) {
      await db.message.create({
        data: {
          roomId: r12,
          senderId: e2,
          body: "Here is the design preview:",
          attachments: JSON.stringify([
            { id: "seed-img-1", name: "team-design.png", type: "image/png", size: 116381, dataUrl: imgDataUrl },
          ]),
          createdAt: new Date(Date.now() - 1000 * 60 * 60 * 2 + 5000),
        },
      });
    }

    const pdfB64 =
      "JVBERi0xLjEKJcKlwrHDqwoKMSAwIG9iagogIDw8IC9UeXBlIC9DYXRhbG9nCiAgICAgL1BhZ2VzIDIgMCBSCiAgPj4KZW5kb2JqCgoyIDAgb2JqCiAgPDwgL1R5cGUgL1BhZ2VzCiAgICAgL0tpZHMgWzMgMCBSXQogICAgIC9Db3VudCAxCiAgICAgL01lZGlhQm94IFswIDAgMzAwIDE0NF0KICA+PgplbmRvYmoKCjMgMCBvYmoKICA8PCAvVHlwZSAvUGFnZQogICAgIC9QYXJlbnQgMiAwIFIKICAgICAvUmVzb3VyY2VzCiAgICAgPDwgL0ZvbnQKICAgICAgIDw8IC9GMQogICAgICAgICAgIDw8IC9UeXBlIC9Gb250CiAgICAgICAgICAgICAgL1N1YnR5cGUgL1R5cGUxCiAgICAgICAgICAgICAgL0Jhc2VGb250IC9UaW1lcy1Sb21hbgogICAgICAgICAgID4+CiAgICAgICA+PgogICAgID4+CiAgICAgL0NvbnRlbnRzIDQgMCBSCiAgPj4KZW5kb2JqCgo0IDAgb2JqCiAgPDwgL0xlbmd0aCA4OCA+PgpzdHJlYW0KICBCVAogIC9GMSAxOCBUZAogIDcyIDcwIFRkCiAgKEhlbGxvLCB0aGlzIGlzIGEgc2FtcGxlIFBERiBmaWxlLikgVGoKICBFVAplbmRzdHJlYW0KZW5kb2JqCgp4cmVmCjAgNQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1NyAwMDAwMCBuIAowMDAwMDAwMTUzIDAwMDAwIG4gCjAwMDAwMDAzMDEgMDAwMDAgbiAKdHJhaWxlcjogCiAgL1NpemUgNSAKICAvUm9vdCAxIDAgUiAKc3RhcnR4cmVmCjM4NQolRU9G";
    await db.message.create({
      data: {
        roomId: r12,
        senderId: e2,
        body: "And the policy document PDF:",
        attachments: JSON.stringify([
          { id: "seed-pdf-1", name: "company-policy.pdf", type: "application/pdf", size: 385, dataUrl: `data:application/pdf;base64,${pdfB64}` },
        ]),
        createdAt: new Date(Date.now() - 1000 * 60 * 60 * 2 + 10000),
      },
    });

    await db.message.create({
      data: {
        roomId: r12,
        senderId: e1,
        body: "Thanks Priya! The design looks great. I'll review the policy doc and get back to you.",
        createdAt: new Date(Date.now() - 1000 * 60 * 30),
      },
    });

    await db.message.create({
      data: {
        roomId: groupRoom.id,
        senderId: e3,
        body: "Welcome to the Engineering Team channel. Drop updates here!",
        createdAt: new Date(Date.now() - 1000 * 60 * 60 * 5),
      },
    });
  }

  return NextResponse.json({ ok: true, employees: EMPLOYEES.length });
}
