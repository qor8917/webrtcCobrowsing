#!/bin/sh
set -e
[ -n "$JANUS_SECRET" ] || { echo "JANUS_SECRET is not set (see .env.example)" >&2; exit 1; }
sed -e "s/\${JANUS_SECRET}/$JANUS_SECRET/" /etc/janus/janus.jcfg.tmpl > /etc/janus/janus.jcfg
# Janus does not start when it cannot look its internet address up. After a boot the internet may take a while; without any,
# the LAN still works.
i=0
until getent hosts stun.l.google.com >/dev/null; do
  i=$((i + 1))
  [ $i -lt 15 ] || { echo "no internet: calls work on the LAN and the tailnet only, until a restart" >&2; sed -i '/stun_/d' /etc/janus/janus.jcfg; break; }
  sleep 2
done
exec janus
