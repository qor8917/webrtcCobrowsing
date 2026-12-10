# WebRTC 코브라우징 데모 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 1:1 상담(상담사 PC, 고객 모바일) 중 상담사가 화면 공유를 켜면, 세션 전용 Docker 컨테이너의 크롬(Xvfb) 화면을 Janus로 두 사람에게 보내고 두 사람의 입력·탭·네이티브 UI를 그 크롬으로 되돌려 보내는 데모.

**Architecture:** Node 서버 하나가 정적 웹 서빙, 클라이언트 WSS 시그널링, Janus WebSocket API 제어, Docker Engine API로 세션별 브라우저 컨테이너 생성/삭제를 맡는다. 브라우저 컨테이너는 Xvfb + Chromium(kiosk) + ffmpeg(x11grab → H.264 RTP → Janus Streaming mountpoint) + 에이전트(puppeteer-core로 CDP 조작, Node에 WS로 접속)로 구성된다. 클라이언트는 기존 P2P 통화와 완전히 별개의 RTCPeerConnection으로 Janus 스트림을 받고, 탭 바·주소창·대화상자·선택 시트는 HTML로 직접 그린다.

**Tech Stack:** Node 20 (ESM), `ws`, `puppeteer-core`, Debian bookworm 패키지 `janus`, `chromium`, `xvfb`, `ffmpeg`, `fonts-noto-cjk`; 테스트는 `node:test`; 프론트는 프레임워크/빌드 없는 ES 모듈; docker-compose (Docker Desktop, Windows 11).

**Spec:** `docs/superpowers/specs/2026-12-10-webrtc-cobrowsing-design.md`

## Global Constraints

- 실행 환경: Windows 11 + Docker Desktop(WSL2). Janus에 host 네트워크 모드 사용 금지(불가).
- Janus 미디어 UDP 범위: `10000-10100`, 호스트에 그대로 공개. `nat_1_1_mapping` = `.env`의 `HOST_IP`.
- ffmpeg → Janus 내부 RTP 포트: `5000-5099` (호스트에 공개하지 않음). mountpoint id = RTP 포트 번호.
- Janus WS(8188)와 에이전트용 WS(3001)는 호스트에 공개하지 않는다. 호스트 공개는 HTTPS `8443`과 UDP `10000-10100`뿐.
- Docker 네트워크 이름: `cobrowse-net`. 브라우저 이미지 이름: `cobrowse-browser`. 컨테이너 라벨: `cobrowse=1`.
- 시작/새 탭 기본 주소: `https://www.google.com`.
- 영상: H.264 constrained baseline, level 4.0 (`profile-level-id=42e028;packetization-mode=1`), 15fps, 1Mbps 고정, 키프레임 15프레임(1초)마다, RTP payload type 96.
- 렌더링 배율 = `min(고객 DPR, 2)`. 원격 CSS 화면 = 고객 `innerWidth` × (`innerHeight` − `TOOLBAR_H`), `TOOLBAR_H = 88` (탭 행 40 + 주소창 행 48).
- 탭 최대 5개. 동시 공유 최대 3건. 재접속 유예 30초. 공유 시작 후 `ready`까지 제한 15초. Janus keepalive 25초.
- 컨테이너 제한: CPU 1코어(`NanoCpus: 1e9`), 메모리 1GiB, ShmSize 1GiB, AutoRemove.
- 공유 연결은 P2P 통화와 별개의 RTCPeerConnection. 공유 시작/종료가 P2P 연결을 재협상하거나 닫으면 안 된다.
- 다른 도메인 iframe 처리 안 함: 주입 스크립트는 메인 프레임에서만 동작.
- 의존성은 서버 `ws`, 브라우저 에이전트 `ws` + `puppeteer-core`만. Docker API는 `node:http`의 `socketPath`로 직접 호출, 정적 서빙도 직접 구현.
- 비밀번호 입력란의 값은 클라이언트로 보내는 메시지(`editables`, `focus`)에 절대 넣지 않는다.

## Review Focus

1. 깨진 JSON, 모르는 type, NaN 좌표, 7MB 넘는 파일 등 잘못된 클라이언트 메시지 → 조용히 버리고 서버는 계속 동작 (Task 4 `parseClientMessage` 테스트).
2. 주소창에 `javascript:`, `file:///`, `chrome://` 입력 → 이동하지 않고 구글 검색어로 처리 (Task 7 `toUrl` 테스트).
3. 탭 4개일 때 상담사·고객이 동시에 `+` → 정확히 5개, 6번째 없음 (Task 7 동시 `newTab` 테스트).
4. 브라우저 컨테이너가 끝내 접속하지 않음(이미지 없음, 크롬 크래시) → 15초 안에 `share-error`, 컨테이너·mountpoint·포트 모두 정리 (Task 8 timeout 테스트).
5. 고객 폰 키보드가 올라와 `innerHeight`만 줄어듦 → 원격 화면 크기 재조정 안 함; 대화상자에 두 사람이 동시에 응답 → 첫 응답만 적용 (Task 10 `shouldResendDevice`, Task 11 중복 응답 테스트).

---

## 파일 구조

```
.gitignore                    node_modules/, certs/, .env
.env.example                  HOST_IP=192.168.0.10
README.md                     실행 방법, 방화벽, 폰 인증서 신뢰
docker-compose.yml
scripts/gen-cert.sh           자체 서명 인증서 (SAN: IP:$HOST_IP, DNS:localhost)
janus/Dockerfile              debian:bookworm-slim + apt janus
janus/janus.jcfg.tmpl         rtp_port_range, nat_1_1_mapping=${HOST_IP}
janus/janus.plugin.streaming.jcfg
janus/entrypoint.sh           템플릿 치환 후 janus 실행
server/Dockerfile             context = 저장소 루트 (web/ 포함)
server/package.json           type: module, deps: ws, test: node --test
server/index.js               진입점: HTTPS+WSS(/ws, 8443), HTTP+WS(/agent, 3001), 배선
server/static.js              정적 파일 서빙
server/janus.js               Janus WS API 클라이언트 + mountpointBody
server/docker.js              Docker Engine API 클라이언트
server/protocol.js            클라이언트 메시지 검증
server/rooms.js               방, P2P 중계, 유예, 공유 생명주기
server/test/*.test.js
browser/Dockerfile
browser/package.json          type: module, deps: ws, puppeteer-core
browser/agent.js              진입점: 디스플레이→크롬→WS→탭→스트림→ready, 메시지 라우팅
browser/chrome.js             Xvfb, Chromium 실행
browser/stream.js             ffmpeg 인자/프로세스
browser/url.js                주소창 입력 → URL
browser/tabs.js               탭/내비게이션/뷰포트/상태
browser/input.js              터치/휠/키/텍스트 → CDP
browser/inject.js             페이지 주입 스크립트 (편집 요소, 포커스, 선택형 가로채기, 값 설정)
browser/natives.js            대화상자, 선택 시트, 파일 선택
browser/test/fixtures/page.html
browser/test/*.test.js
web/package.json              {"type":"module","scripts":{"test":"node --test"}}
web/index.html                새 상담 만들기 → agent.html?room=<id>
web/agent.html, web/customer.html, web/style.css
web/lib.js                    순수 함수 (테스트 대상)
web/call.js                   WS 연결 + P2P 통화
web/cobrowse.js               공유 수신, 탭 바/주소창, 대화상자·시트
web/input.js                  입력 캡처, 숨은 입력창(키보드)
web/test/lib.test.js
```

## 메시지 프로토콜 (모든 태스크 공통 계약)

모든 메시지는 JSON `{type, ...}`.

**클라이언트 → 서버** (`protocol.js`가 검증; 역할 제한은 괄호)

| type | 필드 |
|---|---|
| `join` | `room` (`/^[A-Za-z0-9-]{1,64}$/`), `role` (`agent`\|`customer`) |
| `device` (customer) | `w` 정수 200–2000, `h` 정수 200–3000, `dpr` 1–4, `ua` 문자열 ≤512 |
| `p2p` | `data` 객체 (상대에게 그대로 중계) |
| `share-start`, `share-stop` (agent) | — |
| `share-answer` | `jsep: {type:'answer', sdp: string}` |
| `share-ice` | `candidate`: 객체 또는 `null` |
| `touch` | `phase` (`start`\|`move`\|`end`\|`cancel`), `points: [{x,y,id}]` 0–5개, x/y 0–1, id 정수 0–9 |
| `wheel` | `x`, `y` 0–1, `dy` 숫자 \|dy\| ≤ 5000 |
| `key` | `key` ∈ `Enter, Tab, Escape, ArrowUp, ArrowDown, ArrowLeft, ArrowRight` |
| `text` | `value` 문자열 ≤10000, `selStart`, `selEnd` 정수 0–10000 |
| `tab` | `action` (`new`\|`close`\|`activate`), `id`? 문자열 ≤16 |
| `nav` | `action` (`go`\|`back`\|`forward`\|`reload`), `url`? 문자열 ≤2048 |
| `dialog-reply` | `id` ≤16, `accept` bool, `text`? ≤10000 |
| `pick-reply` | `id` ≤16, `value` 문자열 ≤1000 또는 문자열 배열 ≤100 |
| `file-reply` | `id` ≤16, `files: [{name ≤255, data base64}]`, data 합계 ≤ 7MiB 원본 기준 |

