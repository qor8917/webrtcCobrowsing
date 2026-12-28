#!/bin/sh
# sudo sh ops/tailscale-address/install.sh          registers it, and runs it once now
# sudo sh ops/tailscale-address/install.sh remove   takes it out again
set -e
[ "$(id -u)" = 0 ] || { echo "앞에 sudo 를 붙여 실행해 주세요"; exit 1; }
if [ "$1" = remove ]; then
  systemctl disable tailscale-address.service
  rm -f /etc/systemd/system/tailscale-address.service /usr/local/sbin/tailscale-address-check
  systemctl daemon-reload
  echo "뺐어요"; exit 0
fi
cd "$(dirname "$0")"
install -o root -g root -m 755 check.sh /usr/local/sbin/tailscale-address-check
install -o root -g root -m 644 tailscale-address.service /etc/systemd/system/tailscale-address.service
systemctl daemon-reload
systemctl enable tailscaled.service tailscale-address.service
echo "등록했어요. 지금 한 번 확인할게요 (1~2분 걸려요)"
if systemctl start tailscale-address.service; then echo "정상: Tailscale 주소가 붙어 있어요"; else echo "아직 안 돼요. 이 화면을 그대로 알려 주세요"; fi
journalctl -u tailscale-address.service -n 5 --no-pager -o cat
