import { NextResponse } from "next/server";
import { buildConnectUrl, hasGoogleConfig, getRedirectUri } from "@/lib/google-meet";

export const dynamic = "force-dynamic";

// Admin-only "Connect company Google account" setup flow.
// Returns the Google sign-in URL. The user signs in themselves on Google's
// page; we never see or store their Gmail password.
export async function GET() {
  if (!hasGoogleConfig()) {
    return NextResponse.json(
      {
        error:
          "Google OAuth is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI.",
        configured: false,
      },
      { status: 400 }
    );
  }
  return NextResponse.json({ url: buildConnectUrl(), redirectUri: getRedirectUri(), configured: true });
}
