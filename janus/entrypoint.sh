#!/bin/sh
set -e
[ -n "$HOST_IP" ] || { echo "HOST_IP is not set (copy .env.example to .env)" >&2; exit 1; }
sed "s/\${HOST_IP}/$HOST_IP/" /etc/janus/janus.jcfg.tmpl > /etc/janus/janus.jcfg
exec janus
