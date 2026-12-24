# GPU 제로카피 크롬 코브라우징 인스턴스 (`chrome-gpu` 타깃)

> **이후 바뀐 것 (2026-12-24):** 이 방식만 남기고 `chrome`, `android` 모드와 `SHARE_TARGET`을 지웠어요. 입력은 CDP 대신 컴포지터에 직접 넣고, HTML 탭 바·주소창 대신 크롬 UI를 그대로 보여줘요. `Dockerfile.gpu`는 `Dockerfile`, `stream.js`는 `audio.js`가 됐어요. 아래는 그 전까지의 계획과 기록이고, 지금 구조는 [architecture.md](../architecture.md)에 있어요.

## Context
지금 크롬 모드는 Xvfb + SwiftShader(CPU 렌더) + ffmpeg `x11grab` → `libx264`(CPU 인코딩)이라 합성·캡처·인코딩이 전부 CPU예요.
안드로이드 모드도 GPU 렌더링까지만 되고 인코딩은 게스트 소프트웨어예요.
목표는 **크롬 렌더 → 컴포지터 합성 → H.264 인코딩까지 전부 GPU 메모리 안에서** 처리하고, CPU에는 압축된 H.264 바이트만 닿게 하는 세 번째 타깃이에요.

결정된 것 (사용자 답변):
- 실행 환경: **리눅스 네이티브 + 컨테이너**(이 PC 듀얼부팅 Ubuntu 또는 별도 리눅스 서버, NVIDIA GPU).
  Windows Home + WSL2에서는 GPU가 D3D12 가상화로만 들어와서, 컴포지터(Mesa d3d12)와 NVENC 사이에 복사 없이 넘길 방법이 없어요(CUDA-GL interop, dmabuf 없음).
- 공유 범위: **크롬 창 하나만 전체 화면**(키오스크). 데스크톱 환경은 없음.


진행 순서 (사용자 결정): **리눅스를 먼저 준비하고, 리눅스에 설치한 Claude Code에서 0단계(스파이크)부터** 진행해요. Windows에서는 코드를 미리 쓰지 않았어요.