`FORWARD_TYPES` = `touch, wheel, key, text, tab, nav, dialog-reply, pick-reply, file-reply` → 서버가 `from: role`을 붙여 브라우저 에이전트로 전달.

**서버 → 클라이언트:** `joined {role, peerPresent}`, `peer-joined`, `peer-left`, `p2p {data}`, `share-offer {jsep}`, `share-stopped`, `share-error {reason: 'no-customer'|'busy'|'timeout'|'failed'}`, 그리고 브라우저 에이전트 이벤트 중계.

**브라우저 에이전트 → 서버:** 첫 메시지 `hello {sessionId, token}`, 스트림 시작 후 `ready`. 이후 이벤트(서버가 두 클라이언트에 방송, `filechooser`만 마지막 입력자에게):
- `state {tabs: [{id, title, url}], activeId}`
- `editables {items: [{x, y, w, h, inputType, value}]}` (0–1 정규화, password는 `value: ''`)
- `focus {editable, inputType?, value?, selStart?, selEnd?}`
- `dialog {id, kind: 'alert'|'confirm'|'prompt'|'beforeunload', message, defaultValue}`, `dialog-close {id}`
- `pick {id, kind: 'select'|'date'|'time'|'datetime-local'|'month'|'week'|'color', options?: [{value, label, selected}], multiple?, value?}`, `pick-close {id}`
- `filechooser {id, multiple}`
- `notice {text}`

**서버 → 브라우저 에이전트:** 전달된 클라이언트 메시지(`from` 포함), `resize {w, h}`, `resync`.

---

### Task 1: 저장소, compose, Janus 컨테이너, HTTPS 정적 서버

**Files:**
- Create: `.gitignore`, `.env.example`, `README.md`, `docker-compose.yml`, `scripts/gen-cert.sh`, `janus/Dockerfile`, `janus/janus.jcfg.tmpl`, `janus/janus.plugin.streaming.jcfg`, `janus/entrypoint.sh`, `server/Dockerfile`, `server/package.json`, `server/static.js`, `server/index.js`, `web/index.html`
- Test: `server/test/static.test.js`, `server/test/fixtures/www/index.html`

**Interfaces:**
- Produces: `serveStatic(rootDir: string) -> (req, res) => void` (`server/static.js`). `server/index.js`는 `CERT_DIR`(기본 `/app/certs`), `WEB_DIR`(기본 `/app/web`), `HTTPS_PORT`(기본 8443) 환경변수를 읽는다.

- [ ] **Step 1: `git init`, `.gitignore`(node_modules/, certs/, .env), `.env.example` 작성 후 첫 커밋**

- [ ] **Step 2: 실패하는 테스트 작성** — `server/test/static.test.js` (포트 0 http 서버에 `serveStatic(fixtures/www)` 장착)

```js
test('serves index.html for /', async () => {
  const r = await get('/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /^text\/html/);
});
test('blocks path traversal', async () => {
  assert.equal((await get('/../static.test.js')).status, 404);
  assert.equal((await get('/%2e%2e/static.test.js')).status, 404);
});
test('404 for missing file', async () => {
  assert.equal((await get('/nope.js')).status, 404);
});
```

- [ ] **Step 3: 실패 확인** — Run: `cd server && npm install && npm test` / Expected: FAIL (`static.js` 없음)

- [ ] **Step 4: `serveStatic` 구현** — GET만, `decodeURIComponent` 후 `path.resolve`한 경로가 root 밖이면 404, `/` → `index.html`, content-type: `.html .js .css .svg .png .ico .json`.

- [ ] **Step 5: 통과 확인** — Run: `cd server && npm test` / Expected: PASS 3

- [ ] **Step 6: Janus 이미지와 compose 작성**
  - `janus/Dockerfile`: `FROM debian:bookworm-slim`, `apt-get install -y --no-install-recommends janus`, 설정 파일 복사, `ENTRYPOINT ["/entrypoint.sh"]`.
  - `janus.jcfg.tmpl`: `media: { rtp_port_range = "10000-10100" }`, `nat: { nat_1_1_mapping = "${HOST_IP}" }`, 나머지는 기본값.
  - `janus.plugin.streaming.jcfg`: `general: {}`만 (spike mountpoint는 Task 3에서 추가).
  - `entrypoint.sh`: `sed "s/\${HOST_IP}/$HOST_IP/" janus.jcfg.tmpl > /etc/janus/janus.jcfg`, `HOST_IP` 비어 있으면 에러로 종료, `exec janus`.
  - `docker-compose.yml`: 서비스 `janus`(build ./janus, env HOST_IP, ports `10000-10100:10000-10100/udp`), `server`(build context `.`, dockerfile `server/Dockerfile`, ports `8443:8443`, volumes `/var/run/docker.sock:/var/run/docker.sock`, `./certs:/app/certs:ro`, env `JANUS_URL=ws://janus:8188`, `AGENT_WS=ws://server:3001/agent`), `browser-image`(build ./browser, `image: cobrowse-browser`, `profiles: ["image"]`; Task 3에서 Dockerfile 생성). `networks: default: name: cobrowse-net`.
  - `server/index.js`: HTTPS 서버에 `serveStatic(WEB_DIR)`만 연결 (WS는 이후 태스크).
  - `scripts/gen-cert.sh`: `openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=cobrowse" -addext "subjectAltName=IP:${HOST_IP},DNS:localhost" -keyout certs/key.pem -out certs/cert.pem` (`.env`에서 HOST_IP 읽기).
  - `web/index.html`: 자리표시 페이지.
  - `README.md`: `.env` 작성 → `bash scripts/gen-cert.sh` → `docker compose up -d --build`; 관리자 PowerShell에서 방화벽 허용 `New-NetFirewallRule -DisplayName cobrowse-udp -Direction Inbound -Protocol UDP -LocalPort 10000-10100 -Action Allow`, 같은 방식으로 TCP 8443.

- [ ] **Step 7: 기동 확인**
  Run: `docker compose up -d --build janus server && docker compose logs janus | grep -i -E "websockets|streaming"` / Expected: WebSockets 서버 8188 시작, Streaming 플러그인 로드 로그.
  Run: `curl -k https://localhost:8443/` / Expected: index.html 내용.
  Janus 패키지에서 WebSockets 전송이 꺼져 있으면 `janus.transport.websockets.jcfg`를 복사해 `ws = true, ws_port = 8188`로 켠다.

- [ ] **Step 8: Commit** — `git add -A && git commit -m "chore: scaffold compose, janus image, https static server"`

---

### Task 2: Janus WebSocket 클라이언트

**Files:**
- Create: `server/janus.js`
- Test: `server/test/janus.test.js` (가짜 Janus: `ws.WebSocketServer`, 서브프로토콜 `janus-protocol`)

**Interfaces:**
- Produces (`server/janus.js`):
  - `class Janus { constructor(url: string, {keepaliveMs = 25000} = {}) }`
  - `connect(): Promise<void>` — WS 열기(서브프로토콜 `janus-protocol`) → `{janus:'create'}` → `sessionId` 저장 → keepalive 타이머 시작
  - `attach(plugin = 'janus.plugin.streaming'): Promise<number>` → handleId
  - `message(handleId, body, jsep?): Promise<{data, jsep}>` — 같은 transaction의 `ack`는 건너뛰고 `success` 또는 `event`에서 resolve, `janus:'error'` 또는 `plugindata.data.error_code`가 있으면 reject
  - `trickle(handleId, candidate | null): Promise<void>` — `null`이면 `{completed: true}`
  - `detach(handleId): Promise<void>`, `close(): void`
  - `mountpointBody(id: number, port: number): object`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test('connect creates session and sends keepalive', async () => {
  // fake replies {janus:'success', data:{id: 111}} to create
  const j = new Janus(url, { keepaliveMs: 20 });
  await j.connect();
  assert.equal(j.sessionId, 111);
  await waitFor(() => fake.received.some(m => m.janus === 'keepalive' && m.session_id === 111));
});
test('message resolves on event after ack, with jsep', async () => {
  // fake: on message -> {janus:'ack'} then {janus:'event', plugindata:{data:{streaming:'event'}}, jsep:{type:'offer', sdp:'v=0'}}
  const r = await j.message(222, { request: 'watch', id: 5000 });
  assert.deepEqual(r.jsep, { type: 'offer', sdp: 'v=0' });
});
test('message resolves on success for sync requests', ...);   // r.data.streaming === 'created'
test('message rejects on plugin error', async () => {
  // fake: {janus:'success', plugindata:{data:{error_code:456, error:'No such mountpoint'}}}
  await assert.rejects(j.message(222, { request: 'destroy', id: 1 }), /No such mountpoint/);
});
test('mountpointBody pins h264 settings', () => {
  assert.deepEqual(mountpointBody(5000, 5000), {
    request: 'create', type: 'rtp', id: 5000, description: 'cobrowse-5000', permanent: false,
    media: [{ type: 'video', mid: 'v', port: 5000, pt: 96, codec: 'h264',
              fmtp: 'profile-level-id=42e028;packetization-mode=1' }],
  });
});
```

- [ ] **Step 2: 실패 확인** — Run: `cd server && npm test` / Expected: FAIL (`janus.js` 없음)
- [ ] **Step 3: 위 Interfaces대로 `server/janus.js` 구현** — transaction은 `crypto.randomUUID()`, 대기 중 요청은 `Map<transaction, {resolve, reject}>`.
- [ ] **Step 4: 통과 확인** — Run: `cd server && npm test` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -am "feat(server): janus websocket client"`

