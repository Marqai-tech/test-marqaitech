# MiroTalk SFU — self-hosted video meeting server for 3Boxes HRMS

Self-hosted Microsoft Teams-style SFU video meetings for 3Boxes HRMS:
participant tiles, mic / camera / screen-share, chat, reactions, layout
switcher — media never leaves your own server.

---

## 0. Quick start (one command)

```bash
bash mirotalk/setup.sh          # interactive — auto-detects the right IP
# or pick the mode directly:
bash mirotalk/setup.sh --local  # browser on the same machine → ANNOUNCED_IP=127.0.0.1
bash mirotalk/setup.sh --lan    # other devices on the Wi-Fi/LAN → your LAN IPv4
bash mirotalk/setup.sh --public # public server / VPS → your public IPv4
```

The script writes `mirotalk/.env`, generates strong secrets, offers to open
the firewall, starts the container and verifies the media ports.

---

## 1. Fix: calls stuck connecting / black video / "ICE connection failed"

This is the **#1 integration problem**, and it is almost always one of the
five causes below — in this order:

### 1.1 `ANNOUNCED_IP` is wrong (most common cause)

mediasoup advertises ANNOUNCED_IP to browsers as the address to send media
to. The HTTP page loads fine even when this is wrong — that's why "the
server is configured and loading" but every call is stuck connecting.

| Symptom | Cause |
|---|---|
| Stuck connecting, `ICE connection failed` in console | ANNOUNCED_IP blank / `0.0.0.0` / Docker `172.x.x.x` IP |
| Works on one machine, fails from a second device | ANNOUNCED_IP left at `127.0.0.1` |
| Works on LAN, fails from the internet | ANNOUNCED_IP is a LAN IP, needs the public IPv4 |

Check the container's view:

```bash
cd mirotalk && docker compose exec mirotalksfu printenv | grep -E 'ANNOUNCED_IP|RTC_(MIN|MAX)_PORT'
```

Set it correctly in `mirotalk/.env`:

```env
ANNOUNCED_IP=192.168.1.50   # LAN testing → the HOST machine's LAN IPv4 (NOT 172.x.x.x, NOT blank)
ANNOUNCED_IP=203.0.113.10   # public server  → the VPS PUBLIC IPv4 (NOT 0.0.0.0)
ANNOUNCED_IP=127.0.0.1      # single machine  → localhost only
```

Find your LAN IP: `ip -4 route get 1.1.1.1 | grep -oP 'src \K[\d.]+'`
Find your public IP: `curl -4 https://api.ipify.org`

> Docker internal bridge IPs (`172.16.0.0/12`) are reachable ONLY inside the
> container — announcing one makes every external browser fail ICE.

### 1.2 WebRTC UDP ports not exposed in Docker / firewall

mediasoup allocates media ports in the `RTC_MIN_PORT`–`RTC_MAX_PORT` range
(default **40000–40100**). They must be mapped AND open end-to-end:

**a) Docker port mapping** — `mirotalk/docker-compose.yml` ships with the
correct mappings; if you rolled your own, make sure ALL THREE are present:

```yaml
ports:
  - "3010:3010/tcp"                    # UI + API (the part that "loads")
  - "40000-40100:40000-40100/udp"      # WebRTC MEDIA — the critical one
  - "40000-40100:40000-40100/tcp"      # TCP fallback
```

…matching `RTC_MIN_PORT=40000` / `RTC_MAX_PORT=40100` in `.env`.

Verify mediasoup actually listens:

```bash
ss -upln | grep -E ':400[0-9]{2}'    # should list many UDP sockets
```

**b) OS firewall** — allow the full range:

```bash
# UFW (Ubuntu/Debian default)
sudo ufw allow 3010/tcp
sudo ufw allow 40000:40100/udp
sudo ufw allow 40000:40100/tcp
sudo ufw reload

# firewalld (RHEL/CentOS/Fedora)
sudo firewall-cmd --permanent --add-port=3010/tcp \
                  --add-port=40000-40100/udp \
                  --add-port=40000-40100/tcp
sudo firewall-cmd --reload

# raw iptables (no ufw/firewalld)
sudo iptables -A INPUT -p udp --dport 40000:40100 -j ACCEPT
sudo iptables -A INPUT -p tcp --dport 40000:40100 -j ACCEPT
sudo iptables -A INPUT -p tcp --dport 3010 -j ACCEPT
```