## 현재 상황 (2026-12-24)
- 개발 PC: MSI Bravo 17 D7VF (RTX 4060 Laptop + AMD 내장 GPU), Windows 11 Home에 **Ubuntu 26.04.1 LTS 듀얼부팅 설치 완료**. NVIDIA 드라이버 620.73.04, `nvidia-drm.modeset=Y`, Docker 29.10.2, NVIDIA Container Toolkit 1.20.3.
- Windows 쪽 코브라우징(안드로이드·크롬 타깃)은 브랜치 `feat/android-emulator`에 커밋돼 있어요.
- 0단계 스파이크 통과 (아래 결과), 1단계 이미지 작성. 2단계 파이프라인 제어 완료. 3·4단계 크롬 실행 옵션과 에이전트 연결 완료. 5단계 서버까지 완료, 로컬에서 두 브라우저로 실제 공유 확인. 비교 측정과 6단계 문서까지 완료: 결과는 [architecture.md 11절](../architecture.md#11-gpu-화면-파이프라인). 남은 일: 실제 폰과 소리 확인.
- 리눅스에는 `.env`(HOST_IP, JANUS_SECRET)와 `certs/`가 없어요(git에 안 올림). 새로 만들어야 해요.

## 구조
세션마다 컨테이너 `cobrowse-browser-gpu` 하나:

```
크롬 (Wayland 클라이언트, GPU 래스터, EGL/NVIDIA)
   │ dmabuf (GPU 메모리)
waylanddisplaysrc  ← 헤드리스 Wayland 컴포지터를 GStreamer 소스로 (games-on-whales/gst-wayland-display, Smithay)
   │ video/x-raw(memory:CUDAMemory)  — EGL↔CUDA, GPU 안에서만
valve(공유 전엔 drop) → nvh264enc (NVENC, CUDA 모드, baseline, 1.5Mbps, GOP 1초) → rtph264pay → udpsink → Janus 마운트포인트
```
- 입력: 지금처럼 CDP (`browser/input.js` `handleInput`, `browser/tabs.js` `Tabs`) — 화면 방식과 무관해서 그대로 재사용.
- 소리: 지금처럼 pulseaudio + ffmpeg Opus (`browser/stream.js` `audioArgs`, `startStream`) — CPU 부담 작음.
- 서버·Janus·웹: 그대로. 웹은 `target !== 'android'`면 크롬 UI라 수정 없음 (`web/cobrowse.js:200`).
- 대기 풀: 컴포지터와 크롬은 대기 중에도 떠 있고, `valve drop=true`라 인코딩은 안 함 → claim 때 크기·목적지 설정 후 열기.

## 단계

### 0. 스파이크 (리눅스에서, 먼저) — 통과 (2026-12-24)
gst-wayland-display가 실제로 되는지 확인해요. 안 되면 대안으로 바꿔요.
- 확인: 크롬이 WebGL 페이지를 띄운 상태에서 `GST_DEBUG=*:3,GST_CAPS:4`로 인코더 입력 caps가 `memory:CUDAMemory`인지(중간에 시스템 메모리 없음), `nvidia-smi dmon -s u`의 enc% > 0, 컨테이너 CPU.
- 확인: 실행 중 크기 바꾸기(capsfilter 변경 → 재협상)에 컴포지터와 크롬이 따라오는지.
- 대안(위가 안 될 때): sway 헤드리스(`swaymsg output ... mode`로 크기 변경) + xdg-desktop-portal-wlr + `pipewiresrc`(dmabuf) → `glupload` → `cudaupload` → `nvh264enc`. GPU 안에서만 복사, CPU 복사 없음.

**결과** (RTX 4060 Laptop, 드라이버 620.73.04, Chrome 159, GStreamer 1.28.2, gst-wayland-display `bad0b4d`, WebGL 애니메이션 24fps). gst-wayland-display로 가고, sway 대안은 쓰지 않아요.
- 크롬 → 컴포지터: `wl_surface.attach` 822번 중 820번이 dmabuf, 명시적 동기화(`linux-drm-syncobj-v1`) 동작.
- 컴포지터 → 인코더: 인코더 입력 caps가 `video/x-raw(memory:CUDAMemory), format=BGRA`, 사이에 변환 요소 없음. 소스에 `CuMemcpy2DAsync`가 있어 GPU 메모리 안에서 복사가 있는 것으로 보여요(CPU는 안 거침).
- NVENC: valve 닫힘 0%, 열림 1~4%. 출력 24fps, 약 1.5~1.6Mbps, Constrained Baseline.
- 컨테이너 CPU: 코어 1개의 19~46% (크롬을 막 띄운 초반이 높고 이후 약 20%).
- 크기 변경: capsfilter의 caps만 바꾸면 페이지가 27~50ms 만에 따라옴 (1280×720 → 720×1280 → 1920×1080).
- valve가 닫혀 있어도 크롬은 계속 그려요: 애니메이션 페이지로 CPU 약 30%. 대기 인스턴스는 빈 페이지라 이보다 낮을 텐데 아직 안 쟀어요.
- 제약: `--force-device-scale-factor=2`면 화면이 왼쪽 위 1/4에만 나와요(컴포지터 출력 배율이 1). 지금은 `agent.js`의 `DPR = 1`이라 괜찮아요.
- 아직 안 잰 것: 기존 CPU 방식과의 비교, 화면 지연, 소리·입력, Janus 연결.

### 1. 이미지 — `browser/Dockerfile.gpu` (새 파일) — 완료 (2026-12-24)
- Ubuntu 26.04 기반 (플러그인에 GStreamer 1.28+와 libwayland 1.23+가 필요한데 24.04에는 없음; plugins-bad의 nvcodec, python3-gi), Google Chrome, pulseaudio, ffmpeg(소리용), 폰트 — 기존 `browser/Dockerfile`과 같은 구성.
- gst-wayland-display는 Rust 빌더 스테이지에서 `cargo build --release --features cuda`로 빌드해 `.so`만 복사 (커밋 고정, `cargo-c` 불필요).
- `COPY . .`로 기존 browser 코드를 그대로 씀.

### 2. 파이프라인 제어 — `browser/gpu/pipeline.py` + `browser/compositor.js` (새 파일) — 완료 (2026-12-24)
- `pipeline.py`: PyGObject로 위 파이프라인을 띄우고, stdin JSON 한 줄씩 받음: `{"size":[w,h]}`(capsfilter 변경), `{"dest":[host,port]}`(udpsink 설정 후 valve 열기). Wayland 소켓이 생기면 stdout에 `ready <소켓 이름>`.
- 렌더 노드: `/sys/class/drm/renderD*/device/vendor == 0x10de`인 것 (노트북은 AMD 내장 GPU 노드도 있어서 골라야 함).
- `compositor.js`: `startCompositor({width,height})` → `{ display, start({host,port}), resize(w,h), stop() }` (`display`는 크롬의 `WAYLAND_DISPLAY`). 죽으면 컨테이너 종료(크롬이 Wayland 연결을 잃으므로) — `browser.on('disconnected')`와 같은 방식.
- 인코더 설정은 `stream.js`의 x264 설정에 맞춤: VBR 품질 28, 최대 1.5Mbps, 버퍼 500kbit, 1초마다 키프레임. x264의 CRF 28과 화질이 같다는 뜻은 아니라서, 화질은 검증 4에서 같이 비교.
- `test/pipeline.gpu.test.js`는 실제 GPU로 RTP(크기, 키프레임 간격, 패킷 크기)를 확인하고, GPU 이미지가 아니면 건너뜀.

### 3. 크롬 실행 — `browser/chrome.js` `launchChrome` — 완료 (2026-12-24)
- `wayland` 옵션(컴포지터 소켓 이름)을 주면: `--ozone-platform=wayland`, `--enable-gpu-rasterization`, `--ignore-gpu-blocklist`, `--enable-zero-copy`, `WAYLAND_DISPLAY`/`XDG_RUNTIME_DIR` 환경변수. `--enable-unsafe-swiftshader`와 `DISPLAY`는 GPU일 때 뺌.

### 4. 에이전트 — `browser/agent.js` — 완료 (2026-12-24)
- `GPU = env.GPU_PIPELINE === '1'`
- 시작: GPU면 `startDisplay()` 대신 `startCompositor()`
- claim: `startStream(ffmpegArgs)` 대신 `comp.start()`
- `resize`: `stream.restart` 대신 `comp.resize`
- 나머지(Tabs, natives, 입력, 소리)는 그대로.
- 마우스 커서: 컴포지터가 시작 후 5초 동안 화면 가운데에 커서를 그리고 끄는 옵션이 없어서, `Dockerfile.gpu`가 플러그인 소스 한 줄을 바꿔 끔. 플러그인 커밋을 올릴 때 이 줄이 바뀌었으면 빌드가 실패함.
- 테스트: GPU 이미지에서는 기존 크롬 테스트도 컴포지터 위에서 돌고, `test/agent.gpu.test.js`가 claim → 영상 → 터치 → 회전 → 컴포지터 종료를 확인.
- 공유를 여는 순간의 첫 프레임은 검은색일 수 있음(크롬이 새 크기로 그리기 전).

### 5. 서버 — 완료 (2026-12-24)
- `server/targets.js`:
  - `'chrome-gpu'` 추가: image `cobrowse-browser-gpu`, `gpu: 'nvidia'`, memory 2GB, cpus 4, shm 1GB, poolSize 2, maxShares 3, 타임아웃은 chrome과 같음.
  - GeForce NVENC 동시 세션 상한 때문에 maxShares는 작게.
  - android는 `gpu: ... && 'wsl'`로 종류 표시.
  - `resolveTarget` 오류 메시지는 TARGETS 키 목록으로.
- `server/docker.js` `containerSpec`:
  - `'wsl'`이면 지금과 같아요.
  - `'nvidia'`이면:
    - `DeviceRequests [{Count:-1, Capabilities:[['gpu']]}]`
    - `Env NVIDIA_DRIVER_CAPABILITIES=all`, `GPU_PIPELINE=1`
    - `Devices`: `/dev/dri` 렌더 노드 (`GPU_RENDER_NODE`, 기본값 없이 vendor `0x10de`로 찾은 값을 넣음: 이 PC는 `renderD129`가 NVIDIA, `renderD128`은 AMD)
- `server/test/docker.test.js`: nvidia 스펙 테스트 추가, wsl 테스트 유지.
- `docker-compose.yml`: `browser-gpu-image` 서비스 추가 (프로필은 `gpu-image`로 따로: 다른 호스트의 `--profile image build`에 끼지 않게), `SHARE_TARGET` 주석에 `chrome-gpu`.
- 확인: 전체 스택(Janus 포함)에 헤드리스 크롬 두 개를 상담사·고객으로 붙임. 공유 버튼 → 첫 영상 약 1.6초, 24fps, 고객 탭 → 상담사 화면에 알림, 새 탭, 회전(약 0.6초), 공유 종료 정상. 공유 중 컨테이너 CPU 약 21%(정지 화면, 표본 1회), 대기 중 4~11%.
- 아직 안 한 것: 실제 폰, 소리 듣기.

### 6. 문서 — `docs/architecture.md` — 완료 (2026-12-24)
`chrome-gpu` 섹션: 데이터 경로, 호스트 요구사항, 실측값.

## 사용자가 직접 할 일 (리눅스 호스트 준비)
- Ubuntu 26.04.1 LTS 설치 (이 PC에 듀얼부팅, 설치 파일 준비 완료).
- NVIDIA 드라이버 560 이상: Wayland 명시적 동기화(explicit sync)는 555+부터라, 그보다 낮으면 크롬 화면이 깨질 수 있어요.
- `nvidia-drm.modeset=1` 설정.
- Docker Engine + NVIDIA Container Toolkit 설치.
- 저장소 clone, `.env`(HOST_IP, JANUS_SECRET), `certs/`.
- 저는 지금 Windows 쪽에서만 돌기 때문에, 리눅스에서 확인하려면 그쪽에 Claude Code를 설치하거나 이 PC에서 SSH로 접속할 수 있게 해 주셔야 해요.
- 리눅스에서는 android 타깃의 `'wsl'` GPU 설정이 안 맞으니 `ANDROID_GPU=0`으로 써요 (안드로이드 리눅스 GPU는 이번 범위 밖).

## 검증
1. 단위 테스트:
   - `server` npm test: nvidia 스펙.
   - `browser` npm test:
     - `compositor.js` 메시지는 가짜 spawn으로 (`stream.test.js` 방식).
     - `launchChrome` GPU 플래그.
2. 리눅스에서 `SHARE_TARGET=chrome-gpu docker compose up -d --build server` → 상담사·고객 두 브라우저로 공유.
   - 영상·소리·입력·탭바가 지금 크롬 모드와 같게 동작.
   - 고객 폰 회전 시 크기 변경.
3. 제로카피 확인:
   - `GST_DEBUG` caps 로그에서 컴포지터→인코더 구간이 `CUDAMemory`.
   - `nvidia-smi dmon`에서 enc% 확인.
4. 비교 측정: 같은 스크롤 시나리오에서 `chrome`(CPU) 대 `chrome-gpu`의 컨테이너 CPU(`docker stats`), 키→화면 지연(앞서 쓴 측정 방식).

## 위험
- gst-wayland-display의 성숙도, 특히 실행 중 크기 변경 → 0단계 스파이크에서 판단하고, 안 되면 sway+pipewire 대안.
- 노트북 하이브리드 GPU: 렌더 노드를 잘못 고르면 AMD로 렌더 → 0단계에서 vendor로 고정.
- GeForce NVENC 동시 인코딩 수 제한 → maxShares 3, 대기 인스턴스는 인코딩 안 함.
