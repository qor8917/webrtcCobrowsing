# 안드로이드 에뮬레이터 화면 공유 설계

작성일: 2026-12-16
브랜치: `feat/android-emulator` (기반: `feat/cobrowse-demo`)
상태: v2 (빌더 리뷰 반영)

표기: **[결정]** = 사용자가 정한 것, **[내 판단]** = 설계자가 정한 것(검토 필요), **[시험 확인]** = 2026-12-16 시험 빌드(spike)로 확인한 것.

---

## 1. 의도

지금 공유 화면은 컨테이너 안 Xvfb 위의 크롬이다. 여기에 **안드로이드 OS 자체**(홈 화면, 앱 서랍, 설정, 알림창)를 공유하는 방식을 추가한다. 상담사와 고객이 폰 하나를 같이 만지듯 조작한다. 안드로이드 안에서 크롬을 띄우는 게 아니라 안드로이드를 그대로 쓰는 것이다. **[결정]**

통화, 시그널링, Janus Streaming으로 두 사람에게 나눠 보내는 경로, 대기 컨테이너 풀은 그대로 쓴다. 바뀌는 것은 "공유되는 대상"이다.

## 2. 목표 / 비목표 / 실패 조건

### 목표
1. 서버 전체 설정 `SHARE_TARGET=android|chrome`으로 공유 대상을 고른다. 기본값은 `android`. 바꾸려면 서버를 다시 시작한다. **[결정]**
2. 크롬과 안드로이드는 **완전히 다른 Docker 이미지와 컨테이너**다: `cobrowse-browser`(기존), `cobrowse-android`(신규). 서버는 설정된 종류만 만든다. **[결정]**
3. 안드로이드 화면과 소리를 Janus로 보내 상담사·고객이 같이 본다.
4. 두 사람의 터치(멀티터치), PC 마우스, 휠, PC 키보드(영문·숫자·특수키)가 에뮬레이터로 들어간다.
5. 공유가 끝나면 컨테이너를 지운다. 고객마다 깨끗한 기기에서 시작한다. (크롬과 같음)
6. 에뮬레이터 화면 비율을 고객 폰 화면에 맞춘다.

### 비목표 (이번에 안 함)
- **한글 입력**: 나중에 넣는다. **[결정]** (방법 메모는 9절)
- Google Play 스토어, 특정 앱 미리 설치
- 안드로이드 모드에서 탭바·주소창·alert/select 시트·파일 선택·위치 전달 (모두 크롬 전용 기능)
- 상담사가 공유할 때마다 크롬/안드로이드를 고르는 것 (서버 전체 설정만)

### 실패 조건 (동작은 해도 실패로 본다)
- 크롬 모드(`SHARE_TARGET=chrome`)가 지금과 다르게 동작한다.
- 공유를 켰는데 화면이 안 나오거나, 새로 들어온 시청자가 화면이 바뀔 때까지 검은 화면을 본다.
- 터치 좌표가 어긋난다.

## 3. 제약

- 이 PC: Windows 11 + Docker Desktop (WSL2). WSL2에 `/dev/kvm` 있음, 코어 16개, 메모리 약 15GB. **[시험 확인]**
- 에뮬레이터는 KVM이 있어야 쓸 만한 속도가 난다. 컨테이너에 `/dev/kvm`을 붙인다.
- 에뮬레이터 하나가 메모리 약 3GB, 코어 2~4개를 쓴다. 크롬 컨테이너(2GB)보다 무겁다.
- 부팅 32~33초 (CPU 4개, 메모리 4GB 제한). **[시험 확인]** 그래서 대기 풀이 필수다.

## 4. 방법 비교 (화면을 어떻게 잡고 입력을 어떻게 넣나)

| 방법 | 내용 | 장단점 |
|---|---|---|
| A. Xvfb + 에뮬레이터 창 + x11grab | 지금 크롬과 같은 녹화 경로 | stream.js 재사용. 창 테두리를 잘라내야 하고, 입력은 따로 만들어야 하고, 인코딩을 한 번 더 함 |
| B. 창 없이 + gRPC 화면 | 에뮬레이터 gRPC로 화면·입력 | 깔끔하지만 원본 이미지를 초당 수십 장 넘겨 CPU를 많이 씀. gRPC 라이브러리 추가 |
| **C. scrcpy-server (선택)** | 안드로이드 안에서 scrcpy-server가 화면을 H.264로 인코딩, 같은 연결로 소리(Opus)·멀티터치·키·클립보드 | 다시 인코딩하지 않음, 영상·소리·입력이 한 도구로 해결, 나중에 한글은 클립보드 붙여넣기로 가능. scrcpy 연결 형식을 Node에서 직접 구현해야 함 |

