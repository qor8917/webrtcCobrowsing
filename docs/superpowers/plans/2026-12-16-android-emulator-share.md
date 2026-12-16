# Android Emulator Share Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let `SHARE_TARGET=android|chrome` (default `android`) pick what a share shows; android runs in its own `cobrowse-android` container (emulator + scrcpy-server v3.1) whose Node agent packetizes scrcpy's H.264/Opus into RTP for the existing Janus mountpoint and turns client input into scrcpy control messages.

**Architecture:** The server stays one code path with per-target defaults (container spec, pool size, timeouts, max shares) and tells clients the target in `joined`. A new `android/` package (no shared files with `browser/`) holds pure modules (scrcpy framing/control, RTP, input mapping) plus a runtime agent that boots the emulator, joins the warm pool and runs scrcpy on `claim`.

**Tech Stack:** Node 20 ESM, `ws`, `node:dgram`, `node:net`, `node:test`; Android SDK emulator + `system-images;android-34;google_apis;x86_64`; scrcpy-server v3.1; Docker Engine API.

**Spec:** `docs/superpowers/specs/2026-12-16-android-emulator-share-design.md`

## Global Constraints

- `SHARE_TARGET` values: `android` (default) or `chrome`; anything else fails server start.
- Chrome mode behaves exactly as before (image `cobrowse-browser`, 2GB, 8 cores, pool 2, start 60s, share 15s, maxShares 3, maxAge 30min).
- Android defaults: image `cobrowse-android`, `/dev/kvm`, 3GiB, 4 cores, pool 1 (`POOL_SIZE` env still overrides), startTimeout 180s, shareTimeout 120s, maxShares 2, maxAge 4h.
- scrcpy-server pinned to v3.1; scrcpy opts: `tunnel_forward=false audio_codec=opus video_bit_rate=1500000 max_fps=30 capture_orientation=@0 video_codec_options=i-frame-interval:int=1 send_device_meta=false send_dummy_byte=false clipboard_autosync=false`.
- RTP: video PT 96 clock 90k, audio PT 111 clock 48k, max packet 1200 bytes, to `JANUS_HOST` at `rtpPort` / `audioPort` from `claim`.
- Android screen: s = min(1.5, 1080/short side, 2400/long side); size = CSS size × s rounded to a multiple of 8; density = round(160 × s).
- No file shared between `android/` and `browser/`.

## Review Focus

1. A viewer joining a static android screen must get a picture: keyframe on watcher `webrtcup` → `RESET_VIDEO` (Task 1 test, Task 4 route).
2. scrcpy data arrives split across TCP chunks at any byte: frame parser must reassemble (Task 3 test with 1-byte chunks).
3. Keyframe after SPS/PPS were sent once: config must be re-sent before every keyframe (Task 3 test).
4. Agent and customer touching at once must not share pointer ids (Task 3 test: agent id + 10).
5. Unknown/odd `SHARE_TARGET` (`Android`, empty) must fail loudly, not silently pick chrome (Task 1 test).

---

### Task 1: Server target config

**Files:**
- Create: `server/targets.js`
- Modify: `server/docker.js`, `server/index.js`, `server/rooms.js`
- Test: `server/test/targets.test.js`, `server/test/docker.test.js`, `server/test/rooms.test.js`, `server/test/rooms.share.test.js`

**Interfaces:**
- Produces: `TARGETS` (`{ android: {...}, chrome: {...} }`, each `{ image, memoryGiB, cpus, kvm, poolSize, startTimeoutMs, shareTimeoutMs, maxShares, maxAgeMs }`), `resolveTarget(value: string|undefined) -> 'android'|'chrome'` (throws on anything else; undefined → `'android'`), `containerSpec({ token, target })` (replaces `browserContainerSpec`), `createDocker({ api, target })`, `createRooms({ ..., target })` sends `joined.target` and sends `{ type: 'keyframe' }` to the share's agent conn when a watcher handle reports `webrtcup`.

