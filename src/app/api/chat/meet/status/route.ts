import { NextResponse } from "next/server";
import { hasGoogleConfig, isMeetConnected } from "@/lib/google-meet";

export const dynamic = "force-dynamic";

export async function GET() {
  const configured = hasGoogleConfig();
  const connected = await isMeetConnected();
  return NextResponse.json({
    configured,
    connected,
    method: connected ? "google" : "fallback",
  });
}
