#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════
#  MiroTalk SFU setup for 3Boxes HRMS — one command, zero guesswork.
#
#  What it does:
#    1. Detects the correct ANNOUNCED_IP (never blank / 0.0.0.0 / 172.x.x.x)
#       - single-machine mode  → 127.0.0.1
#       - LAN mode             → your host LAN IPv4 (e.g. 192.168.1.50)
#       - public mode          → your VPS public IPv4
#    2. Writes mirotalk/.env with strong generated secrets
#    3. Opens the OS firewall for 3010/tcp + 40000-40100 udp/tcp (best effort)
#    4. Starts the container and VERIFIES: UI reachable, media ports listening
#    5. Prints the exact MIROTALK_URL / MIROTALK_API_KEY lines to paste into
#       the HRMS backend .env (or Vercel Environment Variables)
#
#  Usage:
#    bash mirotalk/setup.sh                # interactive (asks which mode)
#    bash mirotalk/setup.sh --local        # browser on the same machine
#    bash mirotalk/setup.sh --lan          # other devices on the Wi-Fi/LAN
#    bash mirotalk/setup.sh --public       # public server / VPS
#    bash mirotalk/setup.sh --ip 192.168.1.50   # force a specific IP
#    bash mirotalk/setup.sh --hrms-url https://test-marqaitech-mocha.vercel.app
# ═══════════════════════════════════════════════════════════════════════════
set -euo pipefail

cd "$(dirname "$0")"   # always operate inside mirotalk/

C_OK='\033[0;32m'; C_WARN='\033[1;33m'; C_ERR='\033[0;31m'; C_INFO='\033[0;36m'; C_BOLD='\033[1m'; C_OFF='\033[0m'
info()  { printf "${C_INFO}▸${C_OFF} %s\n" "$1"; }
ok()    { printf "${C_OK}✔${C_OFF} %s\n" "$1"; }
warn()  { printf "${C_WARN}⚠ ${C_OFF} %s\n" "$1"; }
fail()  { printf "${C_ERR}✖ %s${C_OFF}\n" "$1"; exit 1; }

# ── Parse flags ─────────────────────────────────────────────────────────────
MODE=""            # local | lan | public | custom
FORCED_IP=""
HRMS_URL=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --local)  MODE="local"  ;;
    --lan)    MODE="lan"    ;;
    --public) MODE="public" ;;
    --ip)     MODE="custom"; FORCED_IP="${2:?--ip needs a value}"; shift ;;
    --hrms-url) HRMS_URL="${2:?--hrms-url needs a value}"; shift ;;
    *)        fail "Unknown option: $1 (use --local | --lan | --public | --ip <addr> | --hrms-url <url>)" ;;
  esac
  shift
done

# ── IP detection helpers ────────────────────────────────────────────────────

# Primary LAN IPv4 of this host (the address other LAN devices reach us on).
detect_lan_ip() {
  local ip=""
  if command -v ip >/dev/null 2>&1; then
    # Route-based: the source IP the kernel would use to reach the internet.
    ip=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1)}}' | head -1)
  fi
  if [[ -z "$ip" ]] && command -v hostname >/dev/null 2>&1; then
    # First non-loopback IPv4 from hostname -I.
    ip=$(hostname -I 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ && $i !~ /^127\./){print $i; exit}}')
  fi
  if [[ -z "$ip" ]] && command -v ipconfig >/dev/null 2>&1; then
    ip=$(ipconfig getifaddr en0 2>/dev/null || true)
  fi
  echo "$ip"
}

