# WebRTC 코브라우징 데모

상담사(PC)와 고객(모바일)이 1:1 통화 중에, 코브라우징 인스턴스(서버의 Docker 컨테이너)에 뜬 크롬 화면을 Janus로 같이 보고 같이 조작하는 데모. 크롬은 NVIDIA GPU로 그리고 인코딩하며, 탭과 주소창도 크롬 것을 그대로 보여준다.
설계: `docs/superpowers/specs/2026-12-10-webrtc-cobrowsing-design.md` · 시스템 구성과 현재 설정: `docs/architecture.md`

## 실행 (리눅스 + NVIDIA GPU)

NVIDIA 드라이버 560 이상(`nvidia-drm.modeset=1`), Docker Engine, NVIDIA Container Toolkit이 필요하다. `docker run --rm --gpus all ubuntu:26.04 nvidia-smi`에 GPU가 보이면 된다. Windows(WSL2)에서는 돌지 않는다.

1. `.env.example`을 `.env`로 복사하고 `HOST_IP`에 이 PC의 LAN IP를 넣는다 (`ip -4 addr`). `JANUS_SECRET`에는 아무 랜덤 문자열(예: `openssl rand -hex 16` 출력)을 넣는다. 같은 Wi-Fi 밖(Tailscale)에서도 쓰려면 `TAILSCALE_IP`에 이 PC의 Tailscale IP(`tailscale ip -4`)를 넣는다. 없으면 밖에서는 입력은 되지만 공유화면이 까맣게 나온다. `AGENT_PASSWORD`에는 상담사가 쓸 긴 비밀번호, `SESSION_SECRET`에는 `openssl rand -hex 32` 출력을 넣는다.
2. 인증서: `bash scripts/gen-cert.sh`
3. 방화벽을 쓰면 TCP 8443과 UDP 20000-20100을 연다.
4. 빌드와 실행:
   ```bash
   # 한국에서 우분투 기본 미러가 느리면 앞에 APT_MIRROR=http://kr.archive.ubuntu.com
   docker compose --profile image build browser-image
   docker compose up -d --build
   ```
5. PC: `https://<HOST_IP>:8443/` → 상담사 비밀번호 → 새 상담 (`localhost`로 열면 고객 링크도 localhost가 돼서 폰에서 안 열려요). 폰(같은 Wi-Fi): 상담사 화면의 **설정 → 초대 링크 복사**로 복사한 링크(`https://<HOST_IP>:8443/customer.html?room=...`)를 보내서 열기 → 인증서 경고에서 "계속".

상담사 비밀번호를 바꾸려면 `.env`의 `AGENT_PASSWORD`를 고치고 `docker compose up -d server`를 실행한다. 모두 다시 로그인해야 한다. 네 자리 숫자도 되지만 Tailscale이나 같은 네트워크에서만 쓸 때다. 인터넷에 열기 전에는 긴 비밀번호로 바꾼다. 고객은 비밀번호 없이 링크로 들어온다.

공유 크롬은 이 PC와 내부망에 닿지 못한다(`firewall/`). `docker compose down`을 해도 규칙은 남는다. 지우려면 `docker compose run --rm firewall sh /rules.sh remove`.

`browser/`를 고쳤으면 이미지를 다시 빌드하고 `docker compose restart server`로 대기 컨테이너를 새로 띄운다. PC의 IP가 바뀌면 `.env`의 `HOST_IP`를 고치고 2번과 `docker compose up -d`, `docker compose restart server`를 다시 실행한다.

폰에서 `local_network_permission_missing`이 뜨면: 안드로이드 설정 → 애플리케이션 → 크롬(또는 링크를 연 앱) → 권한에서 "근처 기기/로컬 네트워크" 허용, 크롬 사이트 설정에서 "로컬 네트워크 액세스" 허용. 아이폰은 설정 → 개인정보 보호 및 보안 → 로컬 네트워크.

Janus 미디어 포트는 UDP 20000–20100.

## 테스트

```bash
cd server && npm test
cd web && npm test
# 브라우저 테스트는 GPU 이미지 안에서. renderD 번호는 /sys/class/drm/renderD*/device/vendor가 0x10de인 것
docker run --rm --init --gpus all -e NVIDIA_DRIVER_CAPABILITIES=all --device /dev/dri/renderD129 --shm-size 1g \
  --group-add $(stat -c %g /dev/dri/renderD129) --cap-drop ALL --security-opt no-new-privileges --security-opt seccomp=server/seccomp-chrome.json \
  cobrowse-browser-gpu npm test
```
