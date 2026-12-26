#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
PORT="${PORT:-3000}"
HOST="${HOST:-127.0.0.1}"
WEB_DIST_INDEX="${ROOT_DIR}/apps/web/dist/index.html"
SERVER_ENTRY="${ROOT_DIR}/apps/server/dist/main.js"

if ! command -v cloudflared >/dev/null 2>&1; then
  cat >&2 <<EOF
Error: 'cloudflared' is not installed or not in PATH.

Install Cloudflare Tunnel (cloudflared):
  https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/

Or use ngrok as an alternative:
  1. Start the server: HOST=127.0.0.1 PORT=${PORT} TRUST_PROXY=true npm start
  2. In another terminal: ngrok http ${PORT}
EOF
  exit 1
fi

cd "${ROOT_DIR}"

if [[ ! -f "${WEB_DIST_INDEX}" || ! -f "${SERVER_ENTRY}" ]]; then
  echo "Build artifacts missing. Running 'npm run build'..."
  npm run build
fi

SERVER_PID=""
TUNNEL_PID=""
TUNNEL_LOG="$(mktemp)"

cleanup() {
  local exit_code=$?
  trap - SIGINT SIGTERM EXIT
  if [[ -n "${TUNNEL_PID}" ]] && kill -0 "${TUNNEL_PID}" 2>/dev/null; then
    kill "${TUNNEL_PID}" 2>/dev/null || true
    wait "${TUNNEL_PID}" 2>/dev/null || true
  fi
  if [[ -n "${SERVER_PID}" ]] && kill -0 "${SERVER_PID}" 2>/dev/null; then
    kill "${SERVER_PID}" 2>/dev/null || true
    wait "${SERVER_PID}" 2>/dev/null || true
  fi
  rm -f "${TUNNEL_LOG}"
  exit "${exit_code}"
}

trap cleanup SIGINT SIGTERM EXIT

echo "Starting Domino server on http://${HOST}:${PORT}..."
HOST="${HOST}" PORT="${PORT}" TRUST_PROXY="${TRUST_PROXY:-true}" node "${SERVER_ENTRY}" &
SERVER_PID=$!

for _ in $(seq 1 30); do
  if ! kill -0 "${SERVER_PID}" 2>/dev/null; then
    echo "Error: Domino server exited unexpectedly." >&2
    exit 1
  fi
  if node -e "fetch('http://127.0.0.1:${PORT}/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" 2>/dev/null; then
    break
  fi
  sleep 0.5
done

echo "Opening Cloudflare Quick Tunnel..."
cloudflared tunnel --url "http://127.0.0.1:${PORT}" --no-autoupdate >"${TUNNEL_LOG}" 2>&1 &
TUNNEL_PID=$!

TUNNEL_URL=""
for _ in $(seq 1 60); do
  if ! kill -0 "${TUNNEL_PID}" 2>/dev/null; then
    echo "Error: cloudflared exited unexpectedly:" >&2
    cat "${TUNNEL_LOG}" >&2
    exit 1
  fi
  TUNNEL_URL="$(grep -oE 'https://[a-zA-Z0-9.-]+\.trycloudflare\.com' "${TUNNEL_LOG}" | head -n 1 || true)"
  if [[ -n "${TUNNEL_URL}" ]]; then
    break
  fi
  sleep 0.5
done

if [[ -z "${TUNNEL_URL}" ]]; then
  echo "Error: Could not extract trycloudflare.com URL within timeout:" >&2
  cat "${TUNNEL_LOG}" >&2
  exit 1
fi

echo ""
echo "=============================================="
echo "  Domino Online Tunnel Active"
echo "=============================================="
echo "  Public URL: ${TUNNEL_URL}"
echo ""
echo "  SECURITY WARNING:"
echo "  - Anyone with this URL can access your server while the tunnel is open."
echo "  - Always set a room password when creating rooms."
echo "  - Press Ctrl+C when finished to close BOTH the tunnel and the server."
echo "=============================================="
echo ""

wait "${TUNNEL_PID}"