# Public IPv4 as seen from the internet (works on VPS with 1:1 NAT too).
detect_public_ip() {
  local ip=""
  for src in https://api.ipify.org https://ifconfig.me https://icanhazip.com; do
    ip=$(curl -4 -s --max-time 5 "$src" 2>/dev/null | tr -d '[:space:]' || true)
    [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && { echo "$ip"; return; }
    ip=""
  done
  echo "$ip"
}

# The docker0/bridge subnet must NEVER be announced to browsers.
is_docker_internal_ip() {
  [[ "$1" =~ ^172\.(1[6-9]|2[0-9]|3[0-1])\. ]] && return 0
  return 1
}

validate_announced_ip() {
  local ip="$1"
  [[ -z "$ip" ]] && fail "ANNOUNCED_IP is EMPTY — this is the #1 cause of 'ICE connection failed'. Re-run with a mode flag."
  [[ "$ip" == "0.0.0.0" ]] && fail "ANNOUNCED_IP=0.0.0.0 is invalid — browsers cannot connect to it."
  [[ "$ip" =~ ^127\. ]] && [[ "$MODE" != "local" ]] && \
    warn "ANNOUNCED_IP=$ip is loopback — only reachable from THIS machine. Use --lan or --public for other devices."
  if is_docker_internal_ip "$ip"; then
    fail "ANNOUNCED_IP=$ip is a Docker internal bridge IP (172.16-31.x.x). Browsers outside the container can NEVER reach it. Use the HOST's LAN or public IP instead."
  fi
}

# ── Choose ANNOUNCED_IP ─────────────────────────────────────────────────────
if [[ "$MODE" == "custom" ]]; then
  ANNOUNCED_IP="$FORCED_IP"
elif [[ "$MODE" == "local" ]]; then
  ANNOUNCED_IP="127.0.0.1"
elif [[ "$MODE" == "public" ]]; then
  info "Detecting this server's PUBLIC IPv4…"
  ANNOUNCED_IP=$(detect_public_ip)
  [[ -z "$ANNOUNCED_IP" ]] && fail "Could not auto-detect the public IP. Run again with: bash setup.sh --ip <public-ipv4>"
elif [[ "$MODE" == "lan" ]]; then
  info "Detecting this host's LAN IPv4…"
  ANNOUNCED_IP=$(detect_lan_ip)
  [[ -z "$ANNOUNCED_IP" ]] && fail "Could not auto-detect the LAN IP. Run again with: bash setup.sh --ip <lan-ipv4>  (find it with: ip -4 addr show)"
else
  # ── Interactive mode ──────────────────────────────────────────────────────
  echo ""
  printf "${C_BOLD}Where will the browsers connect from?${C_OFF}\n"
  echo "  1) Same machine only (localhost testing)        → ANNOUNCED_IP=127.0.0.1"
  LAN_IP_DETECTED=$(detect_lan_ip)
  PUB_IP_DETECTED=$(detect_public_ip)
  echo "  2) Other devices on this Wi-Fi / LAN            → ANNOUNCED_IP=${LAN_IP_DETECTED:-<auto-detect failed>}"
  echo "  3) Public server / VPS                          → ANNOUNCED_IP=${PUB_IP_DETECTED:-<auto-detect failed>}"
  read -rp "Choose 1/2/3 [default 2]: " choice
  case "${choice:-2}" in
    1) MODE="local";  ANNOUNCED_IP="127.0.0.1" ;;
    2) MODE="lan";    ANNOUNCED_IP="$LAN_IP_DETECTED" ;;
    3) MODE="public"; ANNOUNCED_IP="$PUB_IP_DETECTED" ;;
    *) fail "Invalid choice." ;;
  esac
  [[ -z "$ANNOUNCED_IP" ]] && fail "Could not auto-detect the IP for the chosen mode. Run again with: bash setup.sh --ip <ipv4>"
fi

validate_announced_ip "$ANNOUNCED_IP"
ok "ANNOUNCED_IP = $ANNOUNCED_IP"

# ── Secrets ─────────────────────────────────────────────────────────────────
if [[ -f .env ]] && grep -qE '^API_KEY_SECRET=(mirotalksfu_default_secret)?\s*$' .env 2>/dev/null; then
  : # placeholder value — regenerate below
fi
if command -v openssl >/dev/null 2>&1; then
  API_KEY_SECRET=$(openssl rand -hex 24)
  SESSION_SECRET=$(openssl rand -hex 24)
else
  API_KEY_SECRET=$(head -c 48 /dev/urandom | od -An -tx1 | tr -d ' \n')
  SESSION_SECRET=$(head -c 48 /dev/urandom | od -An -tx1 | tr -d ' \n')
fi