---

### Task 3: 영상 스파이크 — 폰이 Janus 스트림을 받는지 확인 (게이트)

가장 위험한 부분(Windows Docker Desktop의 UDP 포워딩과 ICE)을 다른 코드보다 먼저 확인한다. 실패하면 **Task 4 이후로 진행하지 말고 결과를 사용자에게 보고**한다.

**Files:**
- Create: `browser/Dockerfile`, `browser/package.json`, `web/spike.html`
- Modify: `janus/janus.plugin.streaming.jcfg` (spike mountpoint), `server/index.js` (임시 spike 라우트 + `/ws` WSS)
- 이 태스크의 spike 코드는 Task 12에서 삭제한다.

**Interfaces:**
- Consumes: `Janus` (Task 2)
- Produces: `cobrowse-browser` 이미지의 기본 패키지 — `browser/Dockerfile`: `FROM node:20-bookworm-slim`, `apt-get install -y --no-install-recommends chromium xvfb ffmpeg fonts-noto-cjk fonts-noto-color-emoji`, `WORKDIR /app`, `npm ci --omit=dev`, `COPY . .`, `CMD ["node","agent.js"]`. `browser/package.json`: type module, deps `ws`, `puppeteer-core`, `"test": "node --test"`.

- [ ] **Step 1: spike mountpoint 추가** — `janus.plugin.streaming.jcfg`에 `spike: { type = "rtp" id = 1 description = "spike" media = ({ type = "video" mid = "v" port = 5004 pt = 96 codec = "h264" fmtp = "profile-level-id=42e028;packetization-mode=1" }) }`
- [ ] **Step 2: 서버 임시 라우트** — `/ws` WSS 열기. `{type:'spike-watch'}` → `attach()` → `message(h, {request:'watch', id:1})` → `{type:'share-offer', jsep}` 전송. `{type:'share-answer', jsep}` → `message(h, {request:'start'}, jsep)`. `{type:'share-ice', candidate}` → `trickle`.
- [ ] **Step 3: `web/spike.html`** — WSS 연결, `spike-watch` 전송, offer 수신 → 새 `RTCPeerConnection` → answer, `<video autoplay playsinline muted>`에 트랙 연결.
- [ ] **Step 4: 테스트 패턴 송출**
  Run: `docker compose --profile image build browser-image && docker compose up -d --build`
  Run: `docker run --rm -d --name spike-src --network cobrowse-net --entrypoint ffmpeg cobrowse-browser -re -f lavfi -i testsrc=size=720x1280:rate=15 -c:v libx264 -preset ultrafast -tune zerolatency -profile:v baseline -level 4.0 -pix_fmt yuv420p -g 15 -keyint_min 15 -sc_threshold 0 -b:v 1M -maxrate 1M -bufsize 1M -an -payload_type 96 -f rtp "rtp://janus:5004?pkt_size=1200"`
- [ ] **Step 5: PC 확인** — PC 크롬에서 `https://localhost:8443/spike.html` / Expected: 움직이는 테스트 패턴.
- [ ] **Step 6: 폰 확인** — 같은 Wi-Fi의 iPhone Safari와 Android 크롬에서 `https://<HOST_IP>:8443/spike.html`(인증서 경고 → 계속) / Expected: 테스트 패턴 재생.
  안 되면 순서대로: 방화벽 규칙(README) → `docker compose logs janus`에서 ICE 실패 → PC의 `chrome://webrtc-internals` 후보 쌍. 그래도 안 되면 멈추고 사용자에게 보고(대안: WSL mirrored 네트워킹, TURN — 범위 밖).
- [ ] **Step 7: 정리 및 Commit** — `docker rm -f spike-src`; `git add -A && git commit -m "spike: phone receives janus h264 stream"`

---

### Task 4: 클라이언트 메시지 검증

**Files:**
- Create: `server/protocol.js`
- Test: `server/test/protocol.test.js`

**Interfaces:**
- Produces (`server/protocol.js`):
  - `FORWARD_TYPES: Set<string>`
  - `validateClient(msg: object, role: 'agent'|'customer'|null): boolean` — 위 프로토콜 표 그대로. `role === null`이면 `join`만 허용.
  - `parseClientMessage(raw: string|Buffer, role): object|null` — JSON 파싱 실패 또는 검증 실패 시 `null`.

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test('join requires valid room and role', () => {
  assert.equal(validateClient({ type: 'join', room: 'abc-123', role: 'agent' }, null), true);
  assert.equal(validateClient({ type: 'join', room: 'a b', role: 'agent' }, null), false);
  assert.equal(validateClient({ type: 'join', room: 'abc', role: 'admin' }, null), false);
  assert.equal(validateClient({ type: 'touch', phase: 'start', points: [] }, null), false);
});
test('role-restricted messages', () => {
  assert.equal(validateClient({ type: 'share-start' }, 'customer'), false);
  assert.equal(validateClient({ type: 'share-start' }, 'agent'), true);
  assert.equal(validateClient({ type: 'device', w: 390, h: 756, dpr: 3, ua: 'x' }, 'agent'), false);
});
test('device ranges', () => {
  assert.equal(validateClient({ type: 'device', w: 390, h: 756, dpr: 3, ua: 'x' }, 'customer'), true);
  assert.equal(validateClient({ type: 'device', w: NaN, h: 756, dpr: 3, ua: 'x' }, 'customer'), false);
  assert.equal(validateClient({ type: 'device', w: 390, h: 756, dpr: 0, ua: 'x' }, 'customer'), false);
});
test('touch points normalized and limited', () => {
  const p = (x, y, id = 0) => ({ x, y, id });
  assert.equal(validateClient({ type: 'touch', phase: 'start', points: [p(0.5, 0.5)] }, 'customer'), true);
  assert.equal(validateClient({ type: 'touch', phase: 'start', points: [p(1.5, 0.5)] }, 'customer'), false);
  assert.equal(validateClient({ type: 'touch', phase: 'move', points: Array.from({ length: 6 }, (_, i) => p(0.1, 0.1, i)) }, 'customer'), false);
});
test('key whitelist and text cap', () => {
  assert.equal(validateClient({ type: 'key', key: 'Enter' }, 'agent'), true);
  assert.equal(validateClient({ type: 'key', key: 'F5' }, 'agent'), false);
  assert.equal(validateClient({ type: 'text', value: 'x'.repeat(10001), selStart: 0, selEnd: 0 }, 'customer'), false);
});
test('file-reply size cap 7MiB', () => {
  const big = 'A'.repeat(Math.ceil(7 * 1024 * 1024 * 4 / 3) + 8);
  assert.equal(validateClient({ type: 'file-reply', id: 'f1', files: [{ name: 'a.png', data: big }] }, 'customer'), false);
  assert.equal(validateClient({ type: 'file-reply', id: 'f1', files: [] }, 'customer'), true);
});
test('unknown types and garbage rejected', () => {
  assert.equal(validateClient({ type: 'eval', code: '1' }, 'agent'), false);
  assert.equal(parseClientMessage('{bad json', 'agent'), null);
  assert.equal(parseClientMessage('null', 'agent'), null);
  assert.deepEqual(parseClientMessage('{"type":"share-stop"}', 'agent'), { type: 'share-stop' });
});
```

- [ ] **Step 2: 실패 확인** — Run: `cd server && npm test` / Expected: FAIL
- [ ] **Step 3: `server/protocol.js` 구현** — 타입별 검증 함수 테이블, 필드는 `Number.isFinite`/`Number.isInteger`로 검사.
- [ ] **Step 4: 통과 확인** — Run: `cd server && npm test` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -am "feat(server): client message validation"`

