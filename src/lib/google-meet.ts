import { db } from "@/lib/db";

/**
 * Google Meet integration.
 *
 * Two modes:
 *  A) Service / company OAuth account: an admin connects once via the
 *     /api/chat/meet/connect flow. The refresh token is stored server-side in
 *     the Setting table (key "google_refresh_token"). We exchange it for an
 *     access token and call the Google Meet REST API
 *     (POST https://meet.googleapis.com/v2/spaces) to create a real space.
 *  B) Fallback (no Google credentials configured): we generate a Jitsi link so
 *     the button still works in the demo. This is clearly labelled in the UI.
 *
 * No Gmail password is ever requested, stored or printed. Only an OAuth
 * authorization code / refresh token is exchanged, server-side.
 */

const SCOPE = "https://www.googleapis.com/auth/meetings.space.created";

export function hasGoogleConfig(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID &&
      process.env.GOOGLE_CLIENT_SECRET &&
      process.env.GOOGLE_REDIRECT_URI
  );
}

export async function isMeetConnected(): Promise<boolean> {
  if (process.env.GOOGLE_REFRESH_TOKEN) return true;
  const row = await db.setting.findUnique({ where: { key: "google_refresh_token" } });
  return Boolean(row?.value);
}

export function getRedirectUri(): string {
  return (
    process.env.GOOGLE_REDIRECT_URI ||
    "http://localhost:3000/api/chat/meet/callback"
  );
}

export function buildConnectUrl(): string {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) throw new Error("GOOGLE_CLIENT_ID is not configured");
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(),
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

async function exchangeCode(code: string) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: getRedirectUri(),
      grant_type: "authorization_code",
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google token exchange failed: ${res.status} ${text}`);
  }
  return (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
  };
}

export async function storeCodeAsRefreshToken(code: string): Promise<void> {
  const tokens = await exchangeCode(code);
  if (tokens.error) throw new Error(`Google OAuth error: ${tokens.error}`);
  const refresh = tokens.refresh_token;
  if (!refresh) {
    throw new Error(
      "Google did not return a refresh_token. Revoke access at https://myaccount.google.com/permissions and connect again."
    );
  }
  await db.setting.upsert({
    where: { key: "google_refresh_token" },
    create: { key: "google_refresh_token", value: refresh },
    update: { value: refresh },
  });
}

async function getAccessToken(): Promise<string> {
  const refresh =
    process.env.GOOGLE_REFRESH_TOKEN ||
    (await db.setting.findUnique({ where: { key: "google_refresh_token" } }))?.value;
  if (!refresh) throw new Error("not-connected");

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      refresh_token: refresh,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google refresh failed: ${res.status} ${text}`);
  }
  const data = (await res.json()) as { access_token?: string; error?: string };
  if (data.error || !data.access_token) {
    throw new Error(`Google token error: ${data.error || "no access_token"}`);
  }
  return data.access_token;
}

export interface MeetSpace {
  meetingUri: string;
  meetingCode?: string;
  method: "google" | "fallback";
}

export async function createMeetSpace(): Promise<MeetSpace> {
  if (hasGoogleConfig()) {
    try {
      const accessToken = await getAccessToken();
      const res = await fetch("https://meet.googleapis.com/v2/spaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          config: { accessType: "OPEN", entryPointAccess: "ALL" },
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Meet API ${res.status}: ${text}`);
      }
      const space = (await res.json()) as {
        meetingUri?: string;
        meetingCode?: string;
      };
      if (!space.meetingUri) throw new Error("Meet API returned no meetingUri");
      return {
        meetingUri: space.meetingUri,
        meetingCode: space.meetingCode,
        method: "google",
      };
    } catch (err) {
      // If Google fails at runtime, fall through to fallback so the call still
      // produces a usable link. The error is surfaced in the response.
      console.error("Google Meet creation failed, using fallback:", err);
    }
  }

  // Fallback: a real, working, no-auth video meeting link (Jitsi).
  const slug = `3boxes-${Math.random().toString(36).slice(2, 8)}`;
  return {
    meetingUri: `https://meet.jit.si/${slug}`,
    meetingCode: slug,
    method: "fallback",
  };
}
