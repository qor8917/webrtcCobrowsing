#!/usr/bin/env bash
# The trusted certificate for this PC's Tailscale name: phones only get call notifications over it (server/tls.js).
# Run again any time: Tailscale only makes a new one when the old one runs out soon. The server notices by itself.
# Every week by itself: scripts/ts-cert.sh --weekly
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${1:-}" = --weekly ]; then
  line="17 5 * * 1 $PWD/scripts/ts-cert.sh >/dev/null 2>&1 # cobrowse certificate"
  { crontab -l 2>/dev/null | grep -v '# cobrowse certificate$' || true; echo "$line"; } | crontab -
fi
name=$(tailscale status --json | python3 -c 'import json,sys; print((json.load(sys.stdin).get("CertDomains") or [""])[0])')
[ -n "$name" ] || { echo "turn on HTTPS certificates in the Tailscale admin console (DNS page)" >&2; exit 1; }
mkdir -p certs
tailscale cert --min-validity 720h --cert-file certs/ts-cert.pem --key-file certs/ts-key.pem "$name"
chmod 600 certs/ts-key.pem
echo "https://$name:8443/phone.html?as=agent"
