# 코브라우징 데모: 시스템 구성과 설정

2026-12-11 기준, 브랜치 `feat/cobrowse-demo`. 설계 배경은 [설계 문서](superpowers/specs/2026-12-10-webrtc-cobrowsing-design.md), 실행 방법은 [README](../README.md)를 보세요.

## 1. 개요

상담사(PC)와 고객(모바일)은 1:1 WebRTC로 통화해요. 상담사가 "화면 공유"를 누르면 서버의 Docker 컨테이너에 크롬이 하나 뜨고, 그 화면이 Janus를 거쳐 두 사람에게 영상으로 가요. 두 사람의 터치·클릭·키 입력은 그 크롬으로 전달되고, 탭 바·주소창·키보드·alert/select 같은 브라우저 UI는 각자 화면에 HTML로 그려져요. 통화와 화면 공유는 서로 다른 연결이라, 공유를 켜고 꺼도 통화는 끊기지 않아요.

## 2. 구성도

```
   상담사 PC (크롬)                                        고객 폰 (안드로이드 크롬)
 ┌──────────────────┐                                    ┌──────────────────┐
 │ agent.html       │◄═════ ① 1:1 통화 (P2P WebRTC) ══════►│ customer.html    │
 │ 탭바·주소창·입력   │      음성 + 영상 각 최대 1Mbps         │ 탭바·주소창·입력   │
 └──┬─────────▲─────┘      (STUN: Google)                └─────▲─────────┬──┘
    │②시그널링 │④공유화면                              ④공유화면  │         │②시그널링
    │wss:8443  │ UDP 20000-20100                 UDP 20000-20100  │         │wss:8443
 ═══╪═════════╪══ Windows PC · Docker Desktop (네트워크 cobrowse-net) ═╪═════════╪═══
    ▼         │                                                   │         ▼
 ┌───────────────────────────┐   ③ Janus 제어 (ws:8188)   ┌──────────┴────────────┐
 │ server (Node)             │──────────────────────────►│ janus 1.1.2           │
 │ · 정적 파일 + 시그널링      │                           │ · Streaming 플러그인    │
 │ · 방·공유 관리              │   컨테이너 생성/삭제          │ · 공유마다 채널 1개      │
 │ · Janus 클라이언트          │   (/var/run/docker.sock)   └───────────▲───────────┘
 └──────┬─────────▲──────────┘                                       │ RTP H.264
        │입력·탭·주소 명령       │입력칸 위치·포커스·탭 상태·dialog          │ (5000-5099)
        ▼ ws:3001/agent    │                                       │
 ┌─────────────────────────┴───────────────────────────────────────┴──────┐
 │ 공유 브라우저 컨테이너 (공유 1건마다 1개, 끝나면 자동 삭제) · 4코어 · 2GB       │
 │  Xvfb 가상 화면 ─► Chromium (고객 화면 크기, 1배) ─► ffmpeg (x264) ───────┘ │
 │  에이전트(Node): CDP로 터치·키 입력, 탭, alert/select/파일 선택 처리          │
 └──────────────────────────────────────────────────────────────────────────┘
```

## 3. 구성 요소

| 구성 요소 | 실행 위치 | 역할 | 주요 파일 |
|---|---|---|---|
| 상담사 페이지 | 상담사 PC 크롬 | 통화, 공유 시작/종료, 폰 모양 프레임 안에 공유화면, 마우스 입력 전달 | `web/agent.html`, `web/cobrowse.js`, `web/input.js`, `web/call.js` |
| 고객 페이지 | 고객 폰 크롬 | 통화, 공유화면 전체 화면 표시, 터치 전달, 숨은 입력칸으로 키보드·한글 입력 | `web/customer.html` (나머지는 상담사와 공유) |
| server | Docker (`cobrowse-server`) | HTTPS 정적 파일, 시그널링 웹소켓, 방·공유 상태, Janus 클라이언트, 공유 컨테이너 생성 | `server/index.js`, `server/rooms.js`, `server/sockets.js`, `server/janus.js`, `server/docker.js`, `server/protocol.js` |
| janus | Docker (`cobrowse-janus`) | ffmpeg가 보낸 RTP를 받아 시청자마다 WebRTC로 전달 (Streaming 플러그인) | `janus/janus.jcfg.tmpl`, `janus/entrypoint.sh` |
| 공유 브라우저 | Docker (`cobrowse-browser` 이미지, 공유마다 새 컨테이너) | Xvfb + Chromium + ffmpeg + 에이전트 | `browser/agent.js`, `browser/chrome.js`, `browser/stream.js`, `browser/input.js`, `browser/inject.js`, `browser/tabs.js`, `browser/natives.js` |

