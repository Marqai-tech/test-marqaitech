import { NextResponse } from "next/server";
import { storeCodeAsRefreshToken } from "@/lib/google-meet";

export const dynamic = "force-dynamic";

// Google redirects here with ?code=... We exchange the code for a refresh
// token server-side and store it in the Setting table. No password is ever
// touched.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const error = searchParams.get("error");

  if (error) {
    return NextResponse.redirect(
      new URL(`/?meet_error=${encodeURIComponent(error)}`, req.url)
    );
  }
  if (!code) {
    return NextResponse.json({ error: "Missing code parameter" }, { status: 400 });
  }

  try {
    await storeCodeAsRefreshToken(code);
    return NextResponse.redirect(new URL("/?meet_connected=1", req.url));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.redirect(
      new URL(`/?meet_error=${encodeURIComponent(msg)}`, req.url)
    );
  }
}