**c) Cloud security group** — AWS EC2 / DigitalOcean / GCP / Azure firewalls
sit OUTSIDE the OS and silently drop UDP. Add an inbound rule for UDP
40000–40100 and TCP 3010, 40000–40100 there too.

Test from OUTSIDE the server: `nc -u -v <server-ip> 40000` should not hang
with "connection refused" (UDP accepts silently — absence of an ICMP refusal
is what you want).

### 1.3 HTTPS & browser permissions (multi-device testing)

Browsers only allow camera/microphone on **secure origins**:
`https://…` or `http://localhost`. On plain `http://<LAN-IP>` from a second
device, `navigator.mediaDevices` is `undefined` and the SFU shows a
permission error — this is a browser security rule, not a bug.

- **HRMS page served over HTTPS** (e.g. Vercel) **+ SFU on http://LAN-IP** →
  the browser also blocks the iframe as mixed content.
  → The SFU MUST be HTTPS in this scenario (see §2).
- Simplest two-device test: serve the HRMS from your dev machine and open it
  on the second device as `http://<your-LAN-IP>:3000` — the page is HTTP, the
  SFU iframe is `http://<your-LAN-IP>:3010` (set `MIROTALK_URL=http://<your-LAN-IP>:3010`),
  and because everything is same-host HTTP with non-localhost HTTP the *SFU page itself*
  will need HTTPS — use §2's mkcert setup for a fully-working LAN HTTPS pair.
- Public deployments: real domain + Let's Encrypt on both the HRMS (Vercel
  does this automatically) and the SFU (Caddy below). Set
  `USERS_API_ENDPOINT=https://<hrms-domain>/api/meetings/verify-user`.

### 1.4 Iframe permissions (already correct in this repo)

Both embed points ship with the full permission set — if you ever re-create
an iframe, it MUST include:

```html
allow="camera; microphone; display-capture; fullscreen; clipboard-read; clipboard-write; autoplay"
```

- `src/components/meetings/MiroTalkRoom.tsx`
- `src/components/collaboration/MiroCall.tsx`

### 1.5 Restart after ANY `.env` change

`ANNOUNCED_IP` and the port range are read once at startup — editing `.env`
without restarting changes nothing:

```bash
cd mirotalk
docker compose down && docker compose up -d
docker compose logs -f          # confirm it boots and binds the RTC range
```

---

## 2. HTTPS for the SFU

### Local dev (VALIDATED 2026-12-31 — use this topology)

The loopback-proxy mode (`MIROTALK_URL=http://localhost:3010`) has a hard
limitation: **`next dev` does not proxy WebSocket upgrades through rewrites**,
so the MiroTalk room UI inside a same-origin `/join?...` iframe can never
connect its socket.io (`transports: ['websocket']` only) — the room page
loads but stays on the spinner forever. On Vercel the platform router
proxies WS, but local `next dev`/`next start` do not.

The topology that DOES work locally (and mirrors production exactly —
the iframe loads the SFU origin directly):

```bash
# 1. SFU: serve TLS directly (httpolyglot serves both http+https on 3010).
#    The shipped app/ssl/cert.pem is a placeholder — generate your own:
cd mirotalksfu/app/ssl
openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 30 -nodes \
  -subj "/CN=<your-LAN-IP>" -addext "subjectAltName=IP:<your-LAN-IP>,DNS:localhost"

# 2. HRMS backend (.env): point at the DIRECT SFU URL (NOT localhost —
#    non-loopback hostnames keep joinUrlForClient() from rewriting to the
#    broken same-origin proxy path):
MIROTALK_URL=https://<your-LAN-IP>:3010
MIROTALK_API_KEY=<same as API_KEY_SECRET>

# 3. Node must trust the self-signed cert for the server-side mint call:
NODE_EXTRA_CA_CERTS=/path/to/mirotalksfu/app/ssl/cert.pem npm run dev

# 4. Browser: the HRMS page must run on http://localhost:3000 (secure context
#    for getUserMedia); the iframe at https://<LAN-IP>:3010 is a secure
#    context too. Accept the self-cert warning once, or test headless with
#    --ignore-certificate-errors.
```