## 4. 연결과 포트

| 연결 | 프로토콜·포트 | 외부 공개 | 비고 |
|---|---|---|---|
| 페이지·시그널링 | HTTPS / WSS `8443` | 예 | 자체 서명 인증서 (`certs/`) |
| 공유화면 미디어 | UDP `20000-20100` | 예 | Janus `rtp_port_range`. 10000번대는 이 PC의 다른 컨테이너가 사용 중 |
| 1:1 통화 | P2P (브라우저끼리) | - | STUN `stun.l.google.com:19302`. TURN 없음 |
| server → Janus 제어 | WS `8188` | 아니요 | `api_secret` 필요 |
| 공유 컨테이너 → server | WS `3001/agent` | 아니요 | 방 ID + 토큰으로 인증 |
| ffmpeg → Janus | RTP UDP `5000-5099` | 아니요 | 채널 ID = RTP 포트 |

## 5. 시그널링

두 사람 모두 Node 서버와 웹소켓 하나(`/ws`)로만 통신해요. 서버는 모든 메시지를 [server/protocol.js](../server/protocol.js)에서 검사하고, 통과하지 못한 메시지는 버려요.

**클라이언트 → 서버**
- 방·통화: `join`, `device` (고객만, 화면 크기·배율·UA), `p2p` (통화 SDP/ICE를 상대에게 그대로 전달)
- 공유: `share-start`, `share-stop` (상담사만), `share-answer`, `share-ice`
- 공유 브라우저로 전달: `touch`, `wheel`, `key`, `text`, `tab`, `nav`, `dialog-reply`, `pick-reply`, `file-reply`

**서버 → 클라이언트**
- 방: `joined`, `peer-joined`, `peer-left`
- 공유: `share-offer`, `share-error` (`busy`, `no-customer`, `failed` 등), `share-stopped`
- 공유 브라우저에서 옴: `state` (탭 목록·주소), `editables` (입력칸 위치), `focus`, `dialog` / `dialog-close`, `pick` / `pick-close`, `filechooser`, `notice`

**공유 시작 순서**

```mermaid
sequenceDiagram
  participant A as 상담사
  participant S as server
  participant J as janus
  participant B as 공유 컨테이너
  participant C as 고객
  A->>S: share-start
  S->>J: Streaming 채널 생성 (RTP 포트)
  S->>B: 컨테이너 생성 (고객 화면 크기, 토큰)
  B->>S: ws:3001 접속 (hello, 토큰)
  B->>J: ffmpeg RTP 송출 시작
  B->>S: ready
  S->>J: 상담사·고객용 watch
  S->>A: share-offer
  S->>C: share-offer
  A->>S: share-answer
  C->>S: share-answer
  S->>J: start
  J-->>A: 공유화면 (WebRTC)
  J-->>C: 공유화면 (WebRTC)
```

연결이 끊기면 서버는 30초 동안 재접속을 기다려요. 재접속하면 새 `share-offer`를 보내고, 공유 브라우저에 `resync`를 요청해 탭·입력칸 상태를 다시 보내게 해요.

## 6. 현재 설정값

### 영상

| 항목 | 값 | 위치 | 이유 |
|---|---|---|---|
| 캡처 | x11grab, 초당 15프레임, 마우스 커서 없음 | [browser/stream.js](../browser/stream.js) | 정적인 상품 자료 기준 |
| 렌더링 배율 | **항상 1배** (폰 배율 무시) | [server/rooms.js](../server/rooms.js) `CAPTURE_DPR` | 2배는 픽셀이 4배라 크롬·ffmpeg 부하가 커요. 대신 폰에서 글자가 덜 선명해요 |
| 코덱 | H.264 baseline, level 4.0, yuv420p, pt 96 | stream.js, Janus 채널 `42e028` | 폰 하드웨어 디코딩 |
| 인코더 | libx264 `superfast`, `zerolatency`, **스레드 2개** | stream.js | ultrafast는 블록 경계를 안 다듬어서 스크롤 때 뭉개져요. 스레드는 아래 측정 참고 |
| 화질 방식 | **CRF 28**, `maxrate 3000k`, `bufsize 3000k` | stream.js | 필요한 만큼만 보내고 움직일 때만 최대 3Mbps |
| 키프레임 | 2초마다 (`-g 30`), 장면 전환 키프레임 없음 | stream.js | 움직이는 화면에 데이터를 더 쓰고, 새 시청자는 최대 2초 대기 |
| 통화 영상 상한 | 상담사·고객 각 **1Mbps** (`maxBitrate`) | [web/call.js](../web/call.js) `MAX_VIDEO_BPS` | 상한일 뿐, 네트워크가 나쁘면 WebRTC가 더 낮춰요 |
| 자동재생 | 막히면 음소거로 재생 + "🔊 탭해서 소리 켜기" | call.js `playRemote` | 크롬은 터치 전에는 소리 있는 영상을 자동재생하지 않아요 |

