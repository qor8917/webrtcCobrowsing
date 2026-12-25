# 코브라우징 데모: 시스템 구성과 설정

2026-12-24 기준, 브랜치 `feat/chrome-gpu`. 설계 배경은 [설계 문서](superpowers/specs/2026-12-10-webrtc-cobrowsing-design.md), GPU 화면을 만든 과정은 [계획 문서](plans/2026-12-23-chrome-gpu.md), 실행 방법은 [README](../README.md)를 보세요.

공유 화면은 **리눅스 + NVIDIA GPU에서 도는 크롬 하나**예요. 예전에 있던 CPU 크롬 모드(`chrome`)와 안드로이드 에뮬레이터 모드(`android`)는 2026-12-24에 지웠어요. 코드는 git 기록(`d041993`까지)에 있어요.

## 1. 개요

상담사(PC)와 고객(모바일)은 1:1로 통화해요. 통화도 브라우저끼리 직접 잇지 않고 Janus(VideoRoom)를 거쳐요. 상담사가 "화면 공유"를 누르면 Node WAS 서버가 미리 띄워둔 대기 코브라우징 인스턴스(Docker 컨테이너 1개, 안에 크롬) 하나를 그 상담에 붙이고, 그 화면이 Janus를 거쳐 두 사람에게 영상으로 가요. 탭, 주소창, 알림 창, 목록까지 크롬이 그린 화면을 그대로 보여주고, 두 사람의 터치·클릭·키 입력은 그 화면에 진짜 입력으로 들어가요. 각자 기기가 필요한 파일 선택과 위치 허용만 HTML 창으로 띄워요. 통화와 화면 공유는 서로 다른 연결이라, 공유를 켜고 꺼도 통화는 끊기지 않아요.

## 2. 구성도

```
   상담사 PC (크롬)                                        고객 폰 (안드로이드 크롬)
 ┌──────────────────┐                                    ┌──────────────────┐
 │ agent.html       │                                    │ customer.html    │
 │ 공유화면·입력     │  ① 통화: 각자 Janus로 보내고 상대 것을 받음 │ 공유화면·입력     │
 └──┬─────────▲─────┘     음성 + 영상 각 최대 1Mbps         └─────▲─────────┬──┘
    │②시그널링 │①통화 ④공유화면                       ①통화 ④공유화면│         │②시그널링
    │wss:8443  │ UDP 20000-20100                 UDP 20000-20100  │         │wss:8443
 ═══╪═════════╪══ 리눅스 PC · NVIDIA GPU · Docker ═══════════════════╪═════════╪═══
    ▼         │                                                   │         ▼
 ┌───────────────────────────┐   ③ Janus 제어 (ws:8188)   ┌──────────┴────────────┐
 │ Node WAS 서버             │──────────────────────────►│ janus 1.1.2           │
 │ · 정적 파일 + 시그널링      │                           │ · VideoRoom: 통화방 1개  │
 │                           │                           │ · Streaming 플러그인    │
 │ · 방·공유 관리              │   인스턴스 생성/삭제          │ · 공유마다 채널 1개      │
 │ · Janus 클라이언트          │   (/var/run/docker.sock)   └───────────▲───────────┘
 └──────┬─────────▲──────────┘                                       │ RTP H.264
        │입력·크기 명령         │입력칸 위치·포커스·파일/위치 요청           │ (5000-5099)
        ▼ ws:3001/agent    │                                       │
 ┌─────────────────────────┴───────────────────────────────────────┴──────┐
 │ 코브라우징 인스턴스 (대기 2개 미리 띄움, 공유 1건에 1개, 끝나면 삭제) · 4코어 · 2GB  │
 │  Chrome (GPU) ─► Wayland 컴포지터 ─► NVENC (H.264) ─► RTP ───────────────┘ │
 │  에이전트(Node): 입력을 화면에 넣기, 고객 기기 정보 적용, 파일·위치 요청 처리     │
 └──────────────────────────────────────────────────────────────────────────┘
```

Docker 네트워크는 둘이에요. Node WAS 서버와 janus는 `cobrowse-net`(밖과 통신)과 `cobrowse-browsers`(인스턴스와 통신)에 모두 있고, 코브라우징 인스턴스는 `cobrowse-browsers`에만 있어요. 인스턴스가 나갈 수 있는 곳은 인터넷과 그 둘뿐이에요 ([firewall/rules.sh](../firewall/rules.sh)).

## 3. 구성 요소