E2E scripts that validate the whole path (login → schedule → join → SFU
room with media): `scripts/e2e-sfu-meetings.cjs`, `scripts/e2e-sfu-scenarios.cjs`,
`scripts/e2e-sfu-three-peers.cjs`.

### Production (public server) — Caddy, automatic Let's Encrypt

```caddyfile
sfu.your-domain.com {
    reverse_proxy localhost:3010
}
```

Then set in the HRMS backend (Vercel → Settings → Environment Variables):

```
MIROTALK_URL=https://sfu.your-domain.com
MIROTALK_API_KEY=<same value as API_KEY_SECRET in mirotalk/.env>
```

### LAN two-device testing — mkcert (trusted local certificates)

```bash
# On the HRMS host
sudo apt install mkcert && mkcert -install
mkcert 192.168.1.50            # your LAN IP → creates 192.168.1.50.pem + -key.pem
# Install caddy (or nginx) and terminate TLS on 3010 pointing at the SFU,
# or run the SFU with HTTPS=true + CERTIFICATE_PATH/KEY_PATH.
```

Install the mkcert root CA on the second device too (`mkcert -CAROOT`), or
the browser will still refuse getUserMedia inside the iframe.

Quick untrusted-cert workaround for a one-off test: open
`https://<lan-ip>:3010` directly in a tab on BOTH devices, accept the warning,
then reload the HRMS page.

---

## 3. Point the HRMS backend at it

In the HRMS backend `.env` (root of this repo):

```env
MIROTALK_URL=http://localhost:3010        # or http://<LAN-IP>:3010 / https://sfu.your-domain.com
MIROTALK_API_KEY=mirotalksfu_default_secret
```

`MIROTALK_API_KEY` must equal `API_KEY_SECRET` in `mirotalk/.env`.
Restart the Next.js dev server (or redeploy on Vercel) after adding them.

### 3b. Participant validation (required)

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

---

## 4. Production (VPS) checklist

| Item | Value |
|---|---|
| Server ports | `3010/tcp` (HTTP API + meeting UI), `40000-40100/udp` + `40000-40100/tcp` (WebRTC media) |
| `ANNOUNCED_IP` | the VPS **public IPv4** (never `0.0.0.0`, never blank, never `172.x.x.x`) |
| `API_KEY_SECRET` | 32+ random characters; same value in HRMS `MIROTALK_API_KEY` |
| `USERS_API_SECRET` | same value as `API_KEY_SECRET` |
| `USERS_API_ENDPOINT` | `https://<your-hrms-domain>/api/meetings/verify-user` |
| `HOST_USERS_FROM_DB` | `true` |
| Firewall | ufw/firewalld + cloud security group: `3010/tcp`, `40000-40100/udp`, `40000-40100/tcp` |
| HTTPS | **Required.** The HRMS app is served over HTTPS on Vercel — browsers block `http://` iframes on HTTPS pages (mixed content). Terminate TLS in front of the SFU (Caddy, nginx + certbot, or a Cloudflare proxy) and set `MIROTALK_URL=https://sfu.your-domain.com` |
| TURN (recommended) | coturn on the same host for users behind strict NATs (see `.env.example`) |

Then in Vercel Project Settings → Environment Variables set:

```
MIROTALK_URL=https://sfu.your-domain.com
MIROTALK_API_KEY=<same as API_KEY_SECRET>
```

---

## 4b. Presentation stage mode (Teams-style screen share layout)

While ANY participant shares a screen, the shared display expands to fill the
ENTIRE video viewport (`object-fit: contain` — nothing is cropped) and every
participant's camera feed collapses into a compact stack of boxes in the
LEFT corner overlaying the share. The bottom control bar stays on top.
When the share stops, the normal multi-user grid returns automatically.