### 공유 컨테이너

| 항목 | 값 | 위치 |
|---|---|---|
| CPU | **4코어** (`NanoCpus 4e9`). 상한일 뿐 미리 떼어두지 않음. 일꾼(코어) 지정(`CpusetCpus`)은 안 함 | [server/docker.js](../server/docker.js) |
| 메모리 | **2GB**, 공유 메모리 1GB | docker.js |
| 수명 | 공유 종료 시 자동 삭제 (`AutoRemove`) | docker.js |
| 가상 화면 | Xvfb 2000×2000, 크롬 kiosk 모드 | [browser/chrome.js](../browser/chrome.js) |
| 크롬 옵션 | 자동화 표시 끔, 고객 폰 UA, 권한 요청 자동 거부, 한국어, 번역·미디어 라우터 끔 | chrome.js |
| 렌더링 | GPU 없음: 화면 합성·그리기는 소프트웨어, **WebGL은 SwiftShader**(CPU)로 동작 (`--enable-unsafe-swiftshader`). 평소 페이지 CPU는 그대로(스크롤 20%) | chrome.js |
| 시작 페이지 | `https://www.google.com` | docker.js `START_URL` |

### 입력

| 항목 | 값 | 위치 | 이유 |
|---|---|---|---|
| PC 마우스 | 양쪽 페이지 모두 **진짜 마우스**로 전달: 왼쪽 버튼 드래그 = 글자 선택, 더블·트리플 클릭 = 단어·줄 선택, 휠 = 스크롤. 상담사의 터치스크린·펜은 손가락으로 전달 | [web/lib.js](../web/lib.js) `pointerPath`, [browser/input.js](../browser/input.js) | 고객 링크를 PC에서 열면 마우스가 안 먹던 문제, 드래그로 글자를 선택하고 싶다는 요청 |
| 터치 재생 | 손가락이 움직인 시각(`t`)대로 간격을 다시 맞춰 재생, 최대 0.1초 대기 | [browser/input.js](../browser/input.js) `MAX_WAIT_MS` | 몰려서 도착한 터치를 크롬이 빠른 튕기기로 읽어 스크롤이 튀던 문제 |
| 터치 전송 | 크롬 응답을 기다리지 않고 순서대로 전송 | input.js | 크롬은 다음 프레임(약 17ms) 뒤에 응답해서, 기다리면 터치가 밀려요 |
| 키보드 열기 | 고객이 입력칸을 탭할 때만 (아이폰은 탭 안에서만 키보드를 열 수 있어요) | [web/input.js](../web/input.js) | |
| 키보드 닫기 | 새 페이지가 열리면 공유 브라우저가 "포커스 없음"을 보냄. 고객이 키보드를 내리면(화면 높이가 120px 넘게 늘어나면) 숨은 입력칸 포커스 해제 | [browser/inject.js](../browser/inject.js), [web/lib.js](../web/lib.js) `keyboardClosed` | 엔터 후 키보드가 안 내려가던 문제, 스크롤 때 다시 올라오던 문제 |
| 입력칸 위치 스캔 | 스크롤·변경 후 0.2초 간격 | inject.js | |

### 제한과 보안

| 항목 | 값 |
|---|---|
| 동시 공유 | 3건 (`maxShares`) |
| 탭 | 최대 5개 |
| 재접속 대기 | 30초 |
| 공유 시작 대기 | 15초 |
| 기기 화면 | 가로·세로 200~2000px, 배율 1~4 |
| 웹소켓 메시지 | 최대 12MB (파일 첨부 7MB) |
| Janus | `api_secret` 필수 (공유 브라우저 안의 웹페이지가 Janus를 조작하지 못하게) |
| 방 ID | 영문·숫자·`-` 1~64자. 잘못된 고객 링크는 안내 문구 표시 |

## 7. 최적화 이력과 측정값

측정은 이 PC(Docker 16코어)에서 실제 공유를 띄워 위키백과 또는 네이버 모바일 페이지로 했어요. CPU는 1코어 = 100% 기준이에요.