| 구성 요소 | 실행 위치 | 역할 | 주요 파일 |
|---|---|---|---|
| 상담사 페이지 | 상담사 PC 크롬 (폰에서도 열림) | 통화, 공유 시작/종료, 폰 모양 프레임 안에 공유화면, 마우스 입력 전달. 상대 얼굴은 크게, 내 얼굴은 왼쪽 위에 작게(끌어서 옮길 수 있음). 공유 중에는 그 작은 화면이 같은 자리에서 상대 얼굴로 바뀜. 공유화면은 전체 화면을 쓰고, 버튼은 처음부터 숨어 있다가 작은 화면(또는 `⋯`)을 누르면 공유화면 위에 겹쳐 나타나고, 3초 동안 안 쓰면 다시 숨음. 아래 가운데에 나가기·마이크·카메라·설정 버튼이 있고, 설정을 누르면 화면 중앙부터 버튼 위까지 초대 링크 복사·화면 공유 메뉴가 열림 | `web/agent.html`, `web/ui.js`, `web/cobrowse.js`, `web/input.js`, `web/call.js` |
| 고객 페이지 | 고객 폰 크롬 | 통화, 공유화면 표시, 터치 전달, 숨은 입력칸으로 키보드·한글 입력. 배치와 버튼은 상담사와 같고 설정 버튼만 없음. 카메라가 둘 이상인 폰·태블릿에서는 앞뒤 카메라 전환 버튼이 있음 (연결은 그대로 두고 영상만 바꿔서 음성과 공유가 안 끊김) | `web/customer.html` (나머지는 상담사와 공유) |
| Node WAS 서버 | Docker (`cobrowse-server`) | HTTPS 정적 파일, 시그널링 웹소켓, 방·공유 상태, Janus 클라이언트, 대기 코브라우징 인스턴스 풀·헬스체크 | `server/index.js`, `server/rooms.js`, `server/pool.js`, `server/sockets.js`, `server/janus.js`, `server/docker.js`, `server/protocol.js` |
| janus | Docker (`cobrowse-janus`) | 통화 중계 (VideoRoom 플러그인), 인스턴스가 보낸 RTP를 받아 시청자마다 WebRTC로 전달 (Streaming 플러그인) | `janus/janus.jcfg.tmpl`, `janus/entrypoint.sh` |
| firewall | Docker (`cobrowse-firewall`, 호스트 네트워크) | 공유 크롬이 이 PC와 내부망에 닿지 못하게 iptables 규칙을 넣고 30초마다 다시 확인 | `firewall/rules.sh` |
| 코브라우징 인스턴스 | Docker 컨테이너 (`cobrowse-browser-gpu` 이미지, 대기 풀에서 꺼내 공유 1건에 1개) | Google Chrome (안정판) + 컴포지터·인코더(GStreamer) + 소리용 ffmpeg + 에이전트 | `browser/agent.js`, `browser/chrome.js`, `browser/compositor.js`, `browser/gpu/`, `browser/audio.js`, `browser/input.js`, `browser/inject.js`, `browser/tabs.js`, `browser/natives.js`, `browser/policy.json` |

## 4. 연결과 포트

| 연결 | 프로토콜·포트 | 외부 공개 | 비고 |
|---|---|---|---|
| 페이지·시그널링 | HTTPS / WSS `8443` | 예 | 자체 서명 인증서 (`certs/`). 상담사 페이지와 상담사 웹소켓은 로그인 쿠키 필요 |
| 통화·공유화면 미디어 | UDP `20000-20100` | 예 | Janus `rtp_port_range`. 사람마다 통화 2개(보내기·받기) + 공유 1개 + 조작 1개(데이터 채널) 연결. 10000번대는 이 PC의 다른 컨테이너가 사용 중 |
| 1:1 통화 | Janus VideoRoom 경유 (브라우저끼리 직접 연결 없음) | - | STUN 안 씀: Janus가 자기 주소(`nat_1_1_mapping`)를 알려줘요. TURN 없음 |
| 공유 화면 조작 | WebRTC 데이터 채널, 위와 같은 UDP `20000-20100` | 예 | 브라우저 → Janus VideoRoom(데이터만 보내는 참가자, 아무도 구독 안 함) → `rtp_forward` → Node WAS 서버 ([web/input-channel.js](../web/input-channel.js), [server/input-port.js](../server/input-port.js)) |
| Janus → Node WAS 서버 (조작) | UDP, 사람마다 빈 포트 하나 | 아니요 | 포트로 누구인지 구분하고, Janus가 보낸 것만 받아요 |
| Node WAS 서버 → Janus 제어 | WS `8188` | 아니요 | `api_secret` 필요 |
| 코브라우징 인스턴스 → Node WAS 서버 | WS `3001/agent` | 아니요 | 인스턴스마다 만들 때 준 일회용 토큰으로 인증 (`pool-ready`). `Origin`이 있는 연결(공유 크롬 안의 웹페이지)은 거절 |
| 코브라우징 인스턴스 → Janus | RTP UDP `5000-5099` | 아니요 | 공유마다 4칸 고정: 영상 p, 영상 RTCP p+1, 소리 p+2, 소리 RTCP p+3 (p = 5000, 5004, …). 채널 ID = p |

## 5. 시그널링

두 사람 모두 Node WAS 서버와 웹소켓 하나(`/ws`)로 통신하고, **공유 화면을 조작하는 신호만 데이터 채널로** 보내요. Node WAS 서버는 두 길의 모든 메시지를 [server/protocol.js](../server/protocol.js)에서 검사하고, 통과하지 못한 메시지는 버려요.

**클라이언트 → Node WAS 서버**
- 방: `join`, `device` (고객만, 화면 크기·배율·UA·플랫폼·언어·시간대, 크롬 계열이면 클라이언트 힌트)
- 통화: `call-publish` (내 카메라 offer), `call-answer` (상대 피드 offer에 대한 answer), `call-ice` (`target: pub|sub|input`)
- 나가기: `leave` (30초 재접속 대기 없이 상대에게 바로 알리고, 공유 중이면 공유도 끝냄)
- 통신 상태: `net` (1초마다 손실률과 늘어난 지연. 화면이 백그라운드로 가면 `off`)
- 공유: `share-start`, `share-stop` (상담사만), `share-answer`, `share-ice`
- 조작 채널 열기: `input-publish` (데이터 채널 offer). 입장할 때와 웹소켓이 다시 붙을 때마다 새로 열어요
- 공유 브라우저로 전달: `file-reply` (최대 7MB라 데이터 채널로 못 보냄), `geo-reply` (고객만, 고객 기기 위치 또는 거부)

