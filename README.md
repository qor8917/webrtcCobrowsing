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

고양이 사진용 AI(`photo-ai`, 이미지 8.65GB)는 4번의 `docker compose up -d --build`로 켜지지 않는다. 필요할 때만 아래 "고양이 사진"대로 따로 켠다.

## 고양이 사진 찾기 (선택)

사진 주인이 올려 둔 고양이 사진을 통화 중에 글로 찾아("작년 겨울에 하품하는 사진") 두 사람이 같이 본다. 사진과 질문은 이 PC 밖의 AI로 보내지 않는다. 구조와 제한은 `docs/architecture.md` 12절.

### 켜기

1. **주인의 계정을 먼저 만든다.** `https://<주소>:8443/phone.html?as=agent`에서 이름과, 다른 데서 쓰지 않는 긴 비밀번호로 등록한다. 공용 비밀번호를 아는 사람은 누구나 계정을 만들 수 있어서, 이름을 먼저 `.env`에 적으면 다른 사람이 그 이름으로 등록해 사진을 차지할 수 있다.
2. `.env`에 적는다.
   - `PHOTO_OWNER`: 주인의 계정 이름. 비어 있으면 기능 전체가 꺼진다.
   - `PHOTO_MODEL`: 비우면 `qwen3-vl:8b-instruct-q4_K_M`.
   - `PHOTO_AI_URL`: 비우면 이 PC의 `photo-ai`. 맥북 같은 다른 컴퓨터의 Ollama를 쓰면 `http://<Tailscale IP>:11434`. 그 컴퓨터에서 모델을 받고 `tailscale serve --bg --tcp 11434 tcp://localhost:11434`로 연다. 이때 아래 3번과 4번의 `photo-ai`는 필요 없다. 그 컴퓨터가 꺼져 있으면 사진 찾기만 안 된다.
   - `PHOTO_DIR`: 사진을 둘 폴더의 전체 경로. 비우면 `./data/photos`.
3. **모델을 받는다.** `photo-ai`는 인터넷에 나가지 못해서 스스로 받을 수 없다. 모델이 없으면 켜져 있어도 사진이 분석되지 않는다. 인터넷이 되는 임시 컨테이너로 볼륨에 받아 둔다.
   ```bash
   docker run -d --rm --name photo-model-pull -v cobrowse-photo-models:/root/.ollama ollama/ollama:0.40.26
   sleep 3; docker exec photo-model-pull ollama pull qwen3-vl:8b-instruct-q4_K_M   # PHOTO_MODEL을 바꿨으면 그 이름
   docker stop photo-model-pull
   ```
   볼륨을 Compose가 만들지 않았다는 경고가 나와도 그대로 쓰면 된다.
4. `docker compose up -d photo-ai`로 AI를 켜고, 아래 "서버만 새로 올리기"를 한다. 로그에 `photos on`이 나오면 켜진 것이다.
5. 주인이 이름으로 로그인하면 전화 목록에 [고양이 사진]이 나온다. 고양이를 먼저 등록하고 사진을 올린다. 분석은 통화가 없을 때 한 장씩 한다.

통화에서는 주인이 **자기 이름으로 로그인한** 상담사여야 버튼들 위에 "어떤 사진을 찾을까요?" 줄이 나온다. 공용 비밀번호로만 들어오면 나오지 않는다.

### 서버만 새로 올리기

이미 돌고 있는 서버를 바꿀 때 쓴다. 서버를 다시 켜면 진행 중인 통화와 공유가 모두 끊긴다. 아무도 통화하지 않을 때 한다. `--no-deps`는 방화벽을 확인하지 않으므로, 먼저 `docker compose ps`에서 janus가 켜져 있고 firewall이 healthy인지 본다.

```bash
docker tag cobrowse-server:latest cobrowse-server:before   # 지금 잘 되는 이미지를 남겨 둔다
docker compose build server
docker compose up -d --no-deps --no-build server
docker compose logs --tail 30 server
```

새 서버가 잘못되어 다시 만들 때는 **첫 줄을 다시 하지 않는다.** 남겨 둔 이미지가 잘못된 것으로 덮여 되돌릴 수 없게 된다.

되돌리기: `docker tag cobrowse-server:before cobrowse-server:latest` 다음에 `docker compose up -d --no-deps --no-build server`.

### 끄기

`.env`의 `PHOTO_OWNER`를 비우고 `docker compose up -d --no-deps --no-build server`. AI도 멈추려면 `docker compose stop photo-ai`. 올린 사진은 그대로 남는다.

### 알아 둘 것

- **백업이 없다.** 원본을 폰에서 지우지 않는다.
- 사진 폴더가 있는 디스크의 여유가 5GB보다 적으면 올리기를 거절한다.
- **사진 폴더를 NAS로 옮길 때:** 그 폴더에서 `chmod`, `fsync`(폴더에도), SQLite의 파일 잠금이 되어야 한다. NAS로 시험해 보지는 않았다. 서버를 멈추고 폴더를 통째로 옮긴 뒤 `PHOTO_DIR`을 바꾼다.
- **NAS가 연결되지 않은 채 서버가 켜지면** 빈 폴더로 보여서, 고장 표시 없이 고양이도 사진도 없는 새 화면이 나온다. 이때 등록하거나 올리지 말고, NAS를 연결한 뒤 `docker compose restart server`를 한다(통화가 끊긴다).
- **`owner` 파일:** 사진 폴더의 `owner`에는 처음 들어온 주인 계정의 번호가 있어서, 나중에 같은 이름으로 만든 계정은 사진을 보지 못한다. 주인이 계정을 잃고 다시 만들었을 때만 이 파일을 손으로 지운다. 지우고 나서 그 이름으로 먼저 들어온 계정이 새 주인이 되므로, 그 이름의 계정이 주인의 것인지 먼저 확인한다.

## 테스트

```bash
cd server && npm test
cd web && npm test
# 브라우저 테스트는 GPU 이미지 안에서. renderD 번호는 /sys/class/drm/renderD*/device/vendor가 0x10de인 것
docker run --rm --init --gpus all -e NVIDIA_DRIVER_CAPABILITIES=all --device /dev/dri/renderD129 --shm-size 1g \
  --group-add $(stat -c %g /dev/dri/renderD129) --cap-drop ALL --security-opt no-new-privileges --security-opt seccomp=server/seccomp-chrome.json \
  cobrowse-browser-gpu npm test
```