---

### Task 5: Docker Engine API 클라이언트

**Files:**
- Create: `server/docker.js`
- Test: `server/test/docker.test.js`

**Interfaces:**
- Produces (`server/docker.js`):
  - `dockerApi(method, path, body?): Promise<{status: number, json: any}>` — `http.request({socketPath: '/var/run/docker.sock', path: '/v1.43' + path})`
  - `browserContainerSpec({sessionId, token, rtpPort, width, height, dpr, ua}): object`
  - `createDocker({api = dockerApi} = {}) -> {createBrowser(opts): Promise<string>, removeContainer(id): Promise<void>, removeAllBrowsers(): Promise<void>}` — `createBrowser`는 `POST /containers/create` 후 `POST /containers/{id}/start`, `removeContainer`는 `DELETE /containers/{id}?force=true`이고 404는 무시, `removeAllBrowsers`는 `GET /containers/json?all=true&filters={"label":["cobrowse=1"]}` 후 각각 삭제.

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test('browserContainerSpec pins image, env, limits, network', () => {
  const s = browserContainerSpec({ sessionId: 's1', token: 't', rtpPort: 5000, width: 390, height: 668, dpr: 2, ua: 'UA' });
  assert.equal(s.Image, 'cobrowse-browser');
  assert.deepEqual(s.Labels, { cobrowse: '1' });
  assert.deepEqual(s.Env.sort(), ['AGENT_WS=ws://server:3001/agent', 'DPR=2', 'HEIGHT=668', 'JANUS_HOST=janus',
    'RTP_PORT=5000', 'SESSION_ID=s1', 'START_URL=https://www.google.com', 'TOKEN=t', 'UA=UA', 'WIDTH=390'].sort());
  assert.deepEqual(s.HostConfig, { NetworkMode: 'cobrowse-net', Memory: 1073741824, NanoCpus: 1e9,
    ShmSize: 1073741824, AutoRemove: true });
});
test('createBrowser creates then starts', async () => {
  const calls = []; const api = async (m, p, b) => { calls.push([m, p]); return { status: 201, json: { Id: 'c1' } }; };
  assert.equal(await createDocker({ api }).createBrowser({ sessionId: 's1', token: 't', rtpPort: 5000, width: 390, height: 668, dpr: 2, ua: 'UA' }), 'c1');
  assert.deepEqual(calls, [['POST', '/containers/create'], ['POST', '/containers/c1/start']]);
});
test('removeContainer ignores 404', async () => {
  const api = async () => ({ status: 404, json: {} });
  await createDocker({ api }).removeContainer('gone');
});
```

- [ ] **Step 2: 실패 확인** — Run: `cd server && npm test` / Expected: FAIL
- [ ] **Step 3: `server/docker.js` 구현** (`AGENT_WS`는 `process.env.AGENT_WS ?? 'ws://server:3001/agent'`)
- [ ] **Step 4: 통과 확인** — Run: `cd server && npm test` / Expected: PASS
- [ ] **Step 5: Commit** — `git commit -am "feat(server): docker engine api client"`

---

### Task 6: 방, P2P 중계, 재접속 유예 + 1:1 통화 페이지

**Files:**
- Create: `server/rooms.js`, `web/package.json`, `web/lib.js`, `web/call.js`, `web/agent.html`, `web/customer.html`, `web/style.css`
- Modify: `server/index.js` (`/ws`에 `parseClientMessage` → `rooms` 배선, spike 라우트는 Task 12까지 유지), `web/index.html` (새 상담 → `agent.html?room=<crypto.randomUUID().slice(0,8)>`, 상담사 화면에 고객 링크 `customer.html?room=<id>` 표시)
- Test: `server/test/rooms.test.js`, `web/test/lib.test.js`

**Interfaces:**
- Produces (`server/rooms.js`):
  - `createRooms({janus, ctrlHandle, docker, makeToken, graceMs = 30000, shareTimeoutMs = 15000, maxShares = 3}) -> {onClientMessage(conn, msg), onClientClose(conn), onAgentMessage(conn, msg), onAgentClose(conn)}` — 네 메서드 모두 `Promise<void>`를 반환(테스트가 await)
  - `conn`은 `{send(str), close()}`를 가진 객체. rooms가 `conn.role`, `conn.room`을 기록한다. 역할별로 연결은 하나이고, 같은 역할로 다시 join하면 이전 연결을 대체한다.
- Produces (`web/lib.js`): `TOOLBAR_H = 88`, `deviceInfo(win) -> {w: win.innerWidth, h: win.innerHeight - TOOLBAR_H, dpr: win.devicePixelRatio, ua: win.navigator.userAgent}`
- Produces (`web/call.js`): `connect({room, role, onMessage}) -> {send(obj)}` (같은 origin의 `wss://…/ws`, 끊기면 1초 후 재접속하고 `join` 재전송), `startCall({send, role, localVideo, remoteVideo}) -> {onMessage(msg)}` — `getUserMedia({audio, video})`, STUN `stun:stun.l.google.com:19302`. 상담사가 offerer이고, `joined{peerPresent:true}` 또는 `peer-joined` 때 기존 pc를 닫고 새 offer. `p2p` 메시지만 처리한다.

- [ ] **Step 1: 실패하는 테스트 작성** — `server/test/rooms.test.js` (가짜 conn: `sent` 배열에 JSON 파싱해 저장; `mock.timers.enable({apis: ['setTimeout']})`)

```js
test('join notifies peers', () => {
  rooms.onClientMessage(a, { type: 'join', room: 'r1', role: 'agent' });
  assert.deepEqual(a.sent.at(-1), { type: 'joined', role: 'agent', peerPresent: false });
  rooms.onClientMessage(c, { type: 'join', room: 'r1', role: 'customer' });
  assert.deepEqual(c.sent.at(-1), { type: 'joined', role: 'customer', peerPresent: true });
  assert.deepEqual(a.sent.at(-1), { type: 'peer-joined' });
});
test('p2p relayed to the other peer only', () => {
  rooms.onClientMessage(a, { type: 'p2p', data: { sdp: 'x' } });
  assert.deepEqual(c.sent.at(-1), { type: 'p2p', data: { sdp: 'x' } });
  assert.equal(a.sent.filter(m => m.type === 'p2p').length, 0);
});
test('rejoin within 30s grace: no peer-left', () => {
  rooms.onClientClose(c); mock.timers.tick(29_000);
  rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer' });
  mock.timers.tick(5_000);
  assert.equal(a.sent.some(m => m.type === 'peer-left'), false);
});
test('no rejoin within 30s: peer-left', () => {
  rooms.onClientClose(c); mock.timers.tick(30_000);
  assert.deepEqual(a.sent.at(-1), { type: 'peer-left' });
});
```

`web/test/lib.test.js`:

```js
test('deviceInfo subtracts toolbar', () => {
  assert.deepEqual(deviceInfo({ innerWidth: 390, innerHeight: 844, devicePixelRatio: 3, navigator: { userAgent: 'UA' } }),
    { w: 390, h: 756, dpr: 3, ua: 'UA' });
});
```

- [ ] **Step 2: 실패 확인** — Run: `cd server && npm test; cd ../web && npm test` / Expected: FAIL
- [ ] **Step 3: `rooms.js`의 join/relay/device 저장/유예, `web/lib.js` 구현**
- [ ] **Step 4: 통과 확인** — Run: `cd server && npm test; cd ../web && npm test` / Expected: PASS
- [ ] **Step 5: 통화 페이지 작성** — `call.js`, `agent.html`(왼쪽 폰 프레임 자리, 오른쪽 통화 영상 2개와 "화면 공유" 버튼(Task 8에서 연결)), `customer.html`(통화 영상 전체 화면, 상담사 얼굴은 PIP). 고객 페이지는 join 직후 `device`를 전송한다.
- [ ] **Step 6: 수동 확인** — `docker compose up -d --build server`, PC에서 `https://localhost:8443/` → 새 상담, 폰에서 고객 링크 / Expected: 양방향 영상·음성. 폰 화면을 10초 잠갔다가 풀어도 통화가 유지된다.
- [ ] **Step 7: Commit** — `git add -A && git commit -m "feat: rooms, p2p call pages, reconnect grace"`

---

### Task 7: 브라우저 에이전트 코어 — 크롬, 탭, 주소창, 스트림

**Files:**
- Create: `browser/agent.js`, `browser/chrome.js`, `browser/tabs.js`, `browser/stream.js`, `browser/url.js`, `browser/test/fixtures/page.html`, `browser/test/helpers.js`
- Test: `browser/test/url.test.js`, `browser/test/stream.test.js`, `browser/test/tabs.test.js`