**클라이언트 → Node WAS 서버 (데이터 채널)**
- `touch`, `mouse`, `wheel`, `key`, `text`. 웹소켓으로 오면 무시해요
- 채널 하나로 순서를 지키고, 사라지면 다시 보내요. 번호(`n`)를 붙여서, Janus → Node WAS 서버 구간(UDP)에서 빠지면 서버 로그에 `input: … lost`가 남아요. 다시 요청하지는 않아요
- 카메라 연결과 따로 둬요. 같이 쓰면 상대방 브라우저도 입력한 글자를 받게 되고, 카메라가 없는 사람은 조작할 수 없어요
- 설명 표시: `mark` (상담사만, 공유 중에만. 점 최대 50개씩 40ms마다). 공유 브라우저로 가지 않고 서버가 고객 웹소켓으로 그대로 넘겨요

**Node WAS 서버 → 클라이언트**
- 통신 상태: `net-state` (`self`, `peer`: 두 사람의 단계 0~4, `faceOff`: 얼굴 영상을 껐는지. 바뀔 때만)
- 입장 거절: `login-required` (로그인하지 않은 상담사. 페이지가 로그인으로 가요), `no-room` (상담사가 열지 않았거나 끝난 방. 고객 페이지가 안내를 보여주고 3초마다 다시 물어요)
- 방: `joined` (`published`: Janus에 내 카메라가 아직 올라가 있는지. 소켓만 다시 붙었으면 true라 다시 보내지 않아요), `peer-joined`, `peer-left`
- 조작 채널: `input-answer`
- 통화: `call-pub-answer`, `call-offer` (상대 피드. 상대 미디어가 Janus에 실제로 연결된 뒤(`webrtcup`) 보내요)
- 공유: `share-offer`, `share-error` (`busy`, `failed` 등), `share-stopped`
- 공유 브라우저에서 옴: `editables` (입력칸 위치, 주소창 포함), `focus`, `clipboard`, `filechooser`, `notice`, `geo-request` (고객에게만, 사이트가 위치를 요청)

**대기 코브라우징 인스턴스 (warm pool)**

Node WAS 서버가 켜지면 고객 정보 없이 코브라우징 인스턴스를 `POOL_SIZE`(기본 2)개 미리 띄워요. 크롬은 빈 화면으로 떠 있고 인코딩은 아직 안 해요.

```mermaid
sequenceDiagram
  participant S as Node WAS 서버 (pool.js)
  participant B as 대기 코브라우징 인스턴스
  S->>B: 인스턴스 생성 (Docker 컨테이너, 일회용 토큰만)
  Note over B: 컴포지터, 크롬(빈 화면) 시작
  B->>S: ws:3001 접속, pool-ready (토큰)
  Note over S: 대기 명단에 올림
  loop 5초마다
    S->>B: health
    B->>S: health-ok (빈 화면에서 JS 실행이 2초 안에 되면)
  end
```

대기 명단에서 빠지는 경우 (빠진 만큼 바로 새로 띄워요):
| 경우 | 감지 | 실측 |
|---|---|---|
| 크롬이나 인스턴스가 죽음 | 웹소켓 끊김 (대기 중 크롬이 죽으면 에이전트가 스스로 종료) | 크롬 본체를 죽이자 즉시 교체 |
| 멈춤 | `health`에 두 번 연속 대답 없음 (약 15초) | `docker pause`한 인스턴스가 약 15초 뒤 교체 |
| 오래 대기 | 25~35분 (인스턴스마다 조금씩 다르게, 한꺼번에 교체되지 않게) | |
| 시작 실패 | 60초 안에 `pool-ready` 안 옴 | |

공유를 누르면 명단 맨 앞의 것을 꺼내 **한 번 더 `health`로 확인**하고(2초 안에 대답 없으면 버리고 다음 것), 명단이 비어 있으면 새로 뜨는 것을 기다려요. 공유 중에 마지막 탭이나 창을 닫으면 크롬이 꺼지는데, 이때는 에이전트가 시작 페이지로 다시 열어요 (띄운 지 2초 안에 또 꺼지면 공유를 끝내요).

한 번 공유에 쓴 인스턴스는 쿠키·입력 기록이 남아서 **다시 명단에 넣지 않고 삭제**해요.

**공유 시작 순서**