사용자가 C를 골랐다. **[결정]** scrcpy 버전은 **v3.1로 고정**한다 (연결 형식이 버전마다 바뀜). **[내 판단]**

### 4.1 시험 빌드로 확인한 것 [시험 확인]
- 컨테이너(`--device /dev/kvm`) 안에서 Android 14 (`google_apis` x86_64) 부팅 OK.
- scrcpy-server가 소프트웨어 인코더 `c2.android.avc.encoder`로 H.264 출력. 프로파일 **Constrained Baseline** → WebRTC에서 그대로 재생 가능.
- `wm size 720x1560` + `wm density 280` 후 영상이 정확히 720x1560, 검은 띠 없음, 재부팅 불필요.
- scrcpy는 **화면이 바뀔 때만 프레임을 보낸다.** 정지 화면에서는 거의 아무것도 안 온다.

### 4.2 RTP로 포장하는 곳: ffmpeg 대신 Node [내 판단, 대화 때와 달라진 점]
대화에서는 "ffmpeg `-c copy`로 RTP 포장"을 추천했다. 구현 직전 확인해 보니 ffmpeg로는 안 맞는다:
- scrcpy 원본 H.264 스트림에는 **시간 정보가 없다.** ffmpeg는 초당 25장이라고 가정해 타임스탬프를 붙인다. 그런데 scrcpy는 화면이 바뀔 때만 프레임을 보내서, 정지 후 움직이면 타임스탬프가 실제 시간과 어긋난다. 브라우저의 지터 버퍼가 꼬여 지연이 늘거나 끊긴다.
- 소리(Opus)는 패킷 경계 없이 이어 붙인 원본으로는 ffmpeg가 읽을 수 없다.

그래서 scrcpy의 프레임 헤더(타임스탬프, 키프레임 표시, 크기)를 그대로 쓰는 **작은 RTP 포장기**를 Node 에이전트에 넣는다. H.264는 RFC 6184(단일 NAL + FU-A 분할), Opus는 패킷 하나당 RTP 하나. 안드로이드 이미지에는 ffmpeg가 필요 없다. 다시 인코딩하지 않는다는 점은 그대로다.

## 5. 구성

```
상담사·고객 ◄─WebRTC─ Janus Streaming ◄─RTP(영상 p, 소리 p+2)─┐
                                                              │
┌─ cobrowse-android 컨테이너 ─────────────────────────────────┴──────────┐
│ 에뮬레이터 (Android 14, KVM)                                            │
│   └ scrcpy-server v3.1 ──영상/소리/제어 소켓 3개 (adb reverse)──► Node 에이전트 │
│                                                    · RTP 포장 → Janus    │
│                                                    · 터치/키 → scrcpy 제어 │
│ Node 에이전트 ◄──ws:3001/agent──► Node WAS 서버 (기존 그대로)              │
└──────────────────────────────────────────────────────────────────────┘
```

### 5.1 서버 (`server/`)
- `index.js`: `SHARE_TARGET`을 읽는다 (없으면 `android`, `android`/`chrome` 외의 값이면 시작 실패). `docker`, `pool`, `rooms`에 넘긴다.
- `docker.js`: 종류별 컨테이너 스펙. 이름표(`cobrowse=1`)는 같게 두어 시작 시 청소(`removeAllBrowsers`)가 둘 다 지운다.
  - chrome: 지금 그대로 (`cobrowse-browser`, 2GB, 8코어, shm 1GB).
  - android: `cobrowse-android`, `/dev/kvm` 장치, 메모리 4GB, 코어 4개. 실측 사용량 약 3.9GB (3GB로 시작했다가 한도에 계속 걸려 올림).
