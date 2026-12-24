#!/usr/bin/env bash
# Self-signed cert for the demo; phones must accept the warning once.
set -euo pipefail
cd "$(dirname "$0")/.."
HOST_IP=$(grep -E '^HOST_IP=' .env | cut -d= -f2)
[ -n "$HOST_IP" ] || { echo "set HOST_IP in .env" >&2; exit 1; }
TAILSCALE_IP=$(grep -E '^TAILSCALE_IP=' .env | cut -d= -f2 || true)
mkdir -p certs
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=cobrowse" \
  -addext "subjectAltName=IP:${HOST_IP}${TAILSCALE_IP:+,IP:$TAILSCALE_IP},DNS:localhost,IP:127.0.0.1" \
  -keyout certs/key.pem -out certs/cert.pem
echo "wrote certs/ for ${HOST_IP}${TAILSCALE_IP:+ and $TAILSCALE_IP}"