```mermaid
sequenceDiagram
  participant A as 상담사
  participant S as Node WAS 서버
  participant J as janus
  participant B as 코브라우징 인스턴스
  participant C as 고객
  A->>S: share-start
  S->>J: Streaming 채널 생성 (RTP 포트)
  S->>B: 대기 인스턴스 꺼냄 → health 확인
  S->>B: claim (고객 화면 크기, UA, 영상·소리 RTP 포트)
  Note over B: 탭마다 고객 UA 적용, naver.com 열기
  B->>J: RTP 송출 시작 (영상 1개 + 소리 1개, 소리는 PulseAudio 가상 출력에서 녹음)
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

연결이 끊기면 Node WAS 서버는 30초 동안 재접속을 기다려요. 재접속하면 새 `share-offer`를 보내고, 공유 브라우저에 `resync`를 요청해 입력칸 위치를 다시 보내게 해요.

## 6. 현재 설정값

### 영상

| 항목 | 값 | 위치 | 이유 |
|---|---|---|---|
| 프레임 | **초당 60프레임**, 마우스 커서 없음 | [browser/gpu/pipeline.py](../browser/gpu/pipeline.py) | 스크롤이 부드러워요. 24프레임 대비 부하와 화질은 11절 |
| 화면 크기 | 고객 화면과 같은 비율, **폭은 최소 500px** (높이 최대 4096) | [browser/compositor.js](../browser/compositor.js) `screenSize` | 크롬 창은 500px보다 좁아지지 않아요. 390px 폰은 500px로 그려서 약 78%로 줄여 봐요 |
| 페이지 확대 | 줄어드는 만큼 크롬 기본 확대로 되돌림 (390px 폰: 128%). 페이지는 폰과 같은 폭으로 배치되고 글자도 원래 크기. 폰용 표시(viewport)가 없는 사이트는 확대하지 않고 폰처럼 전체를 축소해 보여줌 | [browser/tabs.js](../browser/tabs.js) `#setZoom`, `#metrics` | CDP의 화면 배율로 키우면 선택 목록과 자동완성이 엉뚱한 곳에 떠요. 확대 설정은 숨은 `chrome://password-manager` 페이지로 바꿔요(`chrome://settings`는 숨겨서 열면 크롬이 꺼져요) |
| 렌더링 배율 | **항상 1배** (폰 배율 무시) | [browser/chrome.js](../browser/chrome.js) | 컴포지터 출력 배율이 1이라, 2배로 주면 화면이 왼쪽 위 1/4에만 나와요 |
| 코덱 | H.264 Constrained Baseline, pt 96 | pipeline.py, Janus 채널 `42e028` | 폰 하드웨어 디코딩 |
| 인코더 | NVENC (`nvh264enc`), VBR **품질 28**, 최대 1.5Mbps, 버퍼 500kbit | pipeline.py | 필요한 만큼만 보내고 움직일 때 최대 1.5Mbps. 고객 회선은 통화 영상(1Mbps)도 같이 받아요. 버퍼는 순간 몰림 허용량(상한의 1/3)이에요. 통신이 약하면 켜진 채로 상한을 낮춰요(아래) |
| 키프레임 | **1초마다** (60프레임) | pipeline.py | 패킷 손실로 멈춘 화면은 다음 키프레임에 복구돼요(Janus의 키프레임 요청은 인코더에 전달하지 않아요). 새 시청자도 최대 1초 대기 |
| 소리 | Opus 64kbps, 20ms 간격 | [browser/audio.js](../browser/audio.js) | PulseAudio 가상 출력을 ffmpeg로 녹음 |
| 소리와 영상 묶음 | 서로 다른 스트림(`msid`) | [server/janus.js](../server/janus.js) `mountpointBody` | 묶으면 브라우저가 둘의 박자를 맞추려고, 통신이 출렁일 때 영상까지 점점 늦춰요 (40초 뒤 190ms, 떼면 15ms). 대신 소리가 화면보다 최대 0.2초쯤 늦을 수 있어요 |
| 통화 영상 상한 | 상담사·고객 각 **1Mbps** (`maxBitrate`) | [web/call.js](../web/call.js) `MAX_VIDEO_BPS` | 상한일 뿐, 보내는 쪽 네트워크가 나쁘면 WebRTC가 더 낮춰요. 받는 쪽이 나쁘면 서버가 낮춰요(아래) |
| 자동재생 | 막히면 음소거로 재생 + "🔊 탭해서 소리 켜기" | call.js `playRemote` | 크롬은 터치 전에는 소리 있는 영상을 자동재생하지 않아요 |

### 코브라우징 인스턴스

| 항목 | 값 | 위치 |
|---|---|---|
| CPU | **4코어** (`NanoCpus 4e9`). 상한일 뿐 미리 떼어두지 않음 | [server/docker.js](../server/docker.js) |
| 메모리 | **2GB**, 공유 메모리 1GB | docker.js |
| 대기 개수 | **2개** (`POOL_SIZE` 환경변수). 대기 중 크롬은 빈 화면 | [server/pool.js](../server/pool.js), [server/index.js](../server/index.js) |
| 헬스체크 | 5초마다 `health`, 2번 연속 무응답이면 교체. 꺼낼 때 한 번 더(2초). 25~35분 지나면 교체. 60초 안에 준비 안 되면 삭제 | pool.js |
| 수명 | 공유 종료 시 삭제, 재사용 안 함 | [server/rooms.js](../server/rooms.js) |
| GPU | NVIDIA 렌더 노드 하나와 드라이버. PCI vendor로 자동 선택, `GPU_RENDER_NODE`로 지정 가능 | docker.js. 노트북은 내장 GPU 노드가 앞번호일 수 있어요(이 PC: AMD 128, NVIDIA 129) |
| 크롬 창 | 키오스크가 아닌 보통 창. 탭·주소창·메뉴는 크롬 것 그대로, 한국어 | [browser/chrome.js](../browser/chrome.js) |
| 크롬에서 막은 것 | `file://`, `javascript:`, 소스 보기, 개발자 도구, 파일 열기 창, 다운로드, 인쇄, 확장 프로그램, 시크릿 창, 로그인, 비밀번호·자동완성 저장, 번역 | [browser/policy.json](../browser/policy.json) (관리 정책) |
| 컴포지터 | gst-wayland-display 커밋 고정 + 우리 패치: 창 최대화, 팝업에도 입력 전달, 마우스 커서 숨김 | [browser/gpu/compositor.patch](../browser/gpu/compositor.patch) |
| 위치 권한 | 사이트가 위치를 물으면 고객 화면에 허용/차단 창(사이트별·공유별 한 번). 허용하면 고객 기기 위치를 `setGeolocationOverride`로 넣고 그 사이트만 권한 허용, 차단·60초 무응답이면 거부 | browser/natives.js, inject.js, web/cobrowse.js |
| 상담사 혼자 공유 | 고객이 없어도 시작할 수 있음. 412×780 화면의 일반 안드로이드 폰(한국어)으로 뜨고, 고객이 들어오면 그 폰의 크기로 바로 바뀜. 브라우저 정보는 다음 페이지부터 고객 것(열린 페이지는 새로 고치지 않음). 고객이 없을 때 온 위치 요청은 바로 거부. 고객이 나가면 공유는 끝남 | server/rooms.js `ALONE`, `syncDevice`, [browser/phone.js](../browser/phone.js) | |
| 고객 브라우저 정보 | 크롬은 고객을 모를 때 떠서, `claim` 때 탭마다 CDP로 적용: UA·플랫폼·Accept-Language (`setUserAgentOverride`), 시간대 (`setTimezoneOverride`), 언어 (`setLocaleOverride`). 크롬 계열 고객은 클라이언트 힌트도 고객 것, Safari 고객은 Safari처럼 힌트 없음(`navigator.userAgentData`도 없음). 실행 옵션 UA는 일반 안드로이드 크롬 | [browser/tabs.js](../browser/tabs.js), chrome.js |
| 시작 페이지 | `https://www.naver.com` (`claim` 받은 뒤 열기) | docker.js `START_URL` |