- `pool.js`, `rooms.js`: 바뀌는 로직 없음. 종류별 기본값만 다르게 넘긴다 **[내 판단]**:

  | 값 | android | chrome (지금 그대로) | 이유 |
  |---|---|---|---|
  | 대기 개수 `POOL_SIZE` | 1 | 2 | 메모리 |
  | 동시 공유 한도 `maxShares` | 2 | 3 | 대기 1 + 공유 2 = 에뮬레이터 3개 × 4GB = 12GB. WSL2 15GB 안에서 Janus·서버 몫을 남김. 넘으면 지금처럼 `busy` |
  | 컨테이너 시작 제한 `startTimeoutMs` | 180초 | 60초 | 부팅 30초 이상 + 동시 부팅 여유 |
  | 공유 시작 제한 `shareTimeoutMs` | 120초 | 15초 | 대기 에뮬레이터가 없을 때(서버 직후, 연속 공유, 교체 중) 새로 부팅하는 시간을 기다린다. 상담사 버튼은 그동안 지금처럼 "시작 중…" |
  | 대기 컨테이너 교체 주기 `maxAgeMs` | 4시간 | 30분 | 크롬은 오래 두면 메모리가 늘어 교체하지만, 에뮬레이터는 교체할 때마다 30초 이상 CPU를 쓰고 그동안 대기가 비어 있다 |

  모두 환경변수로 바꿀 수 있게 할 필요는 없다. `POOL_SIZE`만 지금처럼 환경변수로 덮어쓸 수 있다.
- `rooms.js`:
  - `joined` 메시지에 `target`을 붙인다. 클라이언트가 이걸 보고 툴바를 숨기고 화면 높이를 다르게 잰다.
  - 시청자의 Janus 핸들이 `webrtcup`(미디어 연결 완료)이 되면 컨테이너에 `keyframe` 메시지를 보낸다. 안드로이드 에이전트는 scrcpy `RESET_VIDEO`로 키프레임을 새로 만든다. 크롬 에이전트는 모르는 메시지라 무시한다(지금도 `routes[m.type]?.()`).
- `protocol.js`: 바뀌는 것 없음. 기존 `touch`/`mouse`/`wheel`/`key`를 그대로 쓴다.

### 5.2 안드로이드 컨테이너 (`android/`, 신규)
크롬 컨테이너(`browser/`)와 파일을 공유하지 않는다. **[결정: 완전 분리]** 그래서 터치 속도 맞추기 함수(`paceTouch`)는 복사한다.

- `Dockerfile`: `node:20-bookworm-slim` + JDK(빌드 때 sdkmanager용) + 에뮬레이터 라이브러리, Android SDK cmdline-tools → `platform-tools`, `emulator`, `system-images;android-34;google_apis;x86_64`, AVD `pixel_6`(`hw.keyboard=no`로 화면 키보드가 뜨게), scrcpy-server v3.1 jar.
- 에이전트 시작 순서 (대기 풀 단계):
  1. 에뮬레이터 실행: `-no-window -no-boot-anim -no-snapshot -gpu swiftshader_indirect -accel on`
  2. `sys.boot_completed=1`까지 기다림
  3. 설정: 3버튼 내비게이션(◁ ○ □) **[내 판단: 고객 폰의 가장자리 제스처와 겹치지 않게]**, 화면 꺼짐 방지, 자동 회전 끔
  4. scrcpy-server jar를 미리 밀어 넣음
  5. 서버에 접속해 `pool-ready`
- `health`: `adb shell echo` 응답 (2초 제한).
- `claim` (공유 시작):
  1. 화면 크기 = 고객 CSS 크기 × s, 8의 배수로 맞춤. 밀도 = 160 × s. 그래서 안드로이드의 dp 크기는 항상 고객 CSS 크기와 같다(앱 배치가 고객 폰과 같은 크기 기준). **[내 판단]**
     - s = min(1.5, 1080 / 짧은 변, 2400 / 긴 변). 보통 폰(390×844)이면 1.5배(584×1264). 크롬 모드의 1배보다 선명하고, 고객 폰 실제 해상도(보통 3배)보다 인코딩이 훨씬 가볍다.
     - 상한 1080×2400은 시험 빌드에서 소프트웨어 인코더가 실제로 처리한 크기다. PC로 들어온 고객(창이 크거나 가로)도 이 안으로 줄어든다. 가로로 넓은 PC 창이면 안드로이드가 태블릿 배치로 보이는데, 고객이 PC인 경우는 드물어 그대로 둔다.
  2. `wm size`, `wm density` 적용
  3. TCP 27183에서 대기 + `adb reverse localabstract:scrcpy tcp:27183`
  4. scrcpy-server 실행. 옵션: `tunnel_forward=false`, `audio_codec=opus`, `video_bit_rate=1500000`(크롬 모드 상한과 같음), `max_fps=30`, `capture_orientation=@0`(앱이 화면을 돌려도 영상은 세로 고정 → 터치 좌표 안 어긋남), `video_codec_options=i-frame-interval:int=1`, `send_device_meta=false`, `send_dummy_byte=false`, `clipboard_autosync=false`
  5. scrcpy가 영상 → 소리 → 제어 순서로 접속해 옴. 영상·소리를 RTP로 Janus에 보내기 시작
  6. `ready`
