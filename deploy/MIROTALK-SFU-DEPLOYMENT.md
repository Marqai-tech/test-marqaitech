# MiroTalk SFU — Production Deployment Guide (HRMS Meetings)

> **Why this guide exists.** The Meetings module runs **exclusively** on the
> self-hosted MiroTalk SFU (`mirotalksfu`). The HRMS talks to it through two
> env vars — `MIROTALK_URL` (SFU base URL) + `MIROTALK_API_KEY` (must equal
> `API_KEY_SECRET` on the SFU). **Until both are set on the deployment, joining
> a scheduled meeting returns `503 MEETINGS_SFU_NOT_CONFIGURED` by design**
> (no silent peer-to-peer fallback). Chat calling, onboarding meetings and the
> live-meetings lobby are not affected by this policy.
>
> **Hosting note:** Vercel cannot host the SFU (mediasoup needs a long-lived
> Node process + UDP port ranges). The SFU runs on any Linux VM/VPS with Docker
> and a public IP — the HRMS keeps running on Vercel.

---

## 1. Server requirements

| Participants (sendrecv video) | vCPU | RAM | Bandwidth (server) | Example VPS |
|---|---|---|---|---|
| ≤ 10  | 2  | 2 GB  | ~10 Mbps up  | smallest tier |
| ≤ 30  | 4  | 4 GB  | ~40 Mbps up  | 4 vCPU / 8 GB |
| ≤ 100 | 8  | 8 GB  | ~150 Mbps up | 8 vCPU / 16 GB, `SFU_NUM_WORKERS` = vCPU |

> 100+ participant support is **not** claimed until you run a load test at that
> size (e.g. headless Chrome peers ramping to the target). The numbers above
> are planning estimates for 720p `DESKTOP_VIDEO_RESOLUTION=hd` streams.

## 2. Deploy the SFU (Docker)

