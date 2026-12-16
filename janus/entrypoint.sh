#!/bin/sh
set -e
[ -n "$HOST_IP" ] || { echo "HOST_IP is not set (copy .env.example to .env)" >&2; exit 1; }
[ -n "$JANUS_SECRET" ] || { echo "JANUS_SECRET is not set (see .env.example)" >&2; exit 1; }
# TAILSCALE_IP (optional): also announce the tailnet address, so devices reaching this PC over Tailscale get video
sed -e "s/\${HOST_IP}/$HOST_IP${TAILSCALE_IP:+,$TAILSCALE_IP}/" -e "s/\${JANUS_SECRET}/$JANUS_SECRET/" /etc/janus/janus.jcfg.tmpl > /etc/janus/janus.jcfg
exec janus
