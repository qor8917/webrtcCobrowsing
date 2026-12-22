# 코브라우징 데모: 시스템 구성과 설정

2026-12-11 기준, 브랜치 `feat/cobrowse-demo`. 설계 배경은 [설계 문서](superpowers/specs/2026-12-10-webrtc-cobrowsing-design.md), 실행 방법은 [README](../README.md)를 보세요.

공유 화면은 `SHARE_TARGET`(서버 전체 설정)으로 고릅니다. 1~10절은 크롬(`chrome`) 기준이고, 기본값인 안드로이드 에뮬레이터(`android`)에서 달라지는 점은 [11절](#11-안드로이드-모드-share_targetandroid)에 있어요.

## 1. 개요

상담사(PC)와 고객(모바일)은 1:1로 통화해요. 통화도 브라우저끼리 직접 잇지 않고 Janus(VideoRoom)를 거쳐요. 상담사가 "화면 공유"를 누르면 Node WAS 서버가 미리 띄워둔 대기 코브라우징 인스턴스(Docker 컨테이너 1개, 안에 크롬) 하나를 그 상담에 붙이고, 그 화면이 Janus를 거쳐 두 사람에게 영상으로 가요. 두 사람의 터치·클릭·키 입력은 그 크롬으로 전달되고, 탭 바·주소창·키보드·alert/select 같은 브라우저 UI는 각자 화면에 HTML로 그려져요. 통화와 화면 공유는 서로 다른 연결이라, 공유를 켜고 꺼도 통화는 끊기지 않아요.

## 2. 구성도

```
   상담사 PC (크롬)                                        고객 폰 (안드로이드 크롬)
 ┌──────────────────┐                                    ┌──────────────────┐
 │ agent.html       │                                    │ customer.html    │
 │ 탭바·주소창·입력   │  ① 통화: 각자 Janus로 보내고 상대 것을 받음 │ 탭바·주소창·입력   │
 └──┬─────────▲─────┘     음성 + 영상 각 최대 1Mbps         └─────▲─────────┬──┘
    │②시그널링 │①통화 ④공유화면                       ①통화 ④공유화면│         │②시그널링
    │wss:8443  │ UDP 20000-20100                 UDP 20000-20100  │         │wss:8443
 ═══╪═════════╪══ Windows PC · Docker Desktop (네트워크 cobrowse-net) ═╪═════════╪═══
    ▼         │                                                   │         ▼
 ┌───────────────────────────┐   ③ Janus 제어 (ws:8188)   ┌──────────┴────────────┐
 │ Node WAS 서버             │──────────────────────────►│ janus 1.1.2           │
 │ · 정적 파일 + 시그널링      │                           │ · VideoRoom: 통화방 1개  │
 │                           │                           │ · Streaming 플러그인    │
 │ · 방·공유 관리              │   인스턴스 생성/삭제          │ · 공유마다 채널 1개      │
 │ · Janus 클라이언트          │   (/var/run/docker.sock)   └───────────▲───────────┘
 └──────┬─────────▲──────────┘                                       │ RTP H.264
        │입력·탭·주소 명령       │입력칸 위치·포커스·탭 상태·dialog          │ (5000-5099)
        ▼ ws:3001/agent    │                                       │
 ┌─────────────────────────┴───────────────────────────────────────┴──────┐
 │ 코브라우징 인스턴스 (대기 2개 미리 띄움, 공유 1건에 1개, 끝나면 삭제) · 8코어 · 2GB  │
 │  Xvfb 가상 화면 ─► Chrome (고객 화면 크기, 1배) ─►── ffmpeg (x264) ───────┘ │
 │  에이전트(Node): CDP로 터치·키 입력, 탭, alert/select/파일 선택 처리          │
 └──────────────────────────────────────────────────────────────────────────┘
```

## 3. 구성 요소

| 구성 요소 | 실행 위치 | 역할 | 주요 파일 |
|---|---|---|---|
| 상담사 페이지 | 상담사 PC 크롬 (폰에서도 열림) | 통화, 공유 시작/종료, 폰 모양 프레임 안에 공유화면, 마우스 입력 전달. 폭 700px 이하(폰)에서는 고객 페이지와 같은 배치(전체 화면 얼굴, 공유 중엔 공유화면 + 작은 얼굴) + 위에 링크·공유 버튼 줄 | `web/agent.html`, `web/cobrowse.js`, `web/input.js`, `web/call.js` |
| 고객 페이지 | 고객 폰 크롬 | 통화, 공유화면 전체 화면 표시, 터치 전달, 숨은 입력칸으로 키보드·한글 입력 | `web/customer.html` (나머지는 상담사와 공유) |
| Node WAS 서버 | Docker (`cobrowse-server`) | HTTPS 정적 파일, 시그널링 웹소켓, 방·공유 상태, Janus 클라이언트, 대기 코브라우징 인스턴스 풀·헬스체크 | `server/index.js`, `server/rooms.js`, `server/pool.js`, `server/sockets.js`, `server/janus.js`, `server/docker.js`, `server/protocol.js` |
| janus | Docker (`cobrowse-janus`) | 통화 중계 (VideoRoom 플러그인), ffmpeg가 보낸 RTP를 받아 시청자마다 WebRTC로 전달 (Streaming 플러그인) | `janus/janus.jcfg.tmpl`, `janus/entrypoint.sh` |
| 코브라우징 인스턴스 | Docker 컨테이너 (`cobrowse-browser` 이미지, 대기 풀에서 꺼내 공유 1건에 1개) | Xvfb + Google Chrome (안정판) + ffmpeg + 에이전트 | `browser/agent.js`, `browser/chrome.js`, `browser/stream.js`, `browser/input.js`, `browser/inject.js`, `browser/tabs.js`, `browser/natives.js` |

## 4. 연결과 포트

| 연결 | 프로토콜·포트 | 외부 공개 | 비고 |
|---|---|---|---|
| 페이지·시그널링 | HTTPS / WSS `8443` | 예 | 자체 서명 인증서 (`certs/`) |
| 통화·공유화면 미디어 | UDP `20000-20100` | 예 | Janus `rtp_port_range`. 사람마다 통화 2개(보내기·받기) + 공유 1개 연결. 10000번대는 이 PC의 다른 컨테이너가 사용 중 |
| 1:1 통화 | Janus VideoRoom 경유 (브라우저끼리 직접 연결 없음) | - | STUN 안 씀: Janus가 자기 주소(`nat_1_1_mapping`)를 알려줘요. TURN 없음 |
| Node WAS 서버 → Janus 제어 | WS `8188` | 아니요 | `api_secret` 필요 |
| 코브라우징 인스턴스 → Node WAS 서버 | WS `3001/agent` | 아니요 | 인스턴스마다 만들 때 준 일회용 토큰으로 인증 (`pool-ready`) |
| ffmpeg → Janus | RTP UDP `5000-5099` | 아니요 | 공유마다 4칸 고정: 영상 p, 영상 RTCP p+1, 소리 p+2, 소리 RTCP p+3 (p = 5000, 5004, …). 채널 ID = p |

## 5. 시그널링

두 사람 모두 Node WAS 서버와 웹소켓 하나(`/ws`)로만 통신해요. Node WAS 서버는 모든 메시지를 [server/protocol.js](../server/protocol.js)에서 검사하고, 통과하지 못한 메시지는 버려요.

**클라이언트 → Node WAS 서버**
- 방: `join`, `device` (고객만, 화면 크기·배율·UA·플랫폼·언어·시간대, 크롬 계열이면 클라이언트 힌트)
- 통화: `call-publish` (내 카메라 offer), `call-answer` (상대 피드 offer에 대한 answer), `call-ice` (`target: pub|sub`)
- 공유: `share-start`, `share-stop` (상담사만), `share-answer`, `share-ice`
- 공유 브라우저로 전달: `touch`, `wheel`, `key`, `text`, `tab`, `nav`, `dialog-reply`, `pick-reply`, `file-reply`, `geo-reply` (고객만, 고객 기기 위치 또는 거부)

**Node WAS 서버 → 클라이언트**
- 방: `joined` (`published`: Janus에 내 카메라가 아직 올라가 있는지. 소켓만 다시 붙었으면 true라 다시 보내지 않아요), `peer-joined`, `peer-left`
- 통화: `call-pub-answer`, `call-offer` (상대 피드. 상대 미디어가 Janus에 실제로 연결된 뒤(`webrtcup`) 보내요)
- 공유: `share-offer`, `share-error` (`busy`, `no-customer`, `failed` 등), `share-stopped`
- 공유 브라우저에서 옴: `state` (탭 목록·주소), `editables` (입력칸 위치), `focus`, `dialog` / `dialog-close`, `pick` / `pick-close`, `filechooser`, `notice`, `geo-request` (고객에게만, 사이트가 위치를 요청)

**대기 코브라우징 인스턴스 (warm pool)**

Node WAS 서버가 켜지면 고객 정보 없이 코브라우징 인스턴스를 `POOL_SIZE`(기본 2)개 미리 띄워요. 크롬은 빈 화면으로 떠 있고 ffmpeg는 아직 안 켜요.

```mermaid
sequenceDiagram
  participant S as Node WAS 서버 (pool.js)
  participant B as 대기 코브라우징 인스턴스
  S->>B: 인스턴스 생성 (Docker 컨테이너, 일회용 토큰만)
  Note over B: Xvfb, 크롬(빈 화면) 시작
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
| 크롬이나 인스턴스가 죽음 | 웹소켓 끊김 (크롬이 죽으면 에이전트가 스스로 종료) | 크롬 본체를 죽이자 즉시 교체 |
| 멈춤 | `health`에 두 번 연속 대답 없음 (약 15초) | `docker pause`한 인스턴스가 약 15초 뒤 교체 |
| 오래 대기 | 25~35분 (인스턴스마다 조금씩 다르게, 한꺼번에 교체되지 않게) | |
| 시작 실패 | 60초 안에 `pool-ready` 안 옴 | |

공유를 누르면 명단 맨 앞의 것을 꺼내 **한 번 더 `health`로 확인**하고(2초 안에 대답 없으면 버리고 다음 것), 명단이 비어 있으면 새로 뜨는 것을 기다려요. 한 번 공유에 쓴 인스턴스는 쿠키·입력 기록이 남아서 **다시 명단에 넣지 않고 삭제**해요.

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
  Note over B: 탭마다 고객 UA 적용, google.com 열기
  B->>J: ffmpeg RTP 송출 시작 (영상 1개 + 소리 1개, 소리는 PulseAudio 가상 출력에서 녹음)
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

연결이 끊기면 Node WAS 서버는 30초 동안 재접속을 기다려요. 재접속하면 새 `share-offer`를 보내고, 공유 브라우저에 `resync`를 요청해 탭·입력칸 상태를 다시 보내게 해요.

## 6. 현재 설정값

### 영상

| 항목 | 값 | 위치 | 이유 |
|---|---|---|---|
| 캡처 | x11grab, **초당 24프레임**, 마우스 커서 없음 | [browser/stream.js](../browser/stream.js) | 15(스크롤이 뚝뚝 끊겨 보임)와 30(ffmpeg CPU 약 2배, 같은 상한에서 한 장당 비트 절반)의 중간 |
| 렌더링 배율 | **항상 1배** (폰 배율 무시) | [browser/agent.js](../browser/agent.js) `DPR` | 2배는 픽셀이 4배라 크롬·ffmpeg 부하가 커요. 대신 폰에서 글자가 덜 선명해요 |
| 코덱 | H.264 baseline, level 4.0, yuv420p, pt 96 | stream.js, Janus 채널 `42e028` | 폰 하드웨어 디코딩 |
| 인코더 | libx264 `superfast`, `zerolatency`, **스레드 2개** | stream.js | ultrafast는 블록 경계를 안 다듬어서 스크롤 때 뭉개져요. 스레드는 아래 측정 참고 |
| 화질 방식 | **CRF 28**, `maxrate 1500k`, `bufsize 500k` | stream.js | 필요한 만큼만 보내고 움직일 때 최대 1.5Mbps. 고객 회선은 통화 영상(1Mbps)도 같이 받아서 낮췄어요. bufsize는 순간 몰림 허용량: ffmpeg가 프레임을 한꺼번에 보내서, 몰린 양 ÷ 회선 속도만큼 네트워크에서 지연돼요(3000k일 때 최대 약 1초 → 500k는 약 0.17초) |
| 키프레임 | **1초마다** (`-g 24`, 24프레임), 장면 전환 키프레임 없음 | stream.js | 패킷 손실로 멈춘 화면은 다음 키프레임에 복구돼요(Janus가 키프레임 요청을 ffmpeg에 못 전해서). 새 시청자도 최대 1초 대기 |
| 통화 영상 상한 | 상담사·고객 각 **1Mbps** (`maxBitrate`) | [web/call.js](../web/call.js) `MAX_VIDEO_BPS` | 상한일 뿐, 네트워크가 나쁘면 WebRTC가 더 낮춰요 |
| 자동재생 | 막히면 음소거로 재생 + "🔊 탭해서 소리 켜기" | call.js `playRemote` | 크롬은 터치 전에는 소리 있는 영상을 자동재생하지 않아요 |

### 코브라우징 인스턴스

| 항목 | 값 | 위치 |
|---|---|---|
| CPU | **8코어** (`NanoCpus 8e9`, 이 PC 논리 코어 16개의 절반). 상한일 뿐 미리 떼어두지 않음. 일꾼(코어) 지정(`CpusetCpus`)은 안 함 | [server/docker.js](../server/docker.js) |
| 메모리 | **2GB**, 공유 메모리 1GB | docker.js |
| 대기 개수 | **2개** (`POOL_SIZE` 환경변수). 대기 중 크롬은 빈 화면 | [server/pool.js](../server/pool.js), [server/index.js](../server/index.js) |
| 헬스체크 | 5초마다 `health`, 2번 연속 무응답이면 교체. 꺼낼 때 한 번 더(2초). 25~35분 지나면 교체. 60초 안에 준비 안 되면 삭제 | pool.js |
| 수명 | 공유 종료 시 삭제, 재사용 안 함 | [server/rooms.js](../server/rooms.js) |
| 가상 화면 | Xvfb 2000×2000, 크롬 kiosk 모드 | [browser/chrome.js](../browser/chrome.js) |
| 크롬 옵션 | 자동화 표시 끔, 권한 요청 자동 거부, 한국어, 번역·미디어 라우터 끔 | chrome.js |
| 렌더링 | GPU 없음: 화면 합성·그리기는 소프트웨어, **WebGL은 SwiftShader**(CPU)로 동작 (`--enable-unsafe-swiftshader`). 평소 페이지 CPU는 그대로(스크롤 20%) | chrome.js |
| 위치 권한 | 사이트가 위치를 물으면 고객 화면에 허용/차단 창(사이트별·공유별 한 번). 허용하면 고객 기기 위치를 `setGeolocationOverride`로 넣고 그 사이트만 권한 허용, 차단·60초 무응답이면 거부 | browser/natives.js, inject.js, web/cobrowse.js |
| 고객 브라우저 정보 | 크롬은 고객을 모를 때 떠서, `claim` 때 탭마다 CDP로 적용: UA·플랫폼·Accept-Language (`setUserAgentOverride`), 시간대 (`setTimezoneOverride`), 언어 (`setLocaleOverride`). 크롬 계열 고객은 클라이언트 힌트도 고객 것, Safari 고객은 Safari처럼 힌트 없음(`navigator.userAgentData`도 없음). 실행 옵션 UA는 일반 안드로이드 크롬 | [browser/tabs.js](../browser/tabs.js), chrome.js |
| 시작 페이지 | `https://www.google.com` (`claim` 받은 뒤 열기) | docker.js `START_URL` |

### 입력

| 항목 | 값 | 위치 | 이유 |
|---|---|---|---|
| PC 마우스 | 양쪽 페이지 모두 **진짜 마우스**로 전달: 왼쪽 버튼 드래그 = 글자 선택, 더블·트리플 클릭 = 단어·줄 선택, 휠 = 스크롤. 상담사의 터치스크린·펜은 손가락으로 전달 | [web/lib.js](../web/lib.js) `pointerPath`, [browser/input.js](../browser/input.js) | 고객 링크를 PC에서 열면 마우스가 안 먹던 문제, 드래그로 글자를 선택하고 싶다는 요청 |
| 터치 재생 | 손가락이 움직인 시각(`t`)대로 간격을 다시 맞춰 재생, 최대 0.1초 대기 | [browser/input.js](../browser/input.js) `MAX_WAIT_MS` | 몰려서 도착한 터치를 크롬이 빠른 튕기기로 읽어 스크롤이 튀던 문제 |
| 터치 전송 | 크롬 응답을 기다리지 않고 순서대로 전송 | input.js | 크롬은 다음 프레임(약 17ms) 뒤에 응답해서, 기다리면 터치가 밀려요 |
| 키보드 열기 | 고객이 입력칸을 탭할 때만 (아이폰은 탭 안에서만 키보드를 열 수 있어요) | [web/input.js](../web/input.js) | |
| 키보드 닫기 | 새 페이지가 열리면 공유 브라우저가 "포커스 없음"을 보냄. 고객이 키보드를 내리면(화면 높이가 120px 넘게 늘어나면) 숨은 입력칸 포커스 해제 | [browser/inject.js](../browser/inject.js), [web/lib.js](../web/lib.js) `keyboardClosed` | 엔터 후 키보드가 안 내려가던 문제, 스크롤 때 다시 올라오던 문제 |
| 키·단축키 | 입력칸 밖에서는 모든 키를 누름/뗌 그대로, Ctrl·Shift·Alt·Meta 상태와 함께 전달 (마우스·휠도 같은 상태 전달). 입력칸 안에서는 숨은 입력칸이 처리하고 선택 범위를 양쪽이 맞춤. 공유 페이지에서 Ctrl+C·X로 복사한 글자는 누른 사람의 클립보드로 | [web/input.js](../web/input.js), [browser/input.js](../browser/input.js), [browser/inject.js](../browser/inject.js) | 원격 화면에서 마우스로 고른 범위가 백스페이스로 안 지워지던 문제 |
| 입력칸 위치 스캔 | 스크롤·변경 후 0.2초 간격 | inject.js | |

### 제한과 보안

| 항목 | 값 |
|---|---|
| 동시 공유 | 3건 (`maxShares`) |
| 탭 | 최대 5개 |
| 재접속 대기 | 30초 |
| 공유 시작 대기 | 15초 (대기 인스턴스가 있으면 실측 약 0.4초, 전에는 인스턴스를 새로 띄워 약 3초) |
| 기기 화면 | 가로·세로 200~2000px, 배율 1~4 |
| 웹소켓 메시지 | 최대 12MB (파일 첨부 7MB) |
| Janus | `api_secret` 필수 (공유 브라우저 안의 웹페이지가 Janus를 조작하지 못하게) |
| 방 ID | 영문·숫자·`-` 1~64자. 잘못된 고객 링크는 안내 문구 표시 |

## 7. 최적화 이력과 측정값

측정은 이 PC(Docker 16코어)에서 실제 공유를 띄워 위키백과 또는 네이버 모바일 페이지로 했어요. CPU는 1코어 = 100% 기준이에요.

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

## 9. 알려진 한계

- **공유화면은 네트워크에 맞춰 줄지 않아요.** ffmpeg → Janus 경로에는 혼잡 제어가 없어요. 회선이 1.5Mbps를 못 받으면 스크롤할 때 화면이 깨지고, 다음 키프레임(최대 1초)에 복구돼요. 같은 회선의 통화 음성에도 영향을 줄 수 있어요. 해결하려면 상한을 낮추거나 화질을 두 벌 보내야 해요(simulcast).
- **상한을 순간적으로 넘어요.** 예전 `bufsize 3000k`일 때 스크롤 중 1초 평균 최대 3.9Mbps(상한 3Mbps)가 측정됐어요. 지금(`1500k`/`500k`)은 1초에 최대 약 2Mbps까지로 계산되고, 다시 재지는 않았어요.
- **구글 CAPTCHA:** 공유할 때마다 쿠키 없는 새 프로필이라 자주 떠요. 봇 탐지 우회는 하지 않아요.
- **1배 렌더링:** 폰에서 글자가 덜 선명해요.
- **WebGL은 CPU로 그려요.** 지도·3D처럼 무거운 WebGL 페이지는 CPU를 많이 써요. 페이지가 보낸 셰이더 코드를 샌드박스 없이 실행하므로, `--no-sandbox`와 마찬가지로 코브라우징 인스턴스(컨테이너)가 유일한 벽이에요.
- **통화도 서버를 거쳐요.** 서버(Janus)가 꺼지거나 재시작하면 통화도 끊겨요. 대신 고객은 서버 주소(UDP 20000-20100)에만 닿으면 되고, 상담사와 고객이 서로 닿을 필요는 없어요. TURN은 여전히 없어서, 고객 쪽 방화벽이 UDP를 막으면 연결되지 않아요.
- **보류한 작은 문제:** textarea 줄바꿈, Backspace 키, 아이폰 터치 ID 겹침, 공유 시작 중 종료하면 Janus 채널이 남을 수 있음, Janus 연결이 끊기면 Node WAS 서버 재시작 필요, 재접속 시 열려 있던 alert 다시 안 뜸, 안드로이드 키보드가 올라오면 공유 영상이 줄어듦.

## 10. 확인하는 방법

- **인스턴스 CPU·메모리:** `docker stats`, 또는 코브라우징 인스턴스만 `docker ps --filter label=cobrowse=1`
- **인스턴스 안 프로세스:** `docker exec <이름> ps -eo pcpu,rss,comm --sort=-pcpu`
- **CPU 한도에 막혔는지:** `docker exec <이름> cat /sys/fs/cgroup/cpu.stat` 의 `nr_throttled`
- **받는 영상 양:** 상담사 크롬 `chrome://webrtc-internals` → 공유 연결의 `inbound-rtp (video)`
- **테스트:** `npm --prefix server test`, `npm --prefix web test`, 브라우저 테스트는 README 참고

## 11. 안드로이드 모드 (`SHARE_TARGET=android`)

2026-12-16 기준, 브랜치 `feat/android-emulator`. 설계는 [안드로이드 설계 문서](superpowers/specs/2026-12-16-android-emulator-share-design.md)를 보세요.

크롬 대신 **안드로이드 에뮬레이터 화면**을 공유해요. 통화, 시그널링, Janus Streaming, 대기 풀은 크롬 모드와 같고, 코브라우징 인스턴스만 다른 이미지(`cobrowse-android`)로 떠요.

```
cobrowse-android 컨테이너 (/dev/kvm, 4GB, 8코어, AVD 화면 720×1600, 최대 15 fps)
  에뮬레이터 (Android 14, google_apis x86_64, 창 없음)
    └ scrcpy-server v3.1: 화면을 H.264로, 소리를 Opus로 인코딩 (안드로이드 안의 소프트웨어 인코더)
         │ 소켓 3개 (영상·소리·제어), adb reverse
  Node 에이전트 (android/agent.js)
    · 영상·소리 → RTP로 포장만 해서 Janus로 (다시 인코딩 안 함, ffmpeg 없음)
    · 터치·마우스·휠·키 → scrcpy 제어 메시지
```

| 항목 | 값 | 이유·실측 |
|---|---|---|
| 화면 크기 | 고객 CSS 크기 × 1 (8의 배수), 밀도 160 | 안드로이드 dp = 고객 CSS px. 390×844 폰 → 392×848. 상한은 AVD 화면 720×1600 |
| 영상 | H.264 Constrained Baseline, 최대 1.5Mbps, 최대 15fps, 키프레임 1초 | 화면이 바뀔 때만 프레임이 나와요. 정지 화면은 거의 0 |
| 새 시청자 | Janus에서 미디어 연결(`webrtcup`) → 에이전트가 scrcpy `RESET_VIDEO` | 정지 화면에서도 바로 그림이 나오게 |
| 소리 | Opus 48kHz, RTP 20ms 간격 | 실측: Janus에 소리 패킷이 계속 들어옴 (age 4~17ms) |
| 대기 개수 / 동시 공유 | 1 / 1, 에뮬레이터는 전체 1개 (`maxContainers`) | 공유가 대기 인스턴스를 가져가면 새로 띄우지 않고, 공유가 끝나 지운 뒤에 띄워요(부팅 약 30~45초). 그 사이 공유를 누르면 부팅을 기다려요 |
| 시작 제한 / 공유 시작 제한 | 180초 / 120초 | 대기가 비어 있으면 새로 부팅하는 걸 기다려요 |
| 대기 교체 주기 | 4시간 | 다시 부팅하는 비용이 커서 |
| 렌더링 | Windows GPU (`-gpu host`, WSL의 D3D12 → Mesa d3d12). 컨테이너에 GPU(`--gpus all`)와 `/usr/lib/wsl`을 넘기고, 에뮬레이터 렌더러용으로 Xvfb를 띄워요. `/dev/dxg`가 없으면 SwiftShader(CPU). `ANDROID_GPU=0`이면 GPU를 안 넘겨요 | 실측: 드래그 30 fps에서 CPU 3.8코어 → 2.5코어. 기본 어댑터는 AMD 내장 GPU. NVIDIA(`MESA_D3D12_DEFAULT_ADAPTER_NAME=NVIDIA`)도 2.6코어로 차이 없음. Xvfb 없이 `-gpu host`면 렌더러가 안 떠요 |
| 내비게이션 | 3버튼 (◁ ○ □) | 가장자리 제스처는 고객 폰 브라우저의 '뒤로'와 겹쳐요 |
| 키보드 | 영상 속 안드로이드 화면 키보드 (`hw.keyboard=no`). PC에서는 영상을 클릭하면 숨은 입력칸에 포커스가 가서 PC 키보드와 IME(한글)로 입력 | 고객 폰의 키보드는 안 쓰여요. 키는 하나씩(`key`), 한글은 조합이 끝난 글자만(`compose`) 보내고 scrcpy 클립보드 붙여넣기로 넣어요. 조합 중인 글자는 PC 화면 왼쪽 아래 칸에만 보여요 |

**실측 (2026-12-16, 이 PC):**
- 부팅: 컨테이너 시작부터 `sys.boot_completed`까지 약 27초. 부팅 뒤 약 2분 동안 CPU 4코어를 거의 다 써요(안드로이드 백그라운드 작업). 그 뒤 대기 중 약 15%.
- 메모리: 약 3.8~3.9GB (게스트 RAM 2.5GB + 에뮬레이터·SwiftShader). 3GB 한도에서는 한도에 계속 걸려서 4GB로 올렸어요.
- 공유 시작: `share-start`부터 `share-offer`까지 2.2~2.3초 (대기 에뮬레이터가 있을 때).
- 공유 중 CPU: 화면 키보드가 떠 있는 정지 화면에서 약 110~130%.
- 스크롤 중 영상 (616×1456, 손가락 드래그 30초, 2026-12-16): 4코어 13 fps → 쓰지 않는 구글 앱을 끄니 22.5 fps → 6코어 29.8 fps(상한 30). 8코어는 차이 없음. 그 뒤 AVD 화면을 1080×2400 → 720×1600으로 줄이고 영상을 1배(408×968)로 하니 4코어로 30 fps. 에뮬레이터는 `wm size`와 상관없이 AVD 화면 전체를 소프트웨어로 그려서(RenderThread 약 2.6코어), 해상도만 낮춰서는 줄지 않았어요(1080×2400에서 1배도 4코어 21.7 fps). 마지막으로 최대 fps를 15로 낮추고 코어를 3개로: 15 fps 상한에서 4코어 15, 3코어 15, 2코어 14.8 fps. 에뮬레이터는 화면이 움직이는 동안 받은 코어를 다 쓰므로 코어 수가 곧 CPU 사용량 상한이에요. 사용성이 느리다는 의견에 따라 8코어·30 fps(한도에 막히는 구간 2%)로 했다가, GPU 렌더링으로 바꾼 뒤 최대 15 fps로 낮췄어요. 앱이 켜져 있으면 게스트 RAM 2GB가 차서 스왑을 계속 읽어요(30초에 스왑 인 5,600 → 끈 뒤 1,200). 그래서 부팅 때 포토·Gmail·검색 앱 등을 꺼요(YouTube는 쓰려고 다시 켬)(`android/emulator.js` `BLOAT`).
- 입력: 고객 스와이프로 앱 서랍 열기, 상담사 마우스 클릭으로 검색창 선택, PC 키보드로 영문 입력까지 확인 (화면 캡처로 확인. 브라우저에서 영상을 직접 본 확인은 아직 안 함).

**안드로이드 모드의 한계:**
- **한글은 붙여넣기라서 순서를 시간으로 맞춰요.** 앱은 붙여넣기를 자기 차례에 처리해서, 바로 뒤의 붙여넣기나 지우기가 앞지를 수 있어요(측정: 붙여넣기 60ms 간격이면 글자가 바뀜, 120ms면 정확. 조합 중 글자를 지우고 다시 붙이면 "한글"이 "ㄱ글"이 됨). 그래서 붙여넣기 뒤 250ms 동안은 아무것도 보내지 않고, 그 사이 끝난 글자는 한 번에 붙여넣어요(`android/input.js` `createTyper`). 한글 직후의 키는 최대 250ms 늦어요. 기기가 아주 바쁘면 여전히 순서가 바뀔 수 있어요.
- **키 → 화면 지연 (2026-12-17, 이 PC, 상담사 크롬 페이지에서 측정):** 중간값 128ms → 공유화면 영상의 재생 버퍼 목표를 0으로(`jitterBufferTarget`) 한 뒤 95~96ms.
- 탭바·주소창·alert/select 시트·파일 선택·위치 전달은 크롬 전용이라 없어요.
- 화면이 정지한 동안 패킷이 손실되면 다음 화면 변화까지 깨진 그림이 남을 수 있어요(키프레임은 화면이 바뀔 때만 나와요).
- 고객 폰을 돌려 폭이 바뀌면 `wm size`를 다시 적용하는데, 인코더가 다시 시작되는 짧은 동안의 터치는 버려질 수 있어요.
- RTCP를 안 보내서 영상·소리 싱크 보정이 없어요.