### 입력

| 항목 | 값 | 위치 | 이유 |
|---|---|---|---|
| 마우스·터치·휠 | 컴포지터에 **진짜 입력**으로 넣음. 페이지뿐 아니라 탭, 메뉴, 알림 창, 목록도 눌려요. 왼쪽 버튼 드래그 = 글자 선택. 상담사의 터치스크린·펜은 손가락으로 전달 | [web/lib.js](../web/lib.js) `pointerPath`, [browser/input.js](../browser/input.js) | CDP 입력은 페이지 안에만 들어가서 크롬이 띄운 창이 안 눌렸어요 |
| 마우스 이동 | 버튼을 안 눌러도 30ms 간격으로 전달 | [web/input.js](../web/input.js) | 크롬의 자동완성 목록은 마우스가 목록 위로 움직인 것을 봐야 클릭을 받아요 |
| 키보드 | 페이지에 포커스가 있으면 CDP로, 크롬 UI(주소창, 알림 창)에 있으면 진짜 키로. 크롬 UI에 넣는 글자는 클립보드에 복사한 뒤 전체 선택 → 붙여넣기 | [browser/input.js](../browser/input.js), [browser/tabs.js](../browser/tabs.js) `focused`, `copy` | 완성된 한글은 키 신호로 보낼 수 없어요. 페이지에 CDP로 보낸 키는 크롬 단축키를 실행하지 않아요. F11·F12는 보내지 않아요 |
| 터치 전달 | 받은 즉시, 받은 그대로 크롬에 넣음. 기다리거나 고르게 다듬지 않음 | [browser/input.js](../browser/input.js) `handleInput` |
| 손을 떼는 순간 | 터치 도착이 12ms 넘게 들쭉날쭉했으면, 실제 손가락 속도로 0.1초 더 움직인 뒤 뗌 | [browser/lift.js](../browser/lift.js) `liftSpeed`, `GLIDE_MS` | 크롬은 터치가 도착한 간격으로 속도를 계산해서, 몰려 온 터치를 빠르게 튕긴 것으로 읽음 (손가락 264px에 페이지 2,070px → 579px). 리눅스 크롬은 컴포지터가 적은 터치 시각을 쓰지 않음 |
| 키보드 열기 | 고객이 입력칸이나 크롬 주소창을 탭할 때만 (아이폰은 탭 안에서만 키보드를 열 수 있어요) | [web/input.js](../web/input.js) | |
| 키보드 닫기 | 새 페이지가 열리면 공유 브라우저가 "포커스 없음"을 보냄. 고객이 키보드를 내리면(화면 높이가 120px 넘게 늘어나면) 숨은 입력칸 포커스 해제 | [browser/inject.js](../browser/inject.js), [web/lib.js](../web/lib.js) `keyboardClosed` | 엔터 후 키보드가 안 내려가던 문제, 스크롤 때 다시 올라오던 문제 |
| 키·단축키 | 입력칸 밖에서는 모든 키를 누름/뗌 그대로, Ctrl·Shift·Alt·Meta 상태와 함께 전달 (마우스·휠도 같은 상태 전달). 입력칸 안에서는 숨은 입력칸이 처리하고 선택 범위를 양쪽이 맞춤. 공유 페이지에서 Ctrl+C·X로 복사한 글자는 누른 사람의 클립보드로 | [web/input.js](../web/input.js), [browser/input.js](../browser/input.js), [browser/inject.js](../browser/inject.js) | 원격 화면에서 마우스로 고른 범위가 백스페이스로 안 지워지던 문제 |
| 입력칸 위치 스캔 | 스크롤·변경 후 0.2초 간격 | inject.js | |

### 설명 도구

상담사가 연필 버튼을 켜면 마우스나 손가락이 페이지를 누르지 않고 화면 위에 그려요 ([web/marks.js](../web/marks.js)). 클릭하면 동그라미(뗄 때 나타남), 드래그하면 노란 형광펜이고, 마지막으로 그린 뒤 2초가 지나면 저절로 사라져요. 영상에 합치지 않고 두 페이지가 각자 그려서 인코딩과 화질에 영향이 없어요. 켜져 있어도 마우스 휠 스크롤과 고객의 터치는 그대로 동작해요. `Esc`, 연필 버튼, "끝내기"로 꺼요.

### 제한과 보안

