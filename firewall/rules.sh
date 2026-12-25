#!/bin/sh
# People from outside drive the shared Chrome, which runs on this PC. Its network (docker-compose.yml `browsers`) may go
# to the internet and to our own two containers on it, not to this PC, the LAN, Tailscale or other containers.
# Runs in the host's network namespace and only ever matches what comes in from that one bridge. The rules stay when
# this container stops: `rules.sh remove` takes them out. In Chrome's address policy a name for a private IP would get by.
BR=${BRIDGE:?}
ipt() { iptables -w 5 "$@"; }

jump() { ipt -C "$1" -i "$BR" -j "$2" 2>/dev/null || ipt -I "$1" -i "$BR" -j "$2"; }

apply() {
  # one transaction: the chains are refilled without a moment when they are empty
  iptables-restore -w 5 --noflush <<RULES || return 1
*filter
:COBROWSE-OUT - [0:0]
:COBROWSE-HOST - [0:0]
# a port this PC publishes, reached at any of its addresses (Docker has rewritten the destination by now)
-A COBROWSE-OUT -m conntrack --ctstate DNAT --ctdir ORIGINAL -j REJECT
# the server and Janus, on the same bridge (passes here when br_netfilter is on)
-A COBROWSE-OUT -o $BR -j RETURN
-A COBROWSE-OUT -d 10.0.0.0/8 -j REJECT
-A COBROWSE-OUT -d 172.16.0.0/12 -j REJECT
-A COBROWSE-OUT -d 192.168.0.0/16 -j REJECT
-A COBROWSE-OUT -d 100.64.0.0/10 -j REJECT
-A COBROWSE-OUT -d 169.254.0.0/16 -j REJECT
-A COBROWSE-OUT -d 224.0.0.0/4 -j DROP
-A COBROWSE-HOST -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
-A COBROWSE-HOST -j REJECT
COMMIT
RULES
  jump DOCKER-USER COBROWSE-OUT && jump INPUT COBROWSE-HOST || return 1
  # the network has no IPv6; its link-local addresses must not be a way in either
  ip6tables -w 5 -C INPUT -i "$BR" -j DROP 2>/dev/null || ip6tables -w 5 -I INPUT -i "$BR" -j DROP
}

case "$1" in
  check) ipt -C DOCKER-USER -i "$BR" -j COBROWSE-OUT && ipt -C INPUT -i "$BR" -j COBROWSE-HOST && ipt -C COBROWSE-HOST -j REJECT ;;
  remove)
    ipt -D DOCKER-USER -i "$BR" -j COBROWSE-OUT; ipt -D INPUT -i "$BR" -j COBROWSE-HOST; ip6tables -w 5 -D INPUT -i "$BR" -j DROP
    for c in COBROWSE-OUT COBROWSE-HOST; do ipt -F $c; ipt -X $c; done ;;
  *)
    trap 'exit 0' TERM INT
    # again and again: Docker rebuilds its chains when it restarts
    while :; do apply || echo "rules not applied, trying again"; sleep 30 & wait $!; done ;;
esac
