# WebRTC 코브라우징 데모

상담사(PC)와 고객(모바일)이 1:1 통화 중에, 코브라우징 인스턴스(서버의 Docker 컨테이너)에 뜬 화면을 Janus로 같이 보고 같이 조작하는 데모. 공유하는 화면은 `.env`의 `SHARE_TARGET`으로 고른다: `android`(기본, 안드로이드 에뮬레이터) 또는 `chrome`(크롬 브라우저). 바꾸면 `docker compose up -d`로 서버를 다시 띄운다.
설계: `docs/superpowers/specs/2026-12-10-webrtc-cobrowsing-design.md`, 안드로이드: `docs/superpowers/specs/2026-12-16-android-emulator-share-design.md` · 시스템 구성과 현재 설정: `docs/architecture.md`

## 실행 (Windows 11 + Docker Desktop)

1. `.env.example`을 `.env`로 복사하고 `HOST_IP`에 이 PC의 LAN IP를 넣는다 (`ipconfig`의 Wi-Fi IPv4). `JANUS_SECRET`에는 아무 랜덤 문자열(예: `openssl rand -hex 16` 출력)을 넣는다. 같은 Wi-Fi 밖(Tailscale)에서도 쓰려면 `TAILSCALE_IP`에 이 PC의 Tailscale IP(`tailscale ip -4`)를 넣는다. 없으면 밖에서는 입력은 되지만 공유화면이 까맣게 나온다.
2. 인증서: Git Bash에서 `bash scripts/gen-cert.sh`
3. 방화벽 (관리자 PowerShell, 한 번만):
   ```powershell
   New-NetFirewallRule -DisplayName cobrowse-udp -Direction Inbound -Protocol UDP -LocalPort 20000-20100 -Action Allow
   New-NetFirewallRule -DisplayName cobrowse-https -Direction Inbound -Protocol TCP -LocalPort 8443 -Action Allow
   ```
4. 빌드와 실행 (공유 이미지는 `SHARE_TARGET`에 맞는 것만 있으면 된다. 안드로이드 이미지는 SDK를 받느라 처음에 10분 넘게 걸리고 약 8.5GB):
   ```bash
   docker compose --profile image build android-image   # SHARE_TARGET=android
   docker compose --profile image build browser-image   # SHARE_TARGET=chrome
   docker compose up -d --build
   ```
   안드로이드는 에뮬레이터 하드웨어 가속(KVM)이 필요하다: WSL2에서 `wsl -e ls -l /dev/kvm`이 보여야 한다. 서버를 띄우고 대기 에뮬레이터가 부팅되기까지 30~40초 걸리고, 그 전에 누른 공유는 부팅이 끝날 때까지 "시작 중…"으로 기다린다.
5. PC: `https://<HOST_IP>:8443/` → 새 상담 (`localhost`로 열면 고객 링크도 localhost가 돼서 폰에서 안 열려요). 폰(같은 Wi-Fi): 상담사 화면에 나오는 고객 링크 `https://<HOST_IP>:8443/customer.html?room=...` 열기 → 인증서 경고에서 "계속".

폰에서 `local_network_permission_missing`이 뜨면: 안드로이드 설정 → 애플리케이션 → 크롬(또는 링크를 연 앱) → 권한에서 "근처 기기/로컬 네트워크" 허용, 크롬 사이트 설정에서 "로컬 네트워크 액세스" 허용. 아이폰은 설정 → 개인정보 보호 및 보안 → 로컬 네트워크.

Janus 미디어 포트는 UDP 20000–20100 (이 PC에서 10000–10100은 다른 컨테이너가 사용 중).

## 테스트

```bash
cd server && npm test
cd web && npm test
cd android && npm test   # 에뮬레이터 없이 도는 것만 (scrcpy 형식, RTP, 입력 변환)
docker compose --profile image build browser-image && docker run --rm --entrypoint npm cobrowse-browser test   # 크롬이 필요한 테스트
```