| 항목 | 값 |
|---|---|
| 동시 공유 | 3건 (`maxShares`). GeForce 드라이버가 NVENC 동시 세션 수를 제한해요. 대기 중에는 인코딩하지 않아 세션을 안 써요 |
| 탭 | 최대 5개 |
| 재접속 대기 | 30초 |
| 공유 시작 대기 | 15초 (대기 인스턴스가 있으면 실측 약 0.4초, 전에는 인스턴스를 새로 띄워 약 3초) |
| 기기 화면 | 가로·세로 200~2000px, 배율 1~4 |
| 웹소켓 메시지 | 최대 12MB (파일 첨부 7MB) |
| Janus | `api_secret` 필수 (공유 브라우저 안의 웹페이지가 Janus를 조작하지 못하게) |
| 방 ID | 영문·숫자·`-` 1~64자, 새 상담은 UUID 전체. 잘못된 고객 링크는 안내 문구 표시 |
| 방 열기 | 상담사만. 고객은 열려 있는 방에만 들어가고, 두 사람이 다 나가면 링크도 끝나요 ([server/rooms.js](../server/rooms.js) `join`) |
| 상담사 로그인 | 공용 비밀번호 하나(`.env`의 `AGENT_PASSWORD`). 서명한 쿠키로 12시간. 1분에 10번 틀리면 로그인만 잠시 막혀요. 숫자로만 된 비밀번호면 폰에 숫자 키패드가 떠요. 비밀번호를 바꾸면 모두 로그아웃돼요 ([server/auth.js](../server/auth.js)) |
| 공유 크롬의 권한 | 크롬 샌드박스 켜짐, 일반 사용자(uid 10001), capability 없음, `no-new-privileges`, Docker 기본 seccomp 규칙에 샌드박스용 두 줄만 추가 ([server/docker.js](../server/docker.js), [server/seccomp-chrome.json](../server/seccomp-chrome.json)) |
| 공유 크롬이 갈 수 없는 곳 | 이 PC(공개한 포트 포함), 사설 대역, Tailscale(100.64/10), 169.254/16, 멀티캐스트. 크롬 정책이 아니라 네트워크에서 막아서, 내부 IP를 가리키는 도메인도 막혀요 |
| 규칙이 없을 때 | Node WAS 서버는 firewall이 정상이어야 켜져요. 인스턴스도 스스로 이 PC에 닿는지 보고, 닿으면 대기 목록에 들어가지 않아요 ([browser/isolated.js](../browser/isolated.js)) |

## 7. 최적화 이력과 측정값

**이 절은 지운 CPU 크롬 모드(Xvfb + x264)에서 잰 기록이에요.** 터치 두 줄은 그 모드의 CDP 터치 기준이고, 터치 간격 재생은 나중에 뺐어요. 지금 방식의 측정값은 11절에 있어요. 측정은 이 PC(Docker 16코어)에서 실제 공유를 띄워 위키백과 또는 네이버 모바일 페이지로 했어요. CPU는 1코어 = 100% 기준이에요.

| 변경 | 전 | 후 |
|---|---|---|
| 화질 방식: 900k 목표 → CRF 28 | 정지 화면 약 690kbps | 약 300kbps (선명도 거의 같음) |
| 인스턴스 CPU 1 → 2코어 | 로딩 중 한도에 막힌 구간 65/65, 네이버 로딩 4.7초 | 32/61, 2.8초 |
| 인스턴스 CPU 2 → 4코어 | (측정 안 함) | 페이지 로딩 때 크롬이 더 몰아 쓸 여유. ffmpeg 스레드는 2 그대로 |
| 인스턴스 CPU 4 → 8코어 | (측정 안 함) | 다운로드 많은 페이지에서 크롬이 한도에 막혀 ffmpeg까지 멈추는 것을 줄이려고 |
| x264 스레드 자동(16) → 2 | ffmpeg 35% | 12~13% |
| 렌더링 배율 2 → 1 | ffmpeg 13% | 4% (크롬은 그대로 정지 8%, 스크롤 19%) |
| 터치 응답 대기 제거 | 1초 드래그 끝에서 약 130ms 밀림 | 약 2ms |
| 터치 간격 재생 | 천천히 320px 끌기 → 1015px 튐 | 약 320px |

측정했지만 적용하지 않은 것:
- `ultrafast`: CPU가 거의 같고(33% vs 35%) 화질만 나빠요.
- 안 바뀐 화면 건너뛰기(`mpdecimate`): 몇 %가 더 줄지만, 새 시청자가 첫 화면을 받기까지 오래 걸려요.

## 8. 트래픽

- **고객 폰이 받는 양:** 공유화면(정지 약 0.3~1Mbps, 스크롤 최대 약 1.5Mbps + 순간 몰림) + 상담사 영상(최대 1Mbps) + 음성
- **서버(이 PC)가 받는 양:** 공유 브라우저가 인터넷에서 페이지를 받는 양이에요. 네이버에서 스크롤하면 이미지 때문에 초당 수~25Mbps가 측정됐어요. 고객에게 가는 트래픽이 아니에요. 데모에서는 코브라우징 인스턴스가 이 PC에서 돌아서 작업 관리자에 함께 잡혀요.

### 통신이 약할 때

Janus에서 받는 사람까지는 스스로 양을 줄이는 장치가 없어서, 서버가 줄여요. 지키는 순서는 음성, 공유화면, 얼굴이에요.

1. 두 페이지가 1초마다 손실률과 늘어난 지연을 재서 서버로 보내요 ([web/net.js](../web/net.js)). 공유 중에는 공유 연결로 재요. 얼굴 영상의 손실에는 상대방 쪽 문제도 섞이기 때문이에요.
2. 서버가 사람마다 단계를 정해요 ([server/quality.js](../server/quality.js)).

| 단계 | 공유화면 | 상대 얼굴 |
|---|---|---|
| 0 | 1500kbps | 1000kbps |
| 1 | 900 | 500 |
| 2 | 500 | 250 |
| 3 | 300 | 150 |
| 4 | 200 | 공유 중에는 끔 (공유가 없으면 150) |