- [ ] Step 1: tests — `resolveTarget(undefined) === 'android'`, `resolveTarget('chrome') === 'chrome'`, throws for `'Android'` and `''`; `containerSpec({token:'t', target:'android'})` has Image `cobrowse-android`, `HostConfig.Devices[0].PathOnHost === '/dev/kvm'`, Memory 3GiB, NanoCpus 4e9, label `cobrowse=1`; chrome spec unchanged from current test; rooms `joined` includes `target`; after `ready`, firing the watcher handle's janus listener with `{janus:'webrtcup'}` sends `{type:'keyframe'}` to the agent conn.
- [ ] Step 2: run `cd server && npm test` → new tests fail.
- [ ] Step 3: implement; `index.js` reads `resolveTarget(process.env.SHARE_TARGET)`, passes target defaults to pool (`size: Number(process.env.POOL_SIZE ?? t.poolSize)`, `startTimeoutMs`, `maxAgeMs`) and rooms (`shareTimeoutMs`, `maxShares`, `target`); logs the target at start.
- [ ] Step 4: `cd server && npm test` → all pass.
- [ ] Step 5: commit `feat(server): SHARE_TARGET picks the android or chrome container`.

### Task 2: Web follows the target

**Files:**
- Modify: `web/lib.js`, `web/customer.html`, `web/cobrowse.js`, `web/style.css`
- Test: `web/test/lib.test.js`

**Interfaces:**
- Consumes: `joined.target` (Task 1).
- Produces: `deviceInfo(win, uaData, toolbarH = TOOLBAR_H)`; class `cb-android` on the cobrowse box.

- [ ] Step 1: test — `deviceInfo({innerWidth:390, innerHeight:844, devicePixelRatio:3, navigator:{userAgent:'UA'}}, undefined, 0).h === 844`; existing test unchanged.
- [ ] Step 2: `cd web && npm test` → fails.
- [ ] Step 3: implement; customer.html sets its toolbar height from `joined.target` before `sendDevice`; cobrowse.js toggles `cb-android` on `joined`; CSS hides `.cb-android .cb-toolbar` and drops the 88px from both `.agent .cb-screen` height rules under `.cb-android`.
- [ ] Step 4: `cd web && npm test` → pass.
- [ ] Step 5: commit `feat(web): android shares have no browser toolbar`.

### Task 3: Android pure modules

**Files:**
- Create: `android/package.json` (`"type":"module"`, dep `ws`, `"test": "node --test"`), `android/scrcpy.js`, `android/rtp.js`, `android/input.js`
- Test: `android/test/scrcpy.test.js`, `android/test/rtp.test.js`, `android/test/input.test.js`

**Interfaces:**
- `scrcpy.js`: `createReader({ headerBytes, onHeader(buf), onPacket({ pts, config, key, data }) }) -> (chunk: Buffer) => void` (headerBytes 12 video / 4 audio; frame header = u64 ptsAndFlags (bit63 config, bit62 key) + u32 size); `msg.touch({ action, pointerId, x, y, w, h, pressure })`, `msg.key({ action, keycode, metastate })`, `msg.text(str)`, `msg.scroll({ x, y, w, h, hscroll, vscroll })`, `msg.resetVideo()` → Buffer, byte layout per spec 5.3; `ACTION = { DOWN: 0, UP: 1, MOVE: 2 }`.
- `rtp.js`: `createRtp({ pt, clock, ssrc, send(buf) })` with `.h264({ pts, config, key, data })` and `.opus({ pts, config, data })`. H.264: store config, prepend before each key frame, single NAL ≤ 1188 B else FU-A (indicator `(nal[0] & 0xe0) | 28`, header S/E | type), marker on the frame's last packet, ts = pts·clock/1e6 (+ random offset, mod 2^32), seq +1 per packet. Opus: skip config, one packet each.
- `input.js`: `screenSize(w, h) -> { width, height, density }` (spec formula); `createTouches(send)` → `(m: {phase, points, from}, size) => void` emitting `msg.touch` buffers (DOWN new ids, MOVE kept, UP gone; cancel = all UP; agent ids + 10; pressure 1 except UP 0); `mouseToTouch(m)` → touch message with one point id 0 (`up` → empty points); `keyMessages(m) -> Buffer[]`; `wheelMessage(m, size) -> Buffer` (vscroll = clamp(-dy/100, -1, 1)); `paceTouch` copied from `browser/input.js`.

