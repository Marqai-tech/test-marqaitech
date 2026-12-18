# MiroTalk SFU — self-hosted video meeting server for 3Boxes HRMS

Self-hosted Microsoft Teams-style SFU video meetings for 3Boxes HRMS:
participant tiles, mic / camera / screen-share, chat, reactions, layout
switcher — media never leaves your own server.

## 1. Start the server (local dev)

```bash
cd mirotalk
cp .env.example .env          # then edit API_KEY_SECRET + ANNOUNCED_IP
docker compose up -d          # or: docker compose up --build
docker compose logs -f        # verify it is listening on :3010
```

Quick health check:

```bash
curl -s http://localhost:3010/ | head -n 5
```

## 2. Point the HRMS backend at it

In the HRMS backend `.env` (root of this repo):

```env
MIROTALK_URL=http://localhost:3010
MIROTALK_API_KEY=mirotalksfu_default_secret
```

`MIROTALK_API_KEY` must equal `API_KEY_SECRET` in `mirotalk/.env`.
Restart the Next.js dev server after adding the variables.

### 2b. Participant validation (required)

This MiroTalk version re-validates every join token's username against an
external user API — without the settings below each join fails with
"Oops, Unauthorized". In `mirotalk/.env` set:

```env
HOST_USERS_FROM_DB=true
USERS_API_ENDPOINT=http://localhost:3000/api/meetings/verify-user
USERS_API_SECRET=<same value as API_KEY_SECRET>
```

The endpoint is provided by the HRMS backend (`POST /api/meetings/verify-user`
— server-to-server, authenticated by the shared secret). In production point
`USERS_API_ENDPOINT` at the public HRMS domain instead.

## 3. Production (VPS) checklist

| Item | Value |
|---|---|
| Server ports | `3010/tcp` (HTTP API + meeting UI) and `40000-40100/udp` (WebRTC media) |
| `ANNOUNCED_IP` | the VPS **public IPv4** (never `0.0.0.0`) |
| `API_KEY_SECRET` | 32+ random characters; same value in HRMS `MIROTALK_API_KEY` |
| `USERS_API_SECRET` | same value as `API_KEY_SECRET` |
| `USERS_API_ENDPOINT` | `https://<your-hrms-domain>/api/meetings/verify-user` |
| `HOST_USERS_FROM_DB` | `true` |
| HTTPS | **Required.** The HRMS app is served over HTTPS on Vercel — browsers block `http://` iframes on HTTPS pages (mixed content). Terminate TLS in front of the SFU (Caddy, nginx + certbot, or a Cloudflare proxy) and set `MIROTALK_URL=https://sfu.your-domain.com` |

Example Caddy reverse proxy (automatic HTTPS):

```caddyfile
sfu.your-domain.com {
    reverse_proxy localhost:3010
}
```

Then in Vercel Project Settings → Environment Variables set:

```
MIROTALK_URL=https://sfu.your-domain.com
MIROTALK_API_KEY=<same as API_KEY_SECRET>
```

## 4. How the HRMS uses it

- `POST /api/meetings/join` — authenticates the user from the JWT, resolves
  name / email / avatar / role, decides presenter (host or HR/Admin tier),
  calls `${MIROTALK_URL}/api/v1/join` server-side and returns the join URL.
- `POST /api/collaboration/chat/calls` and `.../[id]/accept` — chat
  audio/video/group calls mint per-participant join URLs the same way.
- `src/components/meetings/MiroTalkRoom.tsx` — full-height iframe room
  (`allow="camera; microphone; display-capture; fullscreen; clipboard-read;
  clipboard-write; autoplay"`).
- `src/components/collaboration/MiroCall.tsx` — the chat call overlay.