**Interfaces:**
- Produces:
  - `browser/url.js`: `toUrl(input: string) -> string` — `http(s)://`로 시작하면 그대로; 공백이 없고 `.`을 포함하며 `scheme:`로 시작하지 않으면 `https://` + input; 나머지는 `https://www.google.com/search?q=` + `encodeURIComponent(input.trim())`.
  - `browser/stream.js`: `ffmpegArgs({width, height, dpr, host, port}) -> string[]`, `startStream(opts) -> {restart(width, height): void, stop(): void}`. 캡처 크기는 `even(Math.round(width*dpr))` × `even(Math.round(height*dpr))`이고, `even(v) = Math.round(v/2)*2`.
  - `browser/chrome.js`: `startDisplay(): Promise<ChildProcess>` — `Xvfb :99 -screen 0 2000x2000x24 -nolisten tcp`를 띄우고 `/tmp/.X11-unix/X99`가 생길 때까지 대기. `launchChrome({dpr, ua}): Promise<Browser>` — `puppeteer.launch({executablePath: '/usr/bin/chromium', headless: false, defaultViewport: null, ignoreDefaultArgs: ['--enable-automation'], env: {...process.env, DISPLAY: ':99'}, args: ['--kiosk', '--no-sandbox', '--window-position=0,0', '--window-size=2000,2000', `--force-device-scale-factor=${dpr}`, `--user-agent=${ua}`, '--deny-permission-prompts', '--no-first-run', '--lang=ko-KR', '--disable-features=Translate']})`. (`--no-sandbox`는 shortcut이다: 컨테이너가 격리를 대신한다. 운영 전에 non-root 사용자와 seccomp 프로필로 교체.)
  - `browser/tabs.js`: `class Tabs` / `static create(browser, {width, height, startUrl, maxTabs = 5, emit}) -> Promise<Tabs>` / `newTab(url = startUrl): Promise<string|null>` (5개 초과 시 `null`과 `notice {text: '탭은 최대 5개까지 열 수 있어요'}`; 개수는 await 전에 동기적으로 예약) / `close(id)` / `activate(id)` / `go(input)` (`toUrl` 사용) / `back()` / `forward()` / `reload()` / `setViewport(width, height)` / `activePage(): Page` / `activeCdp(): CDPSession` / `state(): {tabs, activeId}` / `onPageRegistered(fn)` (Task 9–11의 페이지별 훅).
  - 탭 id는 `'t1'`, `'t2'` … 카운터. `register(page)`는 멱등이고, `browser.on('targetcreated')`(window.open 포함)와 `newTab` 양쪽에서 호출된다. 등록할 때 CDP 세션에서 `Emulation.setDeviceMetricsOverride({width, height, deviceScaleFactor: 0, mobile: true})`, `Emulation.setTouchEmulationEnabled({enabled: true, maxTouchPoints: 5})`를 적용한다. window.open으로 생긴 탭은 바로 활성화하고, 초과분은 닫으면서 notice를 보낸다. 마지막 탭을 닫으면 `startUrl`로 새 탭을 연다. 메인 프레임의 `framenavigated`와 `load`에서 `state`를 emit한다. 브라우저 CDP에서 `Browser.setDownloadBehavior({behavior: 'deny'})`를 설정한다.
  - `browser/agent.js`: 환경변수 → `startDisplay` → `launchChrome` → WS(`AGENT_WS`) 연결 후 `hello {sessionId, token}` → `Tabs.create` → `startStream` → `ready`. 메시지 라우팅: `tab`/`nav` → Tabs, `resize` → `tabs.setViewport` + `stream.restart`, `resync` → `state` 재전송(Task 10에서 editables 재스캔 추가). WS가 끊기면 `process.exit(0)`.
  - `browser/test/helpers.js`: 픽스처 http 서버(127.0.0.1, 포트 0, `fixtures/` 서빙), 테스트 파일당 디스플레이/크롬 1회 기동, `waitFor(fn, ms = 5000)`(fn이 truthy를 돌려줄 때 그 값으로 resolve), `last(type)`(수집한 emit 중 해당 type의 마지막), `centerOf(selector) -> {x, y}`(0–1 정규화), `tap(selector)`(centerOf → touch start/end를 `Input.dispatchTouchEvent`로), `pixel(x, y) -> [r, g, b]`(ffmpeg x11grab 한 프레임 crop).

- [ ] **Step 1: 실패하는 테스트 작성 (순수 함수)**

```js
// url.test.js
test('toUrl', () => {
  assert.equal(toUrl('naver.com'), 'https://naver.com');
  assert.equal(toUrl('https://a.com/x?y=1'), 'https://a.com/x?y=1');
  assert.equal(toUrl('카카오 뱅크'), 'https://www.google.com/search?q=%EC%B9%B4%EC%B9%B4%EC%98%A4%20%EB%B1%85%ED%81%AC');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings', 'data:text/html,hi'])
    assert.ok(toUrl(bad).startsWith('https://www.google.com/search?q='), bad);
});
// stream.test.js
test('ffmpegArgs pins capture and encoding', () => {
  const a = ffmpegArgs({ width: 390, height: 668, dpr: 2, host: 'janus', port: 5000 }).join(' ');
  for (const s of ['-f x11grab', '-framerate 15', '-video_size 780x1336', '-i :99.0+0,0', '-c:v libx264',
    '-profile:v baseline', '-level 4.0', '-pix_fmt yuv420p', '-g 15', '-b:v 1M', '-maxrate 1M',
    '-payload_type 96', '-f rtp rtp://janus:5000?pkt_size=1200'])
    assert.ok(a.includes(s), s);
});
test('odd capture sizes rounded to even', () => {
  assert.ok(ffmpegArgs({ width: 391, height: 667, dpr: 1, host: 'h', port: 1 }).join(' ').includes('-video_size 392x668'));
});
```

- [ ] **Step 2: 실패하는 테스트 작성 (실제 크롬)** — `tabs.test.js` (startUrl = 픽스처 `page.html`, emit은 배열에 수집)

```js
test('starts with one tab and emits state', async () => {
  await waitFor(() => last('state')?.tabs.length === 1 && last('state').tabs[0].title === 'fixture');
});
test('newTab activates; concurrent + at 4 tabs yields exactly 5', async () => {
  await tabs.newTab(); await tabs.newTab(); await tabs.newTab();          // 4개
  await Promise.all([tabs.newTab(), tabs.newTab()]);
  assert.equal(tabs.state().tabs.length, 5);
  assert.ok(emitted.some(m => m.type === 'notice'));
});
test('window.open creates and activates a tab', async () => {
  // 픽스처의 #open 버튼: window.open(location.href + '?popup')
  await tabs.activePage().click('#open');
  await waitFor(() => tabs.state().tabs.some(t => t.url.endsWith('?popup') && t.id === tabs.state().activeId));
});
test('closing last tab opens start tab', async () => { /* 전부 close → tabs.length === 1, url === startUrl */ });
test('go and back', async () => { /* go(fixture+'?b') → url endsWith '?b'; back() → endsWith 'page.html' */ });
test('page renders in top-left WxH*dpr region of the screen', async () => {
  // dpr=2로 실행한 크롬, setViewport(300, 400), 픽스처 ?red(배경 #f00)
  // ffmpeg -f x11grab -video_size 2000x2000 -i :99 -frames:v 1 -vf crop=1:1:X:Y -f rawvideo -pix_fmt rgb24 -
  assert.ok(isRed(await pixel(596, 796)));   // 영역 안
  assert.ok(!isRed(await pixel(610, 10)));   // 영역 밖
});
```

- [ ] **Step 3: 실패 확인** — Run: `docker compose --profile image build browser-image && docker run --rm --entrypoint npm cobrowse-browser test` / Expected: FAIL (모듈 없음). 순수 함수 테스트는 호스트에서도 돌릴 수 있다: `cd browser && npm install && node --test test/url.test.js test/stream.test.js`.
- [ ] **Step 4: Interfaces대로 `url.js`, `stream.js`, `chrome.js`, `tabs.js`, `agent.js` 구현**
  - 화면 영역 테스트가 실패하면(override 뷰포트가 좌상단에 그려지지 않으면) 멈추고 원인을 기록한다. 대안: kiosk를 빼고 `--app` 창의 `--window-size`를 사용. 어느 쪽을 택했는지 커밋 메시지에 남긴다.
- [ ] **Step 5: 통과 확인** — Run: 위 docker 테스트 명령 / Expected: PASS
- [ ] **Step 6: Commit** — `git add -A && git commit -m "feat(browser): chrome, tabs, url bar, h264 stream"`

---

### Task 8: 공유 생명주기 + 시청 화면 + 탭 바/주소창 UI