| 변경 | 전 | 후 |
|---|---|---|
| 화질 방식: 900k 목표 → CRF 28 | 정지 화면 약 690kbps | 약 300kbps (선명도 거의 같음) |
| 컨테이너 CPU 1 → 2코어 | 로딩 중 한도에 막힌 구간 65/65, 네이버 로딩 4.7초 | 32/61, 2.8초 |
| 컨테이너 CPU 2 → 4코어 | (측정 안 함) | 페이지 로딩 때 크롬이 더 몰아 쓸 여유. ffmpeg 스레드는 2 그대로 |
| x264 스레드 자동(16) → 2 | ffmpeg 35% | 12~13% |
| 렌더링 배율 2 → 1 | ffmpeg 13% | 4% (크롬은 그대로 정지 8%, 스크롤 19%) |
| 터치 응답 대기 제거 | 1초 드래그 끝에서 약 130ms 밀림 | 약 2ms |
| 터치 간격 재생 | 천천히 320px 끌기 → 1015px 튐 | 약 320px |

측정했지만 적용하지 않은 것:
- `ultrafast`: CPU가 거의 같고(33% vs 35%) 화질만 나빠요.
- 안 바뀐 화면 건너뛰기(`mpdecimate`): 몇 %가 더 줄지만, 새 시청자가 첫 화면을 받기까지 오래 걸려요.

## 8. 트래픽

- **고객 폰이 받는 양:** 공유화면(정지 약 0.3~1Mbps, 스크롤 최대 약 3Mbps) + 상담사 영상(최대 1Mbps) + 음성
- **서버(이 PC)가 받는 양:** 공유 브라우저가 인터넷에서 페이지를 받는 양이에요. 네이버에서 스크롤하면 이미지 때문에 초당 수~25Mbps가 측정됐어요. 고객에게 가는 트래픽이 아니에요. 데모에서는 컨테이너가 이 PC에서 돌아서 작업 관리자에 함께 잡혀요.

## 9. 알려진 한계

- **공유화면은 네트워크에 맞춰 줄지 않아요.** ffmpeg → Janus 경로에는 혼잡 제어가 없어요. 회선이 3Mbps를 못 받으면 스크롤할 때 화면이 깨지고, 다음 키프레임(최대 2초)에 복구돼요. 같은 회선의 통화 음성에도 영향을 줄 수 있어요. 해결하려면 상한을 낮추거나 화질을 두 벌 보내야 해요(simulcast).
- **3Mbps 상한을 순간적으로 넘어요.** `bufsize 3000k`라 스크롤 중 1초 평균 최대 3.9Mbps가 측정됐어요.
- **구글 CAPTCHA:** 공유할 때마다 쿠키 없는 새 프로필이라 자주 떠요. 봇 탐지 우회는 하지 않아요.
- **1배 렌더링:** 폰에서 글자가 덜 선명해요.
- **WebGL은 CPU로 그려요.** 지도·3D처럼 무거운 WebGL 페이지는 CPU를 많이 써요. 페이지가 보낸 셰이더 코드를 샌드박스 없이 실행하므로, `--no-sandbox`와 마찬가지로 컨테이너가 유일한 벽이에요.
- **TURN 서버가 없어요.** 같은 Wi-Fi가 아닌 환경(LTE ↔ 회사망 등)에서는 통화가 연결되지 않을 수 있어요.
- **보류한 작은 문제:** textarea 줄바꿈, Backspace 키, 아이폰 터치 ID 겹침, 공유 시작 중 종료하면 Janus 채널이 남을 수 있음, Janus 연결이 끊기면 서버 재시작 필요, 재접속 시 열려 있던 alert 다시 안 뜸, 안드로이드 키보드가 올라오면 공유 영상이 줄어듦.

## 10. 확인하는 방법

- **컨테이너 CPU·메모리:** `docker stats`, 또는 공유 컨테이너만 `docker ps --filter label=cobrowse=1`
- **컨테이너 안 프로세스:** `docker exec <이름> ps -eo pcpu,rss,comm --sort=-pcpu`
- **CPU 한도에 막혔는지:** `docker exec <이름> cat /sys/fs/cgroup/cpu.stat` 의 `nr_throttled`
- **받는 영상 양:** 상담사 크롬 `chrome://webrtc-internals` → 공유 연결의 `inbound-rtp (video)`
- **테스트:** `npm --prefix server test`, `npm --prefix web test`, 브라우저 테스트는 README 참고