Files (mounted into the SFU container via `docker-compose.yml`):

| file | container path | purpose |
|---|---|---|
| `custom/stage-mode.css` | `/src/public/css/stage-mode.css` | the whole layout — pure CSS, `:has()` detects screen tiles, zero JS |
| `custom/Room.html` | `/src/public/views/Room.html` | upstream Room.html + ONE `<link>` to stage-mode.css |

How it stays version-safe:

- `bash setup.sh` extracts the Room.html from YOUR running container
  (`docker cp mirotalksfu:/src/public/views/Room.html …`), injects the
  stylesheet link and rewrites `custom/Room.html` in place — so the HTML
  always matches your image version, never the repo snapshot.
- **⚠️ ALWAYS re-run `setup.sh` (or re-extract Room.html) after pulling a
  NEW `mirotalksfu` image.** The committed `custom/Room.html` is a snapshot
  of mirotalksfu **v3.2.15** (2026-12-30). Mounting an OLDER snapshot over a
  NEWER image breaks the room UI completely — the page loads but renders an
  EMPTY body with an eternal spinner (the new `Room.js` cannot find the DOM
  elements the old HTML lacks). This exact skew was diagnosed and fixed on
  2026-12-31; the committed snapshot now matches image v3.2.15.
- To disable stage mode: remove the two `volumes:` entries in
  `docker-compose.yml` and `docker compose up -d --force-recreate`.

Verified selectors (public/js/RoomClient.js): screen tile =
`div.Camera[data-media-type='screenType']`, camera tile =
`div.Camera[data-media-type='videoType']`, controls = `#bottomButtons`.

---

## 5. How the HRMS uses it

- `src/lib/mirotalk.ts` — server-only SFU client. When `MIROTALK_URL` +
  `MIROTALK_API_KEY` are configured, the chat calling engine switches to the
  SFU automatically; when they are absent the built-in native WebRTC mesh is
  used instead (zero-config fallback).
- `POST /api/collaboration/chat/calls` — authenticates the caller from the
  JWT, creates the room server-side (crypto entropy) and mints the caller's
  per-participant join URL via `${MIROTALK_URL}/api/v1/join`.
- `POST /api/collaboration/chat/calls/[id]/accept` — mints the ACCEPTER's
  own signed join URL for the same room (presenter flag resolved
  server-side: initiator or HR/Admin tier).
- `POST /api/meetings/verify-user` — server-to-server participant validation
  the SFU calls when `HOST_USERS_FROM_DB=true`.
- `src/components/collaboration/MiroCall.tsx` — the chat call overlay; in
  MiroTalk mode it renders the meeting in a full-height iframe with
  `allow="camera; microphone; display-capture; fullscreen; clipboard-read;
  clipboard-write; autoplay"`. In native mode it renders the WebRTC mesh grid.
- `next.config.ts` rewrites — in dev/sandbox the meeting UI, static assets
  and socket.io of a loopback SFU are proxied through the Next.js origin so
  the iframe stays same-origin.
- Call records persist with `provider = 'mirotalksfu'` on CallLog, so call
  history stays truthful regardless of which engine served the call.

## 6. Still failing? Debug checklist

1. `docker compose logs -f` — look for `ANNOUNCED_IP` / bind errors.
2. `docker compose exec mirotalksfu printenv | grep ANNOUNCED_IP` — value
   must be the HOST's LAN/public IP.
3. `ss -upln | grep 400` — mediasoup UDP sockets present?
4. Browser console (F12) on the call screen — search for
   `iceConnectionState` / `failed`. `failed` = media path blocked
   (ANNOUNCED_IP / ports / firewall). `connected` but black video =
   camera permission missing on that device.
5. Two-device test on LAN: confirm BOTH devices can open
   `https://<lan-ip>:3010` (accept cert) before testing inside the HRMS.
6. Vercel-hosted HRMS: confirm the SFU env vars exist under
   Settings → Environment Variables and the deployment was **retriggered**
   after adding them.