**Files:**
- Modify: `server/rooms.js`, `server/index.js` (HTTP 3001 `/agent` WS → `rooms.onAgentMessage/Close`; 시작 시 `docker.removeAllBrowsers()`; Janus `connect`를 1초 간격으로 최대 30회 재시도 후 `ctrlHandle = attach()`; WS `maxPayload: 8 * 1024 * 1024`)
- Create: `web/cobrowse.js`
- Modify: `web/agent.html`, `web/customer.html`, `web/style.css`
- Test: `server/test/rooms.share.test.js`

**Interfaces:**
- Consumes: `Janus.message/attach/trickle/detach`, `mountpointBody` (Task 2), `createDocker` (Task 5), `FORWARD_TYPES` (Task 4), 메시지 프로토콜.
- 서버 동작(`rooms.js`):
  - `share-start` 조건: 고객 연결이 있고 `device`를 받았음 → 아니면 `share-error {reason:'no-customer'}`. 활성 공유가 3건이면 `busy`. 이미 공유 중이면 무시.
  - 시작 순서: 빈 포트 할당(5000–5099) → `janus.message(ctrlHandle, mountpointBody(port, port))` → `docker.createBrowser({sessionId: room, token: makeToken(), rtpPort: port, width: device.w, height: device.h, dpr: Math.min(device.dpr, 2), ua: device.ua})` → 15초 타이머 시작.
  - 에이전트 `hello`: token이 일치하는 공유가 없으면 conn을 close한다. `ready`가 오면 타이머를 해제하고, 연결된 각 클라이언트마다 `attach()` → `message(h, {request:'watch', id: port})` → `share-offer {jsep}`를 보낸다.
  - `share-answer` → `message(h, {request:'start'}, jsep)`. `share-ice` → `trickle(h, candidate)`.
  - `FORWARD_TYPES` 메시지는 `{...msg, from: role}`로 에이전트에 전달하고 `room.lastInputFrom = role`을 기록한다. 에이전트 이벤트는 두 클라이언트에 방송하고, `filechooser`만 `lastInputFrom`에게 보낸다.
  - 공유 중 고객 `device` → 에이전트에 `resize {w, h}`.
  - 공유 중 클라이언트가 유예 안에 재접속 → 이전 handle을 detach하고 새로 watch → `share-offer`, 에이전트에 `resync`.
  - 종료(`share-stop`, timeout, 고객/상담사 유예 만료, 에이전트 연결 끊김, Janus·Docker 오류): `share-stopped`(오류면 `share-error`)를 보내고, handle detach, `{request:'destroy', id: port, permanent: false}`, `removeContainer`, 포트 반납. 정리 단계의 각 오류는 로그만 남기고 계속 진행한다.
- 클라이언트(`web/cobrowse.js`): `initCobrowse({send, role, stage, toolbar}) -> {onMessage(msg)}`
  - `share-offer`를 받으면 **새** `RTCPeerConnection`(통화 pc와 별개)을 만들어 answer와 ICE를 보낸다. `<video autoplay playsinline muted>`를 쓴다. `share-stopped`/`share-error`면 pc를 닫고 공유 화면을 숨긴다(`share-error`는 토스트 표시).
  - `state` → 탭 바(탭별 파비콘 `origin + '/favicon.ico'`, 실패 시 숨김; 제목; X), `+`, 주소창(뒤로/앞으로/새로고침/URL input, 포커스 중이 아닐 때 활성 탭 URL로 갱신). 액션은 `tab`/`nav` 메시지로 보낸다.
  - 고객: 툴바 높이 `TOOLBAR_H`, stage에서 video를 `device.w × device.h` CSS 크기로 표시, 공유 중 상담사 얼굴은 PIP. 탭 행이 좁으면(탭 3개 이상) 탭 개수 버튼 → 탭 목록 오버레이.
  - 상담사: 폰 프레임 안에 툴바와 video를 비율 유지 축소. "화면 공유" 버튼은 `share-start`/`share-stop`을 토글한다.

- [ ] **Step 1: 실패하는 테스트 작성** — 가짜 `janus`(호출 기록, attach는 1,2,3… 반환, watch는 `{jsep:{type:'offer',sdp:'o'}}`), 가짜 `docker`, `makeToken = () => 'tok'`, mock timers

```js
test('share-start creates mountpoint and container with customer size', async () => {
  // agent+customer joined, customer device {w:390,h:668,dpr:3,ua:'UA'}
  await rooms.onClientMessage(a, { type: 'share-start' });
  assert.deepEqual(janus.calls[0], ['message', CTRL, mountpointBody(5000, 5000)]);
  assert.deepEqual(docker.created[0], { sessionId: 'r1', token: 'tok', rtpPort: 5000, width: 390, height: 668, dpr: 2, ua: 'UA' });
});
test('share-start without customer device -> share-error no-customer', ...);
test('hello with wrong token closes agent conn', ...);           // ag.closed === true
test('ready -> watch for both clients and share-offer to each', async () => {
  await rooms.onAgentMessage(ag, { type: 'hello', sessionId: 'r1', token: 'tok' });
  await rooms.onAgentMessage(ag, { type: 'ready' });
  assert.deepEqual(a.sent.at(-1), { type: 'share-offer', jsep: { type: 'offer', sdp: 'o' } });
  assert.deepEqual(c.sent.at(-1), { type: 'share-offer', jsep: { type: 'offer', sdp: 'o' } });
});
test('share-answer starts the handle', ...);                   // ['message', h, {request:'start'}, jsep]
test('no ready within 15s -> cleanup and share-error timeout', async () => {
  await rooms.onClientMessage(a, { type: 'share-start' });
  mock.timers.tick(15_000); await flush();
  assert.deepEqual(docker.removed, ['c1']);
  assert.ok(janus.calls.some(([, , b]) => b?.request === 'destroy' && b.id === 5000));
  assert.deepEqual(a.sent.at(-1), { type: 'share-error', reason: 'timeout' });
});
test('4th concurrent share -> busy', ...);
test('share-stop cleans up and frees the port', async () => { /* stop → share-stopped to both, detach ×2, destroy, removed; next share uses 5000 */ });
test('forwarded input reaches agent with from; filechooser only to last sender', async () => {
  await rooms.onClientMessage(c, { type: 'touch', phase: 'start', points: [{ x: 0.5, y: 0.5, id: 0 }] });
  assert.deepEqual(ag.sent.at(-1), { type: 'touch', phase: 'start', points: [{ x: 0.5, y: 0.5, id: 0 }], from: 'customer' });
  await rooms.onAgentMessage(ag, { type: 'filechooser', id: 'f1', multiple: false });
  assert.equal(c.sent.at(-1).type, 'filechooser');
  assert.notEqual(a.sent.at(-1).type, 'filechooser');
});
test('customer reconnect during share -> new offer and resync', ...);
test('customer device during share -> resize to agent', ...);
test('customer grace expiry during share -> share stopped', ...);
```

- [ ] **Step 2: 실패 확인** — Run: `cd server && npm test` / Expected: FAIL
- [ ] **Step 3: `rooms.js` 공유 로직 구현, `index.js` 배선**
- [ ] **Step 4: 통과 확인** — Run: `cd server && npm test` / Expected: PASS
- [ ] **Step 5: `web/cobrowse.js`와 페이지 레이아웃 구현**
- [ ] **Step 6: 수동 확인** — `docker compose --profile image build browser-image && docker compose up -d --build server`. PC 상담사 + 폰 고객으로 공유 시작 / Expected: 5초 안에 두 화면에 모바일 구글 표시. 탭 추가·닫기·전환과 주소창 이동이 양쪽에 동일하게 보인다. 공유를 시작/종료하는 동안 통화 영상·음성이 끊기지 않는다(3회 반복). 종료 후 `docker ps --filter label=cobrowse=1`이 비어 있다.
- [ ] **Step 7: Commit** — `git add -A && git commit -m "feat: share lifecycle, viewer, tab bar and url bar"`

---

### Task 9: 입력 — 터치, 마우스, 휠, 특수키