# Reuse an existing strong API key if this .env was already set up before.
if [[ -f .env ]]; then
  EXISTING_KEY=$(grep -E '^API_KEY_SECRET=' .env | cut -d= -f2- || true)
  if [[ -n "$EXISTING_KEY" && "$EXISTING_KEY" != "mirotalksfu_default_secret" && ${#EXISTING_KEY} -ge 24 ]]; then
    API_KEY_SECRET="$EXISTING_KEY"
    info "Reusing the existing API key from mirotalk/.env"
  fi
fi

# ── USERS_API_ENDPOINT (participant validation against the HRMS) ────────────
if [[ -z "$HRMS_URL" ]]; then
  read -rp "HRMS base URL the SFU validates users against (Enter = http://localhost:3000): " HRMS_URL
fi
HRMS_URL="${HRMS_URL:-http://localhost:3000}"
HRMS_URL="${HRMS_URL%/}"
USERS_API_ENDPOINT="${HRMS_URL}/api/meetings/verify-user"

# ── Write .env ──────────────────────────────────────────────────────────────
cat > .env <<EOF
# Generated by mirotalk/setup.sh on $(date '+%Y-%m-%d %H:%M:%S')
HOST=0.0.0.0
PORT=3010
ANNOUNCED_IP=${ANNOUNCED_IP}
RTC_MIN_PORT=40000
RTC_MAX_PORT=40100
API_KEY_SECRET=${API_KEY_SECRET}
SESSION_SECRET=${SESSION_SECRET}
JWT_KEY=${SESSION_SECRET}
HOST_USERS_FROM_DB=true
USERS_API_ENDPOINT=${USERS_API_ENDPOINT}
USERS_API_SECRET=${API_KEY_SECRET}
TURN_SERVER=
TURN_USERNAME=
TURN_PASSWORD=
TURN_PUBLIC_IP=
TURN_PORT=
HTTPS=false
CERTIFICATE_PATH=
KEY_PATH=
LOG_LEVEL=debug
LOG_PRETTY=false
EOF
ok "mirotalk/.env written (ANNOUNCED_IP=${ANNOUNCED_IP})"

# ── Firewall (best effort — exact commands printed either way) ──────────────
FW_COMMANDS=""
if command -v ufw >/dev/null 2>&1; then
  FW_COMMANDS="ufw allow 3010/tcp && ufw allow 40000:40100/udp && ufw allow 40000:40100/tcp && ufw reload"
elif command -v firewall-cmd >/dev/null 2>&1; then
  FW_COMMANDS="firewall-cmd --permanent --add-port=3010/tcp --add-port=40000-40100/udp --add-port=40000-40100/tcp && firewall-cmd --reload"
else
  FW_COMMANDS="iptables -A INPUT -p udp --dport 40000:40100 -j ACCEPT && iptables -A INPUT -p tcp --dport 40000:40100 -j ACCEPT && iptables -A INPUT -p tcp --dport 3010 -j ACCEPT"
fi

echo ""
printf "${C_BOLD}Firewall — WebRTC media needs these open or every call fails with ICE errors:${C_OFF}\n"
echo "  ${FW_COMMANDS}"
warn "Also open the SAME ports in your cloud provider's security group / firewall panel (AWS EC2, DigitalOcean, GCP, Azure…). Security-group blocks are invisible to ufw/firewalld."

if [[ "${SKIP_FIREWALL:-0}" != "1" ]]; then
  read -rp "Apply the firewall rule(s) now? [y/N]: " apply_fw
  if [[ "${apply_fw:-n}" =~ ^[Yy]$ ]]; then
    if command -v ufw >/dev/null 2>&1; then
      ufw allow 3010/tcp >/dev/null 2>&1 && ufw allow 40000:40100/udp >/dev/null 2>&1 && ufw allow 40000:40100/tcp >/dev/null 2>&1 && ufw reload >/dev/null 2>&1 \
        && ok "ufw rules applied" || warn "ufw needs root (sudo). Run the printed commands manually."
    elif command -v firewall-cmd >/dev/null 2>&1; then
      firewall-cmd --permanent --add-port=3010/tcp --add-port=40000-40100/udp --add-port=40000-40100/tcp >/dev/null 2>&1 && firewall-cmd --reload >/dev/null 2>&1 \
        && ok "firewalld rules applied" || warn "firewalld needs root (sudo). Run the printed commands manually."
    else
      warn "No ufw/firewalld found — run the iptables commands printed above (with sudo)."
    fi
  fi
fi

# ── Stage mode: keep custom/Room.html in sync with THIS image's Room.html ──
#    (Issue 1 — Teams-style presentation stage: screen share full-screen,
#    camera tiles stacked in the left corner. See mirotalk/custom/stage-mode.css.)
#    The repo ships a patched Room.html, but YOUR image version is authoritative:
#    extract it from the running container and inject the stage-mode.css <link>
#    so client HTML/JS never skew. In-place write (cat >) preserves the inode —
#    bind-mounts of single files break on sed -i / rename.
refresh_stage_mode_html() {
  local tmp="$(mktemp)"
  if docker cp mirotalksfu:/src/public/views/Room.html "$tmp" >/dev/null 2>&1; then
    if ! grep -q 'stage-mode.css' "$tmp"; then
      sed 's#<link rel="stylesheet" href="../css/VideoGrid.css" />#<link rel="stylesheet" href="../css/VideoGrid.css" />\n        <link rel="stylesheet" href="../css/stage-mode.css" />\n        <script defer src="../js/stage-mode.js"></script>#' \
        "$tmp" > "${tmp}.patched" && mv "${tmp}.patched" "$tmp"
    fi
    mkdir -p custom
    cat "$tmp" > custom/Room.html
    rm -f "$tmp"
    ok "custom/Room.html refreshed from the running container (stage-mode.css + stage-mode.js injected)"
    return 0
  fi
  rm -f "$tmp"
  return 1
}

# ── Start the container ─────────────────────────────────────────────────────
echo ""
if command -v docker >/dev/null 2>&1; then
  if docker compose version >/dev/null 2>&1; then COMPOSE="docker compose"; elif command -v docker-compose >/dev/null 2>&1; then COMPOSE="docker-compose"; else fail "Docker is installed but 'docker compose'/'docker-compose' is not available."; fi
  info "Starting MiroTalk SFU (${COMPOSE})…"
  $COMPOSE up -d || fail "docker compose up failed — run: cd mirotalk && $COMPOSE up --build"
  # Sync the stage-mode Room.html with this exact image, then recreate so the
  # bind mount picks it up (single-file bind mounts pin the inode at start).
  if refresh_stage_mode_html; then
    $COMPOSE up -d --force-recreate >/dev/null 2>&1 || true
  else
    warn "Could not extract Room.html from the container (container still booting?) — the committed fallback custom/Room.html is mounted. Re-run setup.sh later to re-sync."
  fi
else
  warn "Docker not found. Install Docker, then run: cd mirotalk && docker compose up -d"
  warn "Or run from source: git clone https://github.com/miroslavpejic85/mirotalksfu && cd mirotalksfu && npm install && npm start  (copy this .env into that repo)"
fi

# ── Verification ────────────────────────────────────────────────────────────
echo ""
info "Verifying…"
sleep 3
if curl -s --max-time 8 -o /dev/null -w '%{http_code}' "http://127.0.0.1:3010/" | grep -q "200\|302"; then
  ok "SFU UI/API reachable on http://127.0.0.1:3010"
else
  warn "SFU not answering on 127.0.0.1:3010 yet — check logs: cd mirotalk && docker compose logs -f"
fi
if command -v ss >/dev/null 2>&1; then
  UDP_COUNT=$(ss -upln 2>/dev/null | grep -cE ':400[0-9]{2}\b' || true)
  [[ "${UDP_COUNT:-0}" -gt 0 ]] && ok "mediasoup is listening on UDP 40000-40100 (${UDP_COUNT} sockets)" \
    || warn "No UDP 40000-40100 sockets visible — if the container just started, wait a few seconds; otherwise check 'docker compose logs'."
elif command -v netstat >/dev/null 2>&1; then
  netstat -upln 2>/dev/null | grep -q ":400" && ok "mediasoup is listening on UDP 40000-40100" \
    || warn "No UDP 40000-40100 sockets visible yet."
fi

# ── Print the HRMS-side configuration to paste ──────────────────────────────
echo ""
printf "${C_BOLD}═══════ Paste into the HRMS backend .env (local) or Vercel → Settings → Environment Variables ═══════${C_OFF}\n"
if [[ "$MODE" == "local" ]]; then
  MIROTALK_URL="http://localhost:3010"
else
  MIROTALK_URL="http://${ANNOUNCED_IP}:3010"
fi
cat <<EOF
MIROTALK_URL=${MIROTALK_URL}
MIROTALK_API_KEY=${API_KEY_SECRET}
EOF
echo ""
warn "If the HRMS is served over HTTPS (e.g. ${HRMS_URL} on Vercel), an http:// SFU URL will be BLOCKED by the browser as mixed content."
echo "  → Put Caddy/nginx TLS in front of the SFU and use MIROTALK_URL=https://… (see mirotalk/README.md → HTTPS)."
echo ""
printf "${C_BOLD}═══════ Restart after ANY future .env change (ANNOUNCED_IP included) ═══════${C_OFF}\n"
echo "  cd mirotalk && docker compose down && docker compose up -d"
echo ""
ok "Setup complete. Announced IP: ${ANNOUNCED_IP} — verify a call between two devices."