- `resize` (고객 폰이 돌아가서 폭이 바뀜. 주소창이 숨거나 나타나는 높이 변화는 고객 페이지가 애초에 보내지 않는다: `web/lib.js shouldResendDevice`): `wm size`/`wm density` 다시 적용. scrcpy가 화면 크기 변화를 감지해 인코더를 다시 시작한다. 터치 좌표 기준 크기도 바꾼다.
- `keyframe`, `resync`: scrcpy `RESET_VIDEO` (0.5초에 한 번까지).
- scrcpy가 죽거나 에뮬레이터가 죽으면 에이전트가 종료 → 서버가 공유를 `failed`로 정리 (크롬과 같은 방식).

### 5.3 scrcpy v3.1 연결 형식 (원본 소스에서 확인)
- 소켓 순서: 영상, 소리, 제어. `tunnel_forward=false`면 안드로이드가 우리 TCP 포트로 이 순서대로 접속한다.
- 영상 소켓: 처음 12바이트 = 코덱 ID(`h264`), 폭, 높이. 이후 프레임마다 12바이트 헤더(8바이트: bit63 설정 패킷, bit62 키프레임, 나머지 pts(µs) + 4바이트 크기) + 데이터(Annex-B).
- 소리 소켓: 처음 4바이트 = 코덱 ID(`opus`). 0이면 "소리 못 잡음, 영상만 계속", 1이면 오류. 이후 영상과 같은 프레임 헤더.
- 제어 메시지 (빅엔디언):
  - 키(0): action u8, keycode i32, repeat i32, metastate i32
  - 텍스트(1): 길이 u32 + UTF-8
  - 터치(2): action u8, pointerId i64, x i32, y i32, 화면폭 u16, 화면높이 u16, 압력 u16 고정소수점, actionButton i32, buttons i32
  - 스크롤(3): x i32, y i32, 화면폭 u16, 화면높이 u16, 가로 i16 고정소수점, 세로 i16 고정소수점, buttons i32
  - 영상 다시 시작(17): 내용 없음
- 터치의 화면 크기가 현재 영상 크기와 다르면 scrcpy가 그 터치를 버린다. 그래서 에이전트는 자기가 적용한 화면 크기를 기준으로 보낸다.

### 5.4 RTP 포장
- H.264: 설정 패킷(SPS/PPS)은 저장해 두고 **키프레임마다 앞에 다시 붙인다.** 중간에 들어온 시청자도 디코딩을 시작할 수 있게 하기 위해서다. NAL이 1188바이트 이하면 그대로, 넘으면 FU-A로 나눈다. 프레임의 마지막 패킷에 marker. 타임스탬프 = pts × 90 / 1000. PT 96 (Janus 마운트포인트와 같음).
- Opus: 설정 패킷(OpusHead)은 버린다. 패킷 하나 = RTP 하나. 타임스탬프 = pts × 48 / 1000. PT 111.
- RTCP는 보내지 않는다. Janus Streaming은 RTP만으로 동작한다. 영상과 소리의 입술 싱크 보정이 없어지는데, 화면 공유라 문제 삼지 않는다. **[내 판단]**

### 5.5 입력 변환
| 받은 메시지 | 에뮬레이터로 |
|---|---|
| `touch` (points = 지금 닿아 있는 손가락) | 새 손가락 DOWN, 계속 있는 손가락 MOVE, 사라진 손가락 UP. `cancel`은 모두 UP. 상담사와 고객의 손가락 ID가 겹치지 않게 상담사 ID에 10을 더한다. 크롬 모드처럼 보낸 쪽 시간 간격대로 재생(paceTouch) |
| `mouse` (PC 마우스) | 손가락 하나로 (down/move/up). 안드로이드에서 마우스 드래그로 목록이 스크롤되는 게 자연스럽다 **[내 판단]** |
| `wheel` | 스크롤 이벤트, 세로 값 = −dy/100을 −1~1로 자름 |
| `key` 글자 하나 (Ctrl/Alt/Meta 없음) | 텍스트 주입 (down 또는 press 때만) |
| `key` 특수키 | 안드로이드 keycode: Enter 66, Backspace 67, Delete 112, Tab 61, Escape 111, 방향키 19~22, Home 122, End 123, PageUp 92, PageDown 93 |
| `key` Ctrl+영문자 | 해당 글자 keycode(29~54) + Ctrl 메타 상태 (복사·붙여넣기·전체 선택) |
| `tab`, `nav`, `text`, `dialog-reply` 등 | 무시 |