**Files:**
- Create: `browser/input.js`, `web/input.js`
- Modify: `browser/agent.js` (`touch`/`wheel`/`key` 라우팅), `web/lib.js`, `web/cobrowse.js` (video 위 입력 오버레이 장착), `browser/test/fixtures/page.html` (#btn 클릭 카운터, 긴 본문, form#f + input#q, onsubmit에서 `window.submitted = true`)
- Test: `browser/test/input.test.js`, `web/test/lib.test.js`

**Interfaces:**
- Consumes: `tabs.activeCdp()`, `tabs.state()`, 현재 뷰포트 `{width, height}` (Task 7)
- Produces:
  - `browser/input.js`: `handleInput(cdp, msg, viewport: {width, height}): Promise<void>`
    - `touch` → `Input.dispatchTouchEvent({type: {start:'touchStart', move:'touchMove', end:'touchEnd', cancel:'touchCancel'}[phase], touchPoints: points.map(p => ({x: p.x*width, y: p.y*height, id: p.id}))})`. `end`의 points는 남은 손가락들이다.
    - `wheel` → `Input.dispatchMouseEvent({type:'mouseWheel', x, y, deltaX: 0, deltaY: dy})`
    - `key` → keyDown/keyUp. 키 테이블: Enter(13, code Enter, text `'\r'`), Tab 9, Escape 27, ArrowLeft 37, ArrowUp 38, ArrowRight 39, ArrowDown 40.
  - `web/lib.js`: `normalizePoint(clientX, clientY, rect) -> {x, y}` (0–1로 clamp)
  - `web/input.js`: `initInput({send, overlay, role}) -> {setEditables(items), onFocus(msg)}` (`setEditables`/`onFocus`는 Task 10에서 채움)
    - 고객: overlay의 touchstart/move/end/cancel에서 `preventDefault`(passive: false) → `touch {phase, points: e.touches 정규화, id = identifier % 10}`
    - 상담사: pointerdown/move(눌린 동안)/up → `touch` id 0, `wheel` → `wheel {dy: e.deltaY}`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// web/test/lib.test.js
test('normalizePoint clamps to 0..1', () => {
  const rect = { left: 10, top: 20, width: 200, height: 400 };
  assert.deepEqual(normalizePoint(110, 220, rect), { x: 0.5, y: 0.5 });
  assert.deepEqual(normalizePoint(0, 1000, rect), { x: 0, y: 1 });
});
// browser/test/input.test.js
test('tap clicks a button', async () => {
  const p = await centerOf('#btn');                // 0–1 정규화
  await handleInput(cdp, { type: 'touch', phase: 'start', points: [{ ...p, id: 0 }] }, vp);
  await handleInput(cdp, { type: 'touch', phase: 'end', points: [] }, vp);
  await waitFor(async () => (await page.evaluate('window.clicks')) === 1);
});
test('wheel scrolls', async () => { /* wheel dy 600 → scrollY > 0 */ });
test('Enter submits focused form', async () => { /* #q 탭 → key Enter → window.submitted === true */ });
```

- [ ] **Step 2: 실패 확인** — Run: `cd web && npm test`; `docker compose --profile image build browser-image && docker run --rm --entrypoint npm cobrowse-browser test` / Expected: FAIL
- [ ] **Step 3: `browser/input.js`, `web/lib.js normalizePoint`, `web/input.js` 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 / Expected: PASS
- [ ] **Step 5: 수동 확인** — 폰에서 구글 결과 스크롤, 링크 탭, 핀치 줌. PC에서 클릭과 휠 / Expected: 양쪽 다 동작하고, 탭 후 화면 반응이 체감 300ms 이내.
- [ ] **Step 6: Commit** — `git add -A && git commit -m "feat: touch, mouse, wheel, key input"`

---

### Task 10: 키보드와 한글 입력

**Files:**
- Create: `browser/inject.js`
- Modify: `browser/tabs.js` (등록 시 `exposeFunction('__cbEmit', json => onPageEvent(tabId, JSON.parse(json)))` + `evaluateOnNewDocument(INJECT_SRC)`. 활성 탭 이벤트만 emit), `browser/input.js` (`text`), `browser/agent.js` (`text` 라우팅, `resync`에서 `__cbRescan()` 호출), `web/input.js`, `web/lib.js`, `browser/test/fixtures/page.html` (input#name, input#pw[type=password][value=secret], textarea#ta, div#ce[contenteditable], input에 'input' 이벤트 카운터)
- Test: `browser/test/keyboard.test.js`, `web/test/lib.test.js`

**Interfaces:**
- Produces:
  - `browser/inject.js`: `export const INJECT_SRC: string`. 주입 코드는 `window.top !== window`이면 아무것도 하지 않는다. 노출하는 것:
    - 편집 가능 요소 스캔: `input`(type ∈ text, search, email, url, tel, password, number), `textarea`, `[contenteditable]:not([contenteditable=false])`. 보이는 것만, 최대 50개. rect를 `innerWidth`/`innerHeight` 기준 0–1로 정규화. value는 1000자로 자르고 password는 `''`. 변경이 있을 때만 `editables` emit. 트리거: scroll, resize, `MutationObserver`. 200ms throttle.
    - `focusin`/`focusout` → `focus {editable, inputType, value (password는 ''), selStart, selEnd}`
    - `window.__cbSetValue(value, selStart, selEnd)` — `document.activeElement`가 input/textarea면 프로토타입의 native value setter로 값을 넣고, contenteditable이면 `textContent`. 그다음 `new InputEvent('input', {bubbles: true})`를 dispatch하고 `setSelectionRange`.
    - `window.__cbRescan()` — editables 즉시 재전송.
  - `browser/input.js`: `text` → `cdp.send('Runtime.evaluate', {expression: '__cbSetValue(' + JSON.stringify(value) + ',' + selStart + ',' + selEnd + ')'})`
  - `web/lib.js`: `hitEditable(items, x, y) -> item|null`, `shouldResendDevice(prev, next) -> boolean` (`prev == null || prev.w !== next.w`)
  - `web/input.js`의 숨은 `<input>` 동작:
    - opacity 0, font-size 16px(iOS 확대 방지), `caret-color: transparent`, 원격 요소의 rect 위치로 이동.
    - 고객 탭(이동 10px 미만, 500ms 미만)의 touchend 핸들러 **안에서 동기적으로** `hitEditable` → 맞으면 `type`·`value`를 설정하고 `focus()`.
    - `input` 이벤트 → `text {value, selStart, selEnd}` (조합 중에도 전송). keydown Enter/Tab/Escape/화살표 → `key` (Enter·Tab은 `preventDefault`).
    - `onFocus`: `editable:false`면 blur. `editable:true`인데 로컬 포커스가 아니면 고객은 "키보드 열기" 버튼(탭하면 focus), 상담사는 바로 focus. 조합 중(compositionstart~end)이 아니면 value를 동기화.
    - 고객 페이지의 `resize`/`orientationchange`에서는 `shouldResendDevice`가 true일 때만 `device`를 전송한다.

- [ ] **Step 1: 실패하는 테스트 작성**

```js
// web/test/lib.test.js
test('hitEditable', () => {
  const items = [{ x: 0.1, y: 0.1, w: 0.8, h: 0.05, inputType: 'search', value: '' }];
  assert.equal(hitEditable(items, 0.5, 0.12), items[0]);
  assert.equal(hitEditable(items, 0.5, 0.5), null);
});
test('keyboard (height-only change) does not resend device', () => {
  assert.equal(shouldResendDevice({ w: 390, h: 756 }, { w: 390, h: 400 }), false);
  assert.equal(shouldResendDevice({ w: 390, h: 756 }, { w: 756, h: 302 }), true);
  assert.equal(shouldResendDevice(null, { w: 390, h: 756 }), true);
});
// browser/test/keyboard.test.js
test('editables reported normalized; password value hidden', async () => {
  await waitFor(() => last('editables')?.items.length >= 4);
  const pw = last('editables').items.find(i => i.inputType === 'password');
  assert.equal(pw.value, '');
  for (const i of last('editables').items) assert.ok(i.x >= 0 && i.x + i.w <= 1.0001);
});
test('tap on input emits focus editable', async () => { /* #name 탭 → focus {editable:true, inputType:'text'} */ });
test('text sets value, fires input event, sets selection', async () => {
  await handleInput(cdp, { type: 'text', value: '보험 상품', selStart: 5, selEnd: 5 }, vp);
  assert.equal(await page.$eval('#name', e => e.value), '보험 상품');
  assert.ok(await page.evaluate('window.inputEvents') >= 1);
  assert.equal(await page.$eval('#name', e => e.selectionStart), 5);
});
test('text works in contenteditable', async () => { /* #ce 포커스 → text '안녕' → textContent === '안녕' */ });
```

- [ ] **Step 2: 실패 확인** — Run: `cd web && npm test`; 브라우저 이미지 빌드 후 `docker run --rm --entrypoint npm cobrowse-browser test` / Expected: FAIL
- [ ] **Step 3: `inject.js`, 등록 훅, `text` 처리, `lib.js`, `web/input.js` 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 / Expected: PASS
- [ ] **Step 5: 수동 확인 (iPhone Safari, Android 크롬 각각)** — 구글 검색창 탭 / Expected: 키보드가 바로 올라온다. "보험 상품" 입력 → 조합 중 글자가 상담사 화면에도 실시간으로 보인다 → Enter → 검색 결과. PC 상담사가 한글로 입력해도 동작한다. 키보드가 올라와도 원격 화면 크기는 그대로다.
- [ ] **Step 6: Commit** — `git add -A && git commit -m "feat: mobile keyboard and korean ime via hidden input"`

---

### Task 11: 브라우저 네이티브 UI — 대화상자, 선택 시트, 파일 선택, 권한

**Files:**
- Create: `browser/natives.js`
- Modify: `browser/inject.js` (선택형 가로채기, `__cbPick`), `browser/tabs.js` (등록 시 natives 연결), `browser/agent.js` (`dialog-reply`, `pick-reply`, `file-reply` 라우팅), `web/cobrowse.js` (모달·시트), `browser/test/fixtures/page.html` (#alert, #confirm, #prompt 버튼은 결과를 `window.r`에 저장. select#s(옵션 a,b,c), input#d[type=date], input#f[type=file], #geo 버튼은 결과 코드를 `window.geo`에 저장)
- Test: `browser/test/natives.test.js`

**Interfaces:**
- Consumes: `tabs.onPageRegistered`, `tabs.activate` (Task 7)
- Produces:
  - `browser/natives.js`: `createNatives({emit, activate, uploadDir = '/tmp/uploads'}) -> {attach(page, cdp, tabId), dialogReply(msg), pickReply(msg), fileReply(msg)}`
    - 대화상자: `page.on('dialog')` → id `'d'+n`, 백그라운드 탭이면 먼저 `activate(tabId)` → `dialog` emit. reply가 오면 `accept(text)`/`dismiss()`, 맵에서 제거, `dialog-close` emit. **모르는 id나 이미 처리된 id는 조용히 무시**한다.
    - 선택형: inject가 capture 단계의 `touchstart`/`mousedown`에서 `select`와 `input[type=date|time|datetime-local|month|week|color]`를 만나면 `preventDefault`하고 `pick`(id `'p'+n`, 요소는 주입 측 Map에 보관) → `__cbEmit`. `pickReply` → `Runtime.evaluate('__cbPick(id, value)')`가 값을 설정하고 `input`·`change`를 dispatch한 뒤 `pick-close`를 emit.
    - 파일: `cdp.send('Page.setInterceptFileChooserDialog', {enabled: true})`, `Page.fileChooserOpened` → id `'f'+n` → `filechooser {id, multiple: mode === 'selectMultiple'}`. `fileReply`: files가 비어 있으면 아무것도 안 한다. 아니면 `uploadDir/<id>/<path.basename(name)>`에 base64를 디코드해 쓰고 `DOM.setFileInputFiles({files, backendNodeId})`.
  - `web/cobrowse.js`: 모든 네이티브 UI를 탭 한 번이 필요한 HTML 모달/시트로 표시한다(비동기 메시지라 iOS는 네이티브 피커를 코드로 열 수 없음).
    - `dialog`: 메시지, prompt 입력란, 확인/취소. `dialog-close`면 닫는다.
    - `pick` select: 옵션 목록 시트(multiple이면 체크 + 확인). 날짜/색상: 같은 type의 네이티브 input + 확인/취소. `pick-close`면 닫는다.
    - `filechooser`: "파일 선택"(`<input type=file>`) + 취소 → FileReader base64 → `file-reply`.

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test('alert -> dialog, reply -> dialog-close; duplicate reply ignored', async () => {
  tap('#alert');
  const d = await waitFor(() => last('dialog'));
  assert.equal(d.kind, 'alert');
  await natives.dialogReply({ id: d.id, accept: true });
  await natives.dialogReply({ id: d.id, accept: true });       // throw 없음
  assert.equal(emitted.filter(m => m.type === 'dialog-close' && m.id === d.id).length, 1);
});
test('confirm dismiss -> page gets false; prompt text -> page gets text', ...);   // window.r === false, window.r === '홍길동'
test('dialog in background tab activates that tab first', ...);    // 1번 탭에서 setTimeout(alert) 예약 → 2번 탭 활성 → dialog 시점 activeId === 1번
test('select tap -> pick with options; pick-reply sets value and fires change', async () => {
  tap('#s');
  const p = await waitFor(() => last('pick'));
  assert.deepEqual(p.options.map(o => o.value), ['a', 'b', 'c']);
  await natives.pickReply({ id: p.id, value: 'b' });
  assert.equal(await page.$eval('#s', e => e.value), 'b');
  assert.equal(await page.evaluate('window.changed'), true);
});
test('date input -> pick kind date', ...);                          // pickReply '2026-12-10' → value 일치
test('file input -> filechooser; file-reply sets the file', async () => {
  tap('#f');
  const f = await waitFor(() => last('filechooser'));
  await natives.fileReply({ id: f.id, files: [{ name: '../../a.txt', data: Buffer.from('hello').toString('base64') }] });
  assert.deepEqual(await page.$eval('#f', e => [e.files[0].name, e.files[0].size]), ['a.txt', 5]);
});
test('geolocation denied without prompt', async () => {
  tap('#geo');
  await waitFor(async () => (await page.evaluate('window.geo')) === 1, 2000);   // PERMISSION_DENIED
});
```

- [ ] **Step 2: 실패 확인** — 브라우저 이미지 빌드 후 `docker run --rm --entrypoint npm cobrowse-browser test` / Expected: FAIL
- [ ] **Step 3: `natives.js`, inject 확장, 라우팅, 클라이언트 모달·시트 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 / Expected: PASS
- [ ] **Step 5: 수동 확인** — 내부 HTTP 서버(3001)에 `/fixture.html` 한 경로만 정적 서빙(`browser/test/fixtures/page.html` 내용)하도록 `server/index.js`에 추가하고, 주소창에 `http://server:3001/fixture.html` 입력. 폰과 PC에서 alert/confirm/prompt 모달, select 시트, 날짜 시트, 파일 선택 확인. 주소창에 `javascript:alert(1)`를 넣으면 구글 검색이 된다. 구글 이미지 검색의 이미지 업로드로 파일 선택도 확인 / Expected: 두 화면에 같은 모달이 뜨고, 한쪽이 응답하면 양쪽 다 닫힌다.
- [ ] **Step 6: Commit** — `git add -A && git commit -m "feat: dialogs, select/date sheets, file chooser, permission deny"`

---

### Task 12: 화면 회전, spike 제거, 인수 확인

**Files:**
- Modify: `browser/tabs.js` (`setViewport`가 모든 탭에 metrics 재적용), `browser/agent.js` (`resize` → `setViewport` + `stream.restart`), `web/customer.html`/`web/cobrowse.js` (회전 시 stage와 video 크기 갱신), `README.md`
- Delete: `web/spike.html`, `server/index.js`의 spike 라우트, `janus/janus.plugin.streaming.jcfg`의 spike mountpoint
- Test: `browser/test/tabs.test.js`에 추가

**Interfaces:**
- Consumes: 프로토콜의 `resize {w, h}`, `startStream().restart` (Task 7), `shouldResendDevice` (Task 10)

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test('setViewport applies to all tabs', async () => {
  await tabs.newTab();
  await tabs.setViewport(700, 300);
  for (const p of await browser.pages()) assert.equal(await p.evaluate('innerWidth'), 700);
});
```

- [ ] **Step 2: 실패 확인 → 구현 → 통과 확인** — Run: 브라우저 이미지 빌드 후 `docker run --rm --entrypoint npm cobrowse-browser test` / Expected: 구현 전 FAIL, 구현 후 PASS
- [ ] **Step 3: spike 코드 삭제 후 전체 테스트** — Run: `cd server && npm test && cd ../web && npm test`, 브라우저 테스트 / Expected: 전부 PASS. `grep -r spike server web janus`의 결과가 비어 있다.
- [ ] **Step 4: 인수 확인 (spec §7 체크리스트)** — `docker compose --profile image build browser-image && docker compose up -d --build`. PC 크롬(상담사) + iPhone Safari + Android 크롬(고객, 각각 한 번씩), 같은 Wi-Fi:
  - 공유 시작 5초 안에 두 화면에 표시
  - 공유 시작/종료 3회 반복 동안 통화 끊김 없음
  - 탭 후 화면 반응 체감 300ms 이내
  - 구글 검색창 탭 → 키보드 → 한글 검색 → 결과
  - alert/confirm, select, 새 창 → 새 탭, 탭 추가/닫기/전환, 주소창 이동이 양쪽에서 동일
  - 폰 회전 → 1초 내외 멈춘 뒤 가로 화면으로 다시 표시
  - 공유 종료 후 `docker ps --filter label=cobrowse=1` 비어 있음
  결과(통과/실패, 기기, 측정값)를 `README.md`의 "검증 결과" 절에 기록한다.
- [ ] **Step 5: Commit** — `git add -A && git commit -m "feat: rotation resize, remove spike, acceptance results"`