- [ ] Step 1: tests — reader fed a two-frame stream one byte at a time yields the header once and both packets with correct pts/flags; `msg.touch` for DOWN id 3 at (10,20) in 584×1264 pressure 1 = 32 bytes `[2,0, 0..0,3, 0,0,0,10, 0,0,0,20, 0x02,0x48, 0x04,0xf0, 0xff,0xff, 0,0,0,0, 0,0,0,0]`; `msg.text('a')` = `[1,0,0,0,1,0x61]`; `msg.resetVideo()` = `[17]`; rtp: a 3000-byte NAL splits into 3 FU-A packets each ≤ 1200 B, first has S bit, last has E bit and marker; a key frame after a config emits SPS and PPS packets first with the frame's timestamp; a second key frame re-emits them; pts 1_000_000 → ts delta 90000 vs pts 0; opus config is dropped; `screenSize(390, 844)` = `{ width: 584, height: 1264, density: 240 }`; `screenSize(1600, 900)` long side ≤ 2400 and short ≤ 1080; touches: start [0] → DOWN 0, move [0,1] → MOVE 0 + DOWN 1, end [] → UP 0 + UP 1, agent id 0 → pointerId 10; key `a` → text, `Enter` → down+up keycode 66, `Control`+`c` → keycode 31 with ctrl meta, phase `up` of `a` → nothing.
- [ ] Step 2: `cd android && npm install && npm test` → fail.
- [ ] Step 3: implement.
- [ ] Step 4: `npm test` → pass.
- [ ] Step 5: commit `feat(android): scrcpy framing, RTP packetizer and input mapping`.

### Task 4: Android runtime agent and image

**Files:**
- Create: `android/emulator.js`, `android/agent.js`, `android/Dockerfile`, `android/.dockerignore`
- Modify: `docker-compose.yml`, `.env.example`, `README.md`, `docs/architecture.md`

**Interfaces:**
- Consumes: Task 3 modules; server messages `health`, `claim {w,h,rtpPort,audioPort}`, `resize {w,h}`, `keyframe`, `resync`, `touch`, `mouse`, `wheel`, `key`.
- Produces: agent messages `pool-ready {token}`, `health-ok`, `ready`.
- `emulator.js`: `boot()` (spawn emulator, wait `sys.boot_completed`, 3-button nav overlay, `svc power stayon true`, screen-off timeout max, `accelerometer_rotation 0`, push jar), `adb(...args)` (execFile, 5s timeout), `applySize({ width, height, density })`, `startScrcpy(port) -> { video, audio, control }` sockets accepted in that order on a TCP server after `adb reverse localabstract:scrcpy tcp:<port>`.

- [ ] Step 1: Dockerfile from the spike (node:20-bookworm-slim base, SDK, AVD `pixel_6` with `hw.keyboard=no`, scrcpy jar at `/scrcpy-server.jar`), `CMD ["node","agent.js"]`.
- [ ] Step 2: agent wiring: boot → WS → `pool-ready`; on `claim`: size, scrcpy, dgram to resolved `JANUS_HOST`, `ready`; `keyframe`/`resync` → `resetVideo` at most once per 500ms; scrcpy/emulator exit → `process.exit(1)`.
- [ ] Step 3: compose `android-image` service (profile `image`, build `./android`, image `cobrowse-android`) and `SHARE_TARGET=${SHARE_TARGET:-android}` on server; `.env.example` `SHARE_TARGET=android`; README build/run lines; architecture doc section for android mode.
- [ ] Step 4: verify: `docker compose --profile image build android-image`, `docker compose up -d --build`, open agent page + customer page, share → picture on both, swipe opens the app drawer, wheel scrolls, typed keys appear in a search box, `docker stats` memory of the android container noted in the architecture doc.
- [ ] Step 5: commit `feat(android): emulator share container`.