### 5.6 웹 (`web/`)
- `lib.js` `deviceInfo(win, uaData, toolbarH = TOOLBAR_H)`: 화면 높이에서 툴바 높이를 빼는 값을 인자로 받는다. 기본값은 지금과 같다.
- `customer.html`: `joined.target`이 `android`면 툴바 높이 0으로 `device`를 보낸다.
- `cobrowse.js`: `joined.target`이 `android`면 상자에 `cb-android` 클래스를 붙인다.
- `style.css`: `.cb-android`에서 툴바를 숨기고, 상담사 페이지 화면 높이 계산에서 툴바 88px를 뺀다.
- `input.js`: 바꾸지 않는다. 안드로이드 에이전트는 `editables`/`focus`를 보내지 않으므로 숨은 입력칸과 키보드 버튼은 쓰이지 않는다. 고객은 영상 속 안드로이드 키보드를 누른다. 상담사 PC 키보드는 지금처럼 `key`로 간다.

### 5.7 배포
- `docker-compose.yml`: 서버 환경변수에 `SHARE_TARGET=${SHARE_TARGET:-android}`. 이미지 빌드용 서비스 `android-image`(profile `image`, `./android` → `cobrowse-android`).
- `.env.example`, README, `docs/architecture.md`에 설정과 빌드 방법을 적는다.

## 6. 테스트
- 안드로이드 에이전트 (Windows에서 `node --test`로 도는 순수 함수만): RTP 포장(단일 NAL, FU-A 분할, marker, 타임스탬프, SPS/PPS 다시 붙이기, Opus), scrcpy 프레임 헤더 파서(여러 조각으로 나뉘어 온 데이터), 제어 메시지 바이트(터치·키·텍스트·스크롤·리셋), 터치 → DOWN/MOVE/UP 변환, 키 변환.
- 서버: 컨테이너 스펙(종류별 이미지·장치·메모리), 알 수 없는 `SHARE_TARGET` 거부, `joined`에 `target`, 시청자 `webrtcup` 때 `keyframe` 전송.
- 웹: `deviceInfo` 툴바 높이 인자.
- 실제 확인: 안드로이드 이미지를 빌드하고 서버를 띄워 공유 시작 → 상담사 페이지에 화면이 나오는지, 마우스로 앱 서랍 열기·스크롤, 키 입력, 소리, `docker stats` 메모리.

## 7. 위험과 확인할 것
- **정지 화면과 키프레임**: scrcpy는 화면이 바뀔 때만 프레임을 보낸다. 새 시청자는 `webrtcup` 때 `RESET_VIDEO`로 해결한다. 패킷이 손실됐는데 화면이 정지해 있으면 다음 변화까지 깨진 화면이 남을 수 있다. 실제로 보고 심하면 에이전트가 정지 중에 주기적으로 `RESET_VIDEO`를 보낸다.
- **소리**: 창 없는 에뮬레이터에서 scrcpy가 `c2.android.opus.encoder`로 소리 스트림을 연다(코덱 ID `opus` 수신). **[시험 확인]** 실제 소리가 들리는지는 구현 후 확인한다. 캡처가 안 되는 경우 scrcpy가 "소리 없음"(0)을 보내고 영상만 계속된다.
- **메모리**: 대기 1 + 동시 공유 2 = 에뮬레이터 3개 × 4GB = 12GB 상한 (실측 개당 약 3.9GB). WSL2 15GB에서 빠듯하다.
- **대기 에뮬레이터가 없을 때**: 공유 시작이 30초 이상 걸린다(새로 부팅). 실패가 아니라 "시작 중…"으로 기다린다.
- **화면 크기 변경 중 터치**: `resize` 직후 scrcpy 인코더가 다시 시작되는 짧은 동안 들어온 터치는 버려질 수 있다.

## 8. 빌더에게 맡기는 것
- 에뮬레이터 실행 옵션과 라이브러리 목록의 세부 조정
- 모듈 나누기, 함수 이름
- 테스트 세부

## 9. 나중에: 한글 입력 메모
scrcpy 클립보드 설정(`SET_CLIPBOARD`, paste=1)으로 글자를 붙여넣는 방식이 가장 간단하다. 크롬 모드처럼 고객 폰 키보드로 입력받으려면 안드로이드에서 "입력칸이 포커스됨"을 알아내야 하는데, scrcpy에는 그 기능이 없어 별도 장치(접근성 서비스 등)가 필요하다.