- **내리기:** 손실 5% 또는 지연 150ms 증가가 두 번이면 한 단계, 손실 20% 또는 400ms면 바로 두 단계, 손실 40%면 세 단계. 보고가 4초 끊겨도 나쁜 것으로 봐요.
- **올리기:** 10초 괜찮으면 한 단계. 올리자마자 다시 나빠지면 기다리는 시간을 두 배씩, 최대 60초까지 늘려요.
3. 공유화면은 둘 중 낮은 쪽 단계로 인코더 상한을 바꾸고(`bitrate`), 얼굴은 Janus가 보내는 쪽 브라우저에 상한을 알려요(VideoRoom `configure`).

고객 회선을 느리게 하고 스크롤하며 잰 값이에요 (느려지고 5초 뒤부터, 전 → 후):

| 회선 | 음성 끊김 | 공유화면 |
|---|---|---|
| 2Mbps | 30% → 1.2% | 0 → 59프레임 |
| 1Mbps | 52% → 1.5% | 0 → 58프레임 |
| 0.6Mbps | 57% → 6.4% | 0 → 51프레임 |

## 9. 알려진 한계

- **설명 표시는 페이지를 따라 움직이지 않아요.** 화면의 자리에 그려서, 그린 뒤 스크롤하면 표시만 제자리에 남아요(2초 뒤 사라짐).
- **약한 통신에 맞추는 데 시간이 걸려요.** 나빠지고 2~5초(0.6Mbps에서는 약 12초) 동안은 화면과 소리가 끊길 수 있어요. 약 0.5Mbps보다 느리면 가장 낮은 단계에서도 끊겨요.
- **공유화면은 더 느린 사람에게 맞춰요.** 인코더 하나로 두 사람에게 같은 영상을 보내서, 고객 통신이 약하면 상담사 화면도 흐려져요. 따로 맞추려면 사람마다 인코딩해야 해요(GPU 인코딩 세션 두 배).
- **화면 전체가 매 프레임 바뀌면 상한을 넘어요.** 인코더의 최저 화질로도 양이 더 많기 때문이에요(글자가 무작위로 바뀌는 시험 화면에서 약 5.8Mbps). 스크롤에서는 상한이 지켜져요.
- **구글 CAPTCHA:** 공유할 때마다 쿠키 없는 새 프로필이라 자주 떠요. 봇 탐지 우회는 하지 않아요.
- **폰에서 탭·주소창·메뉴가 조금 작아요.** 크롬 창의 최소 폭 때문이고, 페이지만 확대로 보정해요. 배율은 1배라 글자가 덜 선명해요.
- **공유 크롬은 두 겹으로 가둬요. 그래도 GPU 드라이버와 커널은 이 PC와 같이 써요.** 크롬 샌드박스가 켜져 있고, 컨테이너 안은 모두 권한 없는 일반 사용자예요. 다만 샌드박스를 켜려고 사용자·PID·네트워크 네임스페이스 생성을 허용해서, 웹페이지가 아닌 컨테이너 안 프로그램이 닿을 수 있는 커널 기능은 조금 늘었어요. NVIDIA 드라이버나 커널의 구멍은 이 PC로 이어질 수 있으니 업데이트를 미루지 마세요.
- **지금 상담사 비밀번호가 짧으면 인터넷에 열면 안 돼요.** 네 자리 숫자는 1분 10번 제한이 있어도 길어야 약 17시간이면 뚫려요. 12자보다 짧으면 서버가 켜질 때 로그로 알려줘요.
- **크롬 UI에 글자를 넣으면 공유 크롬의 클립보드가 그 글자로 바뀌어요.**
- 공유를 여는 순간 첫 프레임이 검은색일 수 있어요(크롬이 새 크기로 그리기 전).
- 실제 폰과 소리 듣기는 아직 확인하지 않았어요. 확인은 이 PC의 헤드리스 크롬 두 개로 했어요.
- **통화도 서버를 거쳐요.** 서버(Janus)가 꺼지거나 재시작하면 통화도 끊겨요. 대신 고객은 서버 주소(UDP 20000-20100)에만 닿으면 되고, 상담사와 고객이 서로 닿을 필요는 없어요. TURN은 여전히 없어서, 고객 쪽 방화벽이 UDP를 막으면 연결되지 않아요.
- **보류한 작은 문제:** textarea 줄바꿈, Backspace 키, 아이폰 터치 ID 겹침, 공유 시작 중 종료하면 Janus 채널이 남을 수 있음, Janus 연결이 끊기면 Node WAS 서버 재시작 필요, 안드로이드 키보드가 올라오면 공유 영상이 줄어듦.
- **초대 링크를 가진 사람은 누구나 고객으로 들어와요.** 나중에 들어온 사람이 먼저 있던 고객을 밀어내요.
- **공유 크롬은 Node WAS 서버와 Janus에는 닿아요.** 각각 로그인·토큰과 `api_secret`이 지켜요.

## 10. 확인하는 방법

- **인스턴스 CPU·메모리:** `docker stats`, 또는 코브라우징 인스턴스만 `docker ps --filter label=cobrowse=1`
- **인스턴스 안 프로세스:** `docker exec <이름> ps -eo pcpu,rss,comm --sort=-pcpu`
- **CPU 한도에 막혔는지:** `docker exec <이름> cat /sys/fs/cgroup/cpu.stat` 의 `nr_throttled`
- **받는 영상 양:** 상담사 크롬 `chrome://webrtc-internals` → 공유 연결의 `inbound-rtp (video)`
- **테스트:** `npm --prefix server test`, `npm --prefix web test`, 브라우저 테스트는 README 참고