> **⚠️ Room.html version skew (diagnosed 2026-12-31).** The compose file
> mounts `mirotalk/custom/Room.html` (upstream Room.html + the stage-mode
> `<link>`) into the container. That snapshot must match your image version:
> mounting an OLDER Room.html over a NEWER image leaves the room page with an
> EMPTY body and an eternal spinner (the new Room.js can't find its DOM).
> The committed snapshot matches **mirotalksfu v3.2.15** (2026-12-30). After
> pulling a new image, re-run `bash mirotalk/setup.sh` so it re-extracts
> Room.html from YOUR container before re-mounting.

```bash
# on the VM — any Linux x64 with Docker + docker compose
git clone https://github.com/miroslavpejic85/mirotalksfu.git
cd mirotalksfu
cp docker-compose.template.yml docker-compose.yml
cp .env.template .env
openssl rand -hex 32        # → JWT_SECRET value below
```

Edit `.env` — the settings that matter for the HRMS integration:

```ini
# --- identity / TLS ---
SERVER_HOST_URL=https://sfu.your-domain.com      # public URL of THIS server
SERVER_LISTEN_PORT=3010
TRUST_PROXY=1                                    # behind nginx

# --- REQUIRED secrets ---
JWT_SECRET=<openssl rand -hex 32>                # unrelated to the HRMS key
API_KEY_SECRET=<SAME VALUE as MIROTALK_API_KEY in Vercel>   # HRMS → SFU API auth
USERS_API_SECRET=<SAME VALUE as API_KEY_SECRET>             # SFU → HRMS verify-user auth

# --- HRMS user verification (participants are HRMS employees) ---
HOST_USERS_FROM_DB=true
USERS_API_ENDPOINT=https://test-marqaitech-mocha.vercel.app/api/meetings/verify-user

# --- WebRTC media (THE classic black-tile cause) ---
SFU_ANNOUNCED_IP=<PUBLIC IPv4 of this VM>         # omit → mediasoup announces
                                                  # private IPs → ICE fails →
                                                  # black video tiles
SFU_LISTEN_IP=0.0.0.0
SFU_MIN_PORT=40000
SFU_MAX_PORT=40100
SFU_NUM_WORKERS=<vCPU count>                      # default = CPU count

# --- iframe embedding (HRMS renders the room in an iframe) ---
ALLOWED_EMBED_ORIGINS=https://test-marqaitech-mocha.vercel.app
                                                  # add every public origin the
                                                  # HRMS is served from (custom
                                                  # domains too), comma-separated
```

Keep `docker-compose.yml` ports as generated:

```yaml
ports:
    - '3010:3010/tcp'
    - '40000-40100:40000-40100/tcp'
    - '40000-40100:40000-40100/udp'
```

Start: `docker compose up -d` — logs: `docker logs -f mirotalksfu`.

## 3. DNS + TLS + reverse proxy

1. **DNS:** `sfu.your-domain.com  A  →  <PUBLIC IP>`
2. **TLS (nginx + certbot recommended)** — the room socket is `wss://`:

```nginx
server {
    listen 443 ssl http2;
    server_name sfu.your-domain.com;

    ssl_certificate     /etc/letsencrypt/live/sfu.your-domain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/sfu.your-domain.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3010;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;      # WebSocket (room signaling)
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 300s;
    }
}
```

3. If you prefer the SFU's built-in TLS, set `SERVER_SSL_CERT` / `SERVER_SSL_KEY`
   instead and expose `443:3010`.

## 4. Firewall — open the media ports

The **#1 cause of "joined but black tiles"**: signaling (443/wss) works while
the UDP media range is blocked. Open BOTH:

```bash
# OS firewall
sudo ufw allow 443/tcp
sudo ufw allow 3010/tcp          # only if exposing 3010 directly (not behind nginx)
sudo ufw allow 40000:40100/tcp
sudo ufw allow 40000:40100/udp   # mediasoup RTC ports — REQUIRED
```

Plus the cloud provider security group / firewall: the same four rules
(`3010/tcp` optional when nginx fronts it).

## 5. HRMS side (Vercel) — the switch

Vercel project → Settings → Environment Variables:

| Variable | Value |
|---|---|
| `MIROTALK_API_KEY` | already configured (production/preview/development) |
| `MIROTALK_URL` | `https://sfu.your-domain.com` |

> **Diagnosis note (2026-12-31):** the Vercel project had `MIROTALK_API_KEY`
> set but `MIROTALK_URL` **missing entirely** — so scheduled-meeting joins
> returned `503 MEETINGS_SFU_NOT_CONFIGURED` (by design, no P2P fallback)
> while chat calls silently used the native WebRTC mesh. Both variables must
> be set (and the project redeployed) for the Meetings module to run on the
> SFU. Until an SFU host exists, do NOT set `MIROTALK_URL` to a placeholder —
> a dead URL turns every join into a 502 instead of the actionable 503.

Then **redeploy once**. Provisioning switches automatically:
scheduled meetings mint per-participant SFU join URLs, legacy meeting rooms
provisioned earlier are migrated to the SFU on the next join, and chat calls
move to the SFU as well (this is the pre-existing chat behavior — unchanged).

## 6. Verification checklist (after deploy)

1. `curl -s https://sfu.your-domain.com/` → MiroTalk landing page (HTTP 200).
2. HRMS → Meetings → Join: the room opens **inside** the HRMS (iframe) and the
   status flips from *Connecting…* to the live duration timer within seconds.
3. Join from a **second network** (e.g. phone hotspot): the remote tile must
   render. If signaling works but tiles stay black → check `SFU_ANNOUNCED_IP`
   and the 40000–40100/UDP firewall rules first.
4. Audio both directions, mic/camera toggles, screen share, leave + rejoin.
5. In Chrome: `chrome://webrtc-internals` → the selected candidate pair should
   be `host`/`srflx` UDP toward the SFU IP; DTLS state `connected`.
6. SFU stats: `curl -H "authorization: $API_KEY_SECRET" https://sfu.your-domain.com/api/v1/stats`
   → `totalRooms` / `totalUsers` reflect the live meeting. (Per-room peer
   detail: `GET /api/v1/meeting/<room>` — enable with `API_ALLOW_MEETING=true`
   in the SFU `.env`. There is NO `/api/v1/rooms` endpoint in current
   MiroTalk SFU versions.)

## 7. Troubleshooting quick map

| Symptom | Check |
|---|---|
| 503 `MEETINGS_SFU_NOT_CONFIGURED` on Join | `MIROTALK_URL` missing in Vercel env + redeploy |
| Join API 502 "Video meeting server did not return a join URL" | SFU down, or `API_KEY_SECRET` ≠ `MIROTALK_API_KEY`, or non-2xx from `POST /api/v1/join` |
| Room iframe refuses to load / CSP error in console | `ALLOWED_EMBED_ORIGINS` must include the HRMS origin(s) |
| Tiles black / eternal spinner from other networks | `SFU_ANNOUNCED_IP` not set to the public IP, or 40000–40100/UDP blocked |
| Room iframe loads but stays empty / eternal spinner | **Room.html version skew** — `mirotalk/custom/Room.html` mounted over a NEWER image; re-run `bash mirotalk/setup.sh` |
| Local dev (`next dev`): room page loads, socket never connects | `next dev` rewrites do NOT proxy WebSocket upgrades — use the direct-SFU topology in mirotalk/README.md §2 |
| Participants rejected as unauthorized | `HOST_USERS_FROM_DB=true` + `USERS_API_ENDPOINT` reachable + `USERS_API_SECRET` = `MIROTALK_API_KEY` and the joining employee exists in the HRMS DB |
