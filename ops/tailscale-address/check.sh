#!/bin/sh
# After a restart of this PC Tailscale can say it is connected while its address is not on the network interface: then nobody
# reaches the server from outside (the proxy answers 502). Only a restart of tailscaled puts the address there.
# Looks for up to three minutes after the start; restarts it at most three times, and only when the address is really missing.
PAUSE=${PAUSE:-5}
missing=0 fine=0 restarts=0 n=0
while [ $n -lt 36 ]; do
  n=$((n + 1))
  sleep "$PAUSE"
  want=$(tailscale ip -4 2>/dev/null | head -n 1)
  # not connected (yet), logged out, or turned off on purpose: nothing to mend
  if [ -z "$want" ] || ! tailscale status >/dev/null 2>&1; then missing=0 fine=0; continue; fi
  if ip -4 -o addr show dev tailscale0 2>/dev/null | grep -qF " $want/"; then
    missing=0 fine=$((fine + 1))
    [ $fine -ge 6 ] && { echo "the address is there, after $restarts restarts"; exit 0; } # it stayed for half a minute
    continue
  fi
  fine=0 missing=$((missing + 1))
  [ $missing -lt 3 ] && continue
  [ $restarts -ge 3 ] && { echo "the address is still missing after $restarts restarts"; exit 1; }
  restarts=$((restarts + 1)) missing=0
  echo "the address is missing: restarting tailscaled ($restarts)"
  systemctl restart tailscaled
done
echo "gave up waiting for Tailscale to connect and stay connected"
exit 1