## 11. GPU 화면 파이프라인

프레임은 GPU 메모리 안에 있다가 H.264로 압축된 뒤에야 CPU로 나와요.

```
cobrowse-browser-gpu 컨테이너 (NVIDIA GPU, 2GB, 4코어)
  크롬 (Wayland, GPU로 WebGL·래스터·합성)
    │ dmabuf (GPU 메모리)                    ▲ 마우스·터치·휠·키
  pipeline.py (GStreamer 1.28)               │
    waylanddisplaysrc   크롬의 화면이 되는 헤드리스 Wayland 컴포지터 (gst-wayland-display)
    │ memory:CUDAMemory (GPU 메모리)
    valve               공유 전에는 닫혀 있어 인코딩하지 않음
    nvh264enc           NVENC
    rtph264pay → udpsink → Janus
  Node 에이전트: compositor.js가 pipeline.py에 크기·목적지·입력을 전달
  소리: PulseAudio + ffmpeg Opus
```

크기를 바꿀 때는 caps만 다시 협상하고 프로세스는 그대로예요. `pipeline.py`가 죽으면 크롬이 화면을 잃으므로 에이전트도 종료해요.

### 호스트 요구사항

- 리눅스 + NVIDIA GPU. Windows(WSL2)에서는 GPU 안에서 컴포지터와 NVENC를 이을 방법이 없어 돌릴 수 없어요.
- NVIDIA 드라이버 560 이상, `nvidia-drm.modeset=1` (확인한 환경: Ubuntu 26.04, 드라이버 620.73.04)
- Docker Engine + NVIDIA Container Toolkit

### 실측: 지운 CPU 크롬 모드와 비교 (2026-12-24, RTX 4060 Laptop, 16스레드 CPU)

크롬 UI를 그대로 보여주도록 바꾸기 전(키오스크 화면, CDP 입력)에 쟀고, 바꾼 뒤에는 다시 재지 않았어요. 같은 스택·페이지·조작으로 번갈아 두 번씩 쟀고, 두 번의 값은 거의 같았어요. 고객 화면 390×692, 구간마다 7~8초, CPU는 공유 중인 컨테이너 전체이고 1코어 = 100%예요.

| | CPU 모드 (지움) | GPU 모드 (지금) |
|---|---|---|
| CPU: 정지 화면 | 11% | 7% |
| CPU: 글·그림 스크롤 | 27~29% | 18% |
| CPU: 화면 전체 WebGL | **432~433%** | **15~16%** |
| 대기 컨테이너 CPU | 약 0% | 약 2% |
| 받은 영상 | 24fps | 24fps |
| 비트레이트 정지 / 스크롤 / WebGL | 241 / 1540 / 1075 kbps | 288 / 1540 / 850 kbps |
| 키 → 화면 지연 (40번씩) | 중간값 76~82ms, 90% 128~139ms | 중간값 74~77ms, 90% 133~136ms |
| GPU 전력 (nvidia-smi) | 약 5W | 약 18W |

**화질:** 같은 8초 영상을 두 인코더에 각 모드의 설정 그대로 넣고 원본과 비교했어요 (SSIM은 1에 가까울수록 원본과 같음).

| 영상 | x264 | NVENC |
|---|---|---|
| 정지 | SSIM 0.998, 252kbps | SSIM 0.999, 277kbps |
| 느린 스크롤 (프레임당 10px) | 0.996, 404kbps | 0.998, 469kbps |
| 빠른 스크롤 (프레임당 75px) | **0.929, 1530kbps** | **0.996, 984kbps** |

- **이득이 큰 곳은 WebGL(지도·3D)과 빠른 스크롤 화질이에요.** 일반 페이지의 CPU 차이는 0.1코어 안팎이고, 지연은 차이가 없어요.
- 빠른 스크롤에서 x264는 글자가 뭉개지고 NVENC는 거의 원본 그대로예요. 다만 일정한 속도로 움직이는 합성 영상이라 실제 페이지에서는 차이가 줄 수 있어요.
- GPU가 계속 깨어 있어서 전력을 약 13W 더 써요. CPU 전력은 재지 않았어요.
- 세 건 동시 공유: 모두 WebGL을 띄우고 각각 24fps, NVENC 3%, GPU 메모리 1155MiB. 네 번째 공유는 `busy`로 거절.
- 공유 버튼 → 첫 영상: 0.8~1.9초. 크롬 UI로 바꾼 뒤 한 번 확인했을 때 약 1.7초, 24fps.

### 실측: 24 → 60프레임 (2026-12-24)

임시 컨테이너에서 390×692 고객 화면으로 두 번씩 쟀어요. CPU는 1코어 = 100%, 영상 상한은 둘 다 1.5Mbps예요.

| | 24프레임 | 60프레임 |
|---|---|---|
| CPU: 정지 화면 | 7% | 12~13% |
| CPU: 글 스크롤 | 13~15% | 29~30% |
| CPU: 화면 전체 WebGL | 13~16% | 32~34% |
| 비트레이트 정지 / 스크롤 / WebGL | 590 / 1000~1290 / 1540 kbps | 680 / 1550 / 1540 kbps |
| 화질(SSIM): 초당 240 / 960 / 1800px 스크롤 | 0.981 / 0.968 / 0.937 | 0.982 / 0.978 / 0.976 |

화질은 같은 글 화면을 인코더에 직접 넣어 원본과 비교한 값이에요. 60프레임은 한 장마다 바뀌는 양이 적어서, 상한이 같아도 나빠지지 않았어요. 이 위의 비교표는 24프레임일 때의 값이에요.
