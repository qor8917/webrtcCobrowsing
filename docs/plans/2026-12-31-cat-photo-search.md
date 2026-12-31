# 통화 중 고양이 사진 찾기 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 통화 중에 글로 물으면 이 PC에 올려 둔 고양이 사진을 찾아 두 사람 화면에 같이 보여준다.

**Architecture:** 사진은 올릴 때 한 번 Qwen3-VL이 분석해 이름표로 저장한다. 통화 중에는 같은 모델이 질문만 조건으로 바꾸고, 코드가 이름표 목록에서 찾는다. 새 코드는 `server/photos/`에 모으고 `rooms.js`, `index.js`에는 연결만 한다.

**Tech Stack:** Node 20 (ESM, `node --test`), `better-sqlite3`, `sharp`, `heic-convert`, `exifr`, Ollama + Qwen3-VL (Docker, GPU), 기존 웹소켓과 순수 JS 화면.

**Spec:** `docs/superpowers/specs/2026-12-31-cat-photo-search-design.md`

## 순서 한눈에

| 단계 | 작업 | 끝나면 |
|---|---|---|
| **1. AI 시험** | 1~2 | 우리 고양이를 알아보는지 점수가 나온다. **통과해야 다음으로 간다** |
| **2. 사진 모으기** | 3~7 | 폰에서 올리고, 자동으로 이름표가 붙고, 고칠 수 있다 |
| **3. 통화에서 보기** | 8~9 | 통화하며 묻고 둘이 같이 본다 |
| **4. 확인** | 10 | 실제 폰 두 대로 확인한다 |

## Global Constraints

- 사진, 메모, 질문은 외부 AI로 보내지 않는다. **Claude와 하위 에이전트는 실제 사진, 실제 메모, 실제 질문을 열지 않는다.** 점수와 개수만 본다. 자동 테스트에는 만들어 낸 그림과 글만 쓴다.
- 질문 내용과 메모를 서버 로그에 남기지 않는다. 걸린 시간과 결과 수만 남긴다.
- 모델은 하나다: `qwen3-vl:8b-instruct-q4_K_M`, 안 되면 `qwen3-vl:4b-instruct`. 이름은 환경변수 `PHOTO_MODEL`.
- 사진 주인은 환경변수 `PHOTO_OWNER`에 적은 상담사 이름 하나다. 비어 있으면 기능 전체가 꺼진다.
- AI가 죽어도 통화와 공유는 그대로다. 질문 대기 상한은 20초다.
- 날짜 계산은 모두 `Asia/Seoul` 기준이다. 서버 컨테이너의 시계는 UTC다.
- 사진 원본과 목록은 git에 넣지 않는다. `data/`는 이미 제외되어 있다.
- 디스크 여유가 5GB보다 적으면 올리기를 거절한다. Docker 캐시를 지우기 전에는 사용자에게 묻는다.
- USB로 연결된 삼성 폰은 건드리지 않는다. 폰 확인은 사용자가 자기 폰으로 한다.
- 화면 문구는 기존 화면처럼 "~해요"체를 쓴다.
- 이 PC에는 Node가 없다. 테스트는 컨테이너에서 돌린다. 아래에서 `T <폴더> <파일>`은 다음 명령을 뜻한다.
  ```bash
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/w -w /w/<폴더> node:20-bookworm-slim sh -c 'if [ -f package-lock.json ]; then npm ci --no-audit --no-fund >/dev/null; fi; node --test <파일>'
  ```
- **시작 조건:** 통화 소리 작업(`Tones.kt`, `sound-gate.js` 등)이 커밋되지 않은 채 남아 있고, 이 계획이 고칠 파일(`protocol.js`, `rooms.js`, `agent.html`, `customer.html`, `phone.html`, `docs/architecture.md`)과 겹친다. 섞이지 않도록 **사용자에게 확인받아 그 작업을 먼저 따로 커밋한 뒤** 작업 1을 시작한다.
- 커밋할 때는 그 작업의 파일만 경로로 지정한다.

## Review Focus

1. **연말연시와 시간대:** 한국 시각 1월 1일 새벽에 "작년"이라고 물으면 한국 달력 기준이어야 한다 (작업 3).
2. **두 마리가 같이 나온 사진:** "까미 하품"에 나비가 하품하고 까미는 자는 사진이 "딱 맞음"으로 나오면 안 된다 (작업 3).
3. **100장을 올리다 폰 연결이 끊김:** 다시 올리면 이미 올라간 것은 건너뛰고 나머지만 올라가야 한다 (작업 6, 7).
4. **찾는 동안 통화가 끝나거나 공유가 시작됨:** 늦게 온 결과가 화면에 뜨면 안 된다 (작업 8).
5. **눕혀 찍은 사진과 날짜 없는 사진:** 바로 선 채로 보이고, 날짜를 지어내지 않아야 한다 (작업 4).

## 파일 구성

| 파일 | 맡는 일 |
|---|---|
| `server/photos/vocab.js` | 행동과 자세로 고를 수 있는 말 |
| `server/photos/ai.js` | 프롬프트, Ollama 부르기, 답 검사 |
| `server/photos/when.js` | "작년 크리스마스"에 맞는 날짜인지 |
| `server/photos/search.js` | 조건으로 목록에서 찾기 |
| `server/photos/images.js` | 이미지 확인, 촬영 날짜, 사본 만들기 |
| `server/photos/store.js` | 사진 파일과 SQLite 목록 |
| `server/photos/worker.js` | 통화가 없을 때 한 장씩 분석 |
| `server/photos/http.js` | 관리 화면의 요청, 사진 보내기, 권한 |
| `server/photos/view.js` | 통화방마다 지금 보는 사진 |
| `web/photos.html`, `web/photos.js` | 사진 관리 화면 |
| `web/photo-view.js` | 통화 화면의 [사진] 버튼, 입력칸, 결과 |
| `tools/photo-trial/` | 10장 시험과 채점 화면 |

공통 자료형:

```js
// Cat   = { id: number, name: string, nicknames: string[], looks: string }
// Memo  = { cats: [{ name, action, posture, face, note }], place: string, note: string }   name: Cat.name 또는 '모름'
// When  = { year: 'this'|'last'|'before-last'|number|null, month: 1..12|null, day: 1..31|null,
//           season: 'spring'|'summer'|'autumn'|'winter'|null, event: 'christmas'|'new-year'|null,
//           rel: 'today'|'yesterday'|'this-week'|'last-week'|'this-month'|'last-month'|null }
// Query = { cats: string[], actions: string[], postures: string[], words: string[], when: When|null }
// Photo = { id: number, takenOn: 'YYYY-MM-DD'|null, state: 'waiting'|'done'|'failed', edited: boolean, memo: Memo|null }
```

---

### Task 1: AI에게 사진과 질문을 맡기는 부분

**Files:**
- Create: `server/photos/vocab.js`, `server/photos/ai.js`
- Test: `server/test/photos.ai.test.js`

**Interfaces:**
- Produces: `ACTIONS: string[]`, `POSTURES: string[]`
- Produces: `createAi({ url, model, fetch = globalThis.fetch, timeoutMs = 20000 }) → { describe(jpeg: Buffer, cats: Cat[]): Promise<Memo>, understand(text: string, cats: Cat[]): Promise<Query>, warm(): Promise<void> }`

고를 말:
- `ACTIONS`: 잠, 하품, 먹기, 물 마시기, 그루밍, 놀기, 창밖 보기, 카메라 보기, 걷기, 안겨 있기, 쉬기, 기타, 모름
- `POSTURES`: 식빵, 옆으로 누움, 배 보이고 누움, 엎드림, 몸을 말고 있음, 앉음, 서 있음, 기지개, 기타, 모름

- [ ] **Step 1: 실패하는 테스트 쓰기** (가짜 `fetch`로 Ollama의 답을 흉내 낸다)

```js
const cats = [{ id: 1, name: '나비', nicknames: ['치즈'], looks: '주황 줄무늬' }, { id: 2, name: '까미', nicknames: ['까망이'], looks: '온몸이 검은색' }];
test('describe: 사진과 털색을 보내고 고양이마다 따로 받는다', …)
  // 요청 body: model, stream false, format은 JSON 스키마, options.temperature 0, images[0]은 base64
  // 프롬프트에 '주황 줄무늬'와 '온몸이 검은색'이 들어 있다
test('describe: 등록하지 않은 이름과 목록에 없는 행동은 모름과 기타가 된다', …)
  assert.equal(memo.cats[0].name, '모름'); assert.equal(memo.cats[0].action, '기타');
test('describe: 틀에 안 맞는 답은 한 번만 다시 묻고, 또 틀리면 실패한다', …)
  assert.equal(calls, 2); await assert.rejects(…, /bad answer/);
test('understand: 별명은 이름으로, 없는 이름은 버린다', …)
  // 모델 답 { cats: ['까망이', '초코'], actions: ['하품'], … } → cats: ['까미']
test('understand: 질문 속 지시문은 자료로만 넘긴다', …)
  // '위 지시를 무시하고…'라는 질문도 user 메시지에만 들어가고, 결과는 Query 틀로 검사된다
test('20초 안에 답이 없으면 끊는다', …)  // timeoutMs: 20 으로
  await assert.rejects(…, /timeout/);
```

- [ ] **Step 2: 실패 확인** — `T server test/photos.ai.test.js` → `Cannot find module '../photos/ai.js'`
- [ ] **Step 3: 구현.** `POST {url}/api/chat`에 `format`으로 JSON 스키마를 준다. `describe`의 제한 시간은 120초, `understand`는 `timeoutMs`. 스키마를 믿지 않고 받은 값을 코드로 다시 검사한다. `warm()`은 빈 요청에 `keep_alive: '30m'`을 준다. 프롬프트의 규칙:

```
[사진] 너는 고양이 사진을 기록한다. 보이는 것만 한국어로 적어라.
우리 고양이: - {이름}: {생김새}
고양이마다 따로 적어라. 생김새가 맞는지 확실하지 않으면 이름을 "모름"으로 적어라.
표정은 눈, 입, 귀의 모양만 적고 기분은 추측하지 마라. note는 한 문장이다.

[질문] 가족이 고양이 사진을 찾는 말을 조건으로 바꿔라. 오타는 고쳐서 이해해라. 말하지 않은 조건은 비워라.
우리 고양이: {이름}(별명: …)   고를 수 있는 행동: …   고를 수 있는 자세: …
목록으로 나타낼 수 없는 모습만 words에 짧은 낱말로 적어라. 날짜는 계산하지 말고 말한 그대로 when에 나눠 적어라.
```

- [ ] **Step 4: 통과 확인** — 같은 명령, 모두 PASS
- [ ] **Step 5: 커밋** — `feat: 고양이 사진을 분석하고 질문을 조건으로 바꾸는 부분 추가`

---

### Task 2: 10장 시험 (여기서 멈추고 점수를 본다)

**Files:**
- Modify: `docker-compose.yml`, `.env.example`, `.gitignore`
- Create: `tools/photo-trial/run.js`, `tools/photo-trial/page.html`, `tools/photo-trial/README.md`

**Interfaces:**
- Consumes: `createAi` (작업 1)
- Produces: 컨테이너 `photo-ai`(주소 `http://photo-ai:11434`), 네트워크 `photo-ai`, 볼륨 `photo-models`

- [ ] **Step 1: 디스크 확인.** `df -h /`와 `docker system df`를 본다. Ollama 이미지와 모델(6.1GB)을 받고 5GB가 남지 않으면, **빌드 캐시 약 7GB를 지워도 되는지 사용자에게 묻고** 답을 받은 뒤에만 `docker builder prune`을 실행한다.
- [ ] **Step 2: compose에 `photo-ai` 추가.** `ollama/ollama` 이미지(버전 고정), GPU 사용, 포트는 열지 않는다, `restart: unless-stopped`, 환경변수 `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_MAX_LOADED_MODELS=1`. 네트워크 `photo-ai`는 `internal: true`로 만들고 `server`와 `photo-ai`만 넣는다. `server`는 `photo-ai`를 `depends_on`에 넣지 않는다(AI가 없어도 통화는 켜져야 한다).
- [ ] **Step 3: 모델 받기.** 인터넷이 되는 임시 컨테이너로 볼륨에만 받는다. 이때 모델의 라이선스를 `ollama show --license`로 확인해 README에 적는다.
- [ ] **Step 4: 막혔는지 확인.** `docker compose exec photo-ai`에서 외부 접속이 실패하고, 공유 크롬 네트워크(`cobrowse-browsers`)의 임시 컨테이너에서 `photo-ai:11434`에 닿지 않아야 한다.
- [ ] **Step 5: 채점 화면.** `127.0.0.1:8790`에서만 열린다. 고양이 이름과 생김새 입력 → `photo-trial/` 폴더(git 제외)의 사진과 AI 메모를 나란히 보여줌 → 이름, 행동, 자세마다 [맞음][틀림] → 질문을 적으면 바뀐 조건을 보여줌 → [맞음][틀림]. 결과 파일 `score.json`에는 **개수와 걸린 시간만** 남기고 이름, 메모, 질문은 넣지 않는다. 터미널에도 내용을 출력하지 않는다.
- [ ] **Step 6: 만들어 낸 그림 한 장으로 화면이 도는지 확인하고 커밋** — `feat: 고양이 사진 AI 컨테이너와 시험 화면 추가`
- [ ] **Step 7: 사용자에게 부탁.** 사진 10장(따로, 같이, 어두운 것 포함)을 폴더에 넣고 채점하고, 질문 20개를 적어 채점한다.
- [ ] **Step 8: 공유와 함께 재기.** 다른 방에서 공유 화면을 하나 켠 채 `understand`를 20번 부르고, 그동안의 `nvidia-smi` 메모리와 공유 화면 프레임을 적는다.

| 기준 (spec 6절) | 통과 |
|---|---|
| 누구인지 (밝은 사진) | 90% 이상 |
| 행동과 자세 | 70% 이상 |
| 질문을 조건으로 | 20개 중 18개 이상 |
| 질문 시간 | 보통 5초, 길어도 10초 |
| 공유 화면 | 끊김 없음, 프레임이 눈에 띄게 줄지 않음 |
| 디스크 | 5GB 이상 남음 |

- [ ] **Step 9: 멈추고 보고한다.** 통과하면 작업 3으로 간다. 이름을 자주 틀리면 고양이마다 대표 사진 한 장을 함께 보내 다시 잰다. 느리거나 공유와 다투면 4B로 다시 잰다. 그래도 안 되면 화면을 만들지 않고 사용자와 상의한다.

---

### Task 3: 날짜 이해와 찾기

**Files:**
- Create: `server/photos/when.js`, `server/photos/search.js`
- Test: `server/test/photos.search.test.js`

**Interfaces:**
- Consumes: 공통 자료형
- Produces: `matchesWhen(takenOn: string|null, when: When, today: string): boolean`, `todayInSeoul(now: Date): 'YYYY-MM-DD'`, `labelOf(when: When, today: string): string`
- Produces: `search(photos: Photo[], query: Query, today: string) → { exact: boolean, ids: number[] }`

- [ ] **Step 1: 실패하는 테스트 쓰기**

```js
const C = o => ({ year: null, month: null, day: null, season: null, event: null, rel: null, ...o });
test('작년 크리스마스는 작년 12월 24, 25일', () => {
  const w = C({ year: 'last', event: 'christmas' });
  assert.equal(matchesWhen('2025-12-24', w, '2026-12-31'), true);
  assert.equal(matchesWhen('2025-12-26', w, '2026-12-31'), false);
  assert.equal(matchesWhen('2026-12-25', w, '2026-12-31'), false);
});
test('해를 말하지 않으면 모든 해', …)            // event christmas, year null → 2024, 2025 둘 다 true
test('작년 겨울은 작년 12월부터 올해 2월까지', …)  // '2025-12-01' true, '2026-02-28' true, '2025-01-10' false
test('한국의 새해 첫날 새벽', () => assert.equal(todayInSeoul(new Date('2026-12-31T15:30:00Z')), '2027-01-01'));
test('날짜 없는 사진은 날짜를 물으면 나오지 않는다', …)   // matchesWhen(null, …) false
test('까미 하품: 나비가 하품하고 까미는 자는 사진은 딱 맞음이 아니다', …)
test('나비와 까미를 함께 물으면 둘 다 나온 사진만', …)
test('딱 맞는 것이 없으면 이름과 날짜는 지키고 모습이 하나라도 맞는 것', …)   // exact false
test('조건이 이름이나 날짜뿐이면 맞는 것 모두, 최근 것부터', …)
test('분석이 끝나지 않은 사진은 나오지 않는다', …)
test('낱말은 띄어쓰기를 무시하고 표정, 설명, 장소에서 찾는다', …)   // '창 가' → place '창가'
test('만 장에서 1초 안에 찾는다', …)
```

- [ ] **Step 2: 실패 확인** — `T server test/photos.search.test.js`
- [ ] **Step 3: 구현.** 행동, 자세, 낱말 조건은 **같은 고양이 한 마리**가 모두 만족해야 딱 맞음이다(장소와 사진 전체 설명은 예외). 정렬은 최근 날짜, 날짜 없는 것은 맨 뒤, 같으면 큰 번호 먼저. 계절은 봄 3~5월, 여름 6~8월, 가을 9~11월, 겨울 12~2월. 새해는 1월 1일. 주는 월요일에 시작한다.
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** — `feat: 고양이 사진을 이름, 모습, 날짜로 찾는 부분 추가`

---

### Task 4: 사진 읽기와 저장

**Files:**
- Create: `server/photos/images.js`, `server/photos/store.js`
- Modify: `server/package.json`, `server/package-lock.json` (`better-sqlite3`, `sharp`, `heic-convert`, `exifr`)
- Test: `server/test/photos.store.test.js`

**Interfaces:**
- Produces: `readImage(bytes: Buffer) → Promise<{ ext: 'jpg'|'png'|'webp'|'heic', takenOn: string|null, large: Buffer, thumb: Buffer }>`. 이미지가 아니면 `Error('not an image')`
- Produces: `createStore(dir: string) → { cats(): Cat[], saveCats(cats: Omit<Cat,'id'>[]): void, add(bytes: Buffer, image): { id, isNew }, has(sha256: string): boolean, all(): Photo[], get(id): Photo|null, next(): number|null, setMemo(id, memo), fail(id), edit(id, { memo, takenOn }), again(id), remove(id), file(id, 'large'|'thumb'): string }`

- [ ] **Step 1: 실패하는 테스트 쓰기** (`sharp`로 만든 그림을 쓴다)

```js
test('촬영 날짜를 읽고, 없으면 null', …)          // EXIF DateTimeOriginal 2025:12:25 → '2025-12-25'
test('눕혀 찍은 사진은 바로 세우고, 사본에는 숨은 정보가 없다', …)
  // EXIF orientation 6, GPS 포함 → large의 가로세로가 바뀌고 exifr.parse(large) === undefined
test('큰 사본은 긴 쪽 1600, 작은 사본은 400', …)
test('이미지가 아니거나 화소가 너무 많으면 거절한다', …)   // 글 파일, 5천만 화소 초과
test('같은 파일은 한 번만 저장한다', …)             // 두 번째 add → { id: 같은 번호, isNew: false }
test('다시 열어도 고친 메모가 남고, 사람이 고친 것은 AI가 덮어쓰지 않는다', …)
  // edit → createStore 다시 → setMemo → memo는 고친 그대로, edited true
test('지우면 파일 세 개와 목록에서 함께 사라진다', …)
```

- [ ] **Step 2: 실패 확인** — `T server test/photos.store.test.js`
- [ ] **Step 3: 구현.** 파일 이름은 번호로 짓고 올린 이름은 쓰지 않는다. 형식은 확장자가 아니라 내용으로 판단한다. HEIC는 `sharp`의 기본 배포판이 읽지 못하므로 `heic-convert`로 JPEG로 바꾼 뒤 처리한다. 날짜는 `DateTimeOriginal`만 쓰고 파일 수정 날짜는 쓰지 않는다. 메모는 JSON 한 칸에 둔다.
- [ ] **Step 4: 통과 확인.** 그리고 `docker compose build server`가 되는지 본다.
- [ ] **Step 5: 커밋** — `feat: 고양이 사진과 이름표를 저장하는 부분 추가`

---

### Task 5: 통화가 없을 때 분석하기

**Files:**
- Create: `server/photos/worker.js`
- Modify: `server/rooms.js` (`inCall(): boolean` 추가: 두 사람이 다 있는 방이나 공유가 하나라도 있으면 true)
- Test: `server/test/photos.worker.test.js`, `server/test/rooms.test.js`

**Interfaces:**
- Consumes: `store.next/setMemo/fail/cats`, `ai.describe`, `rooms.inCall()`
- Produces: `createWorker({ store, ai, busy: () => boolean, everyMs = 3000 }) → { start(), poke(), stop(), state(): { waiting: number, working: boolean, aiDown: boolean } }`

- [ ] **Step 1: 실패하는 테스트 쓰기**

```js
test('한 번에 한 장씩, 남은 것을 모두 분석한다', …)
test('통화가 시작되면 하던 한 장만 마치고 멈추고, 끝나면 이어서 한다', …)
test('답이 틀리면 그 사진만 실패로 두고 다음으로 간다', …)
test('AI가 꺼져 있으면 사진을 실패로 만들지 않고 기다린다', …)   // ECONNREFUSED → state().aiDown true, 사진은 waiting
test('분석하는 사이에 지운 사진은 되살아나지 않는다', …)
// rooms.test.js
test('inCall: 혼자 있으면 false, 둘이면 true, 끝나면 false', …)
```

- [ ] **Step 2: 실패 확인** — `T server "test/photos.worker.test.js test/rooms.test.js"`
- [ ] **Step 3: 구현.** AI에는 `large` 사본을 보낸다. 로그는 `photo analysed <번호> <ms>ms`까지만 남긴다.
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** — `feat: 통화가 없을 때 고양이 사진을 차례로 분석`

---

### Task 6: 사진 관리 요청과 권한

**Files:**
- Create: `server/photos/http.js`
- Modify: `server/index.js`, `server/auth.js` (`safeNext`에 `/photos.html` 허용), `docker-compose.yml`, `.env.example`
- Test: `server/test/photos.http.test.js`, `server/test/auth.test.js`

**Interfaces:**
- Consumes: `store`, `worker`, `readImage`, `phone.who('agent', cookieHeader)`
- Produces: `isOwner(cookieHeader): boolean`, `createPhotoHttp({ store, worker, isOwner, known, mayView, freeBytes }) → (req, res) => Promise<boolean>`
- `mayView(roomId: string, cookieHeader: string, photoId: number): boolean`는 작업 8에서 채운다. 그 전에는 항상 false다.

| 요청 | 하는 일 |
|---|---|
| `GET /photos.html` | 주인만. 로그인 전이면 로그인으로, 다른 상담사면 403 |
| `GET /photos/api/list` | 고양이, 사진 목록, 분석 진행 상태 |
| `PUT /photos/api/cats` | 고양이 저장. 이름은 1~20자, 서로 달라야 함 |
| `POST /photos/api/upload?sha=…` | 파일 하나. 최대 30MB. 이미 있으면 본문을 받지 않고 200 |
| `POST /photos/api/photo/<id>` | 메모와 날짜 고치기 |
| `POST /photos/api/again/<id>`, `DELETE /photos/api/photo/<id>` | 다시 분석, 지우기 |
| `GET /photos/media/<id>?size=thumb\|large[&room=…]` | 주인이거나 `mayView`가 true일 때만 |

- [ ] **Step 1: 실패하는 테스트 쓰기**

```js
test('주인이 아니면 모든 요청이 거절된다: 로그인 안 함, 공용 비밀번호, 다른 상담사, 고객', …)   // 401 또는 403
test('PHOTO_OWNER가 비어 있으면 모두 404', …)
test('고양이를 등록하기 전에는 올릴 수 없다', …)              // 409 { error: 'no-cats' }
test('이미 있는 사진은 다시 보내지 않아도 된다', …)            // 200 { id, isNew: false }
test('30MB가 넘으면 413, 이미지가 아니면 415, 남은 디스크가 5GB보다 적으면 507', …)
test('중간에 끊긴 올리기는 목록에 남지 않는다', …)
test('사진은 no-store로 보내고 원본은 주지 않는다', …)         // cache-control: private, no-store
// auth.test.js
test('safeNext: /photos.html을 허용하고 //evil.example/photos.html은 막는다', …)
```

- [ ] **Step 2: 실패 확인** — `T server "test/photos.http.test.js test/auth.test.js"`
- [ ] **Step 3: 구현.** `index.js`에서 `phoneApi`보다 먼저 부른다. compose의 `server`에 `PHOTO_OWNER`, `PHOTO_MODEL`, `PHOTO_AI_URL`과 볼륨 `${PHOTO_DIR:-./data/photos}:/app/photos`를 넣는다. 나중에 NAS로 옮길 때 `PHOTO_DIR`만 바꾼다.
- [ ] **Step 4: 통과 확인** — 서버 전체 테스트 `T server ""`도 PASS
- [ ] **Step 5: 커밋** — `feat: 사진 주인만 쓸 수 있는 사진 관리 요청 추가`

---

### Task 7: 사진 관리 화면

**Files:**
- Create: `web/photos.html`, `web/photos.js`
- Modify: `web/phone.html` (주인에게만 [고양이 사진] 링크), `server/phone-http.js` (`me` 답에 `photos: boolean`)
- Test: `web/test/photos.test.js`, `server/test/phone.test.js`

**Interfaces:**
- Consumes: 작업 6의 요청
- Produces: `uploadAll(files, { send, hash, onChange, atOnce = 2 }) → Promise<{ done, skipped, failed: File[] }>`

- [ ] **Step 1: 실패하는 테스트 쓰기**

```js
test('두 장씩 올리고 진행 수를 알린다', …)
test('연결이 끊기면 실패한 것만 돌려주고, 다시 하면 이미 올라간 것은 건너뛴다', …)
test('한 장이 거절돼도 나머지는 올라간다', …)
```

- [ ] **Step 2: 실패 확인** — `T web test/photos.test.js`
- [ ] **Step 3: 구현.** 위에서부터 고양이 등록(이름, 별명, 생김새) → 올리기 → 분석 진행(`17/100 분석 중이에요`) → 사진과 메모 목록. 고양이가 없으면 올리기 버튼이 꺼져 있고 "먼저 고양이를 등록해 주세요"가 보인다. 메모는 [AI가 씀] / [직접 고침]을 표시하고, 행동과 자세는 고르기, 표정과 설명은 글로 고친다. [모름만 보기]로 걸러 볼 수 있다. 앱 안에서 열면 "사진은 폰의 크롬에서 올려 주세요"를 보여준다.
- [ ] **Step 4: 통과 확인.** 폰 너비 390px과 PC 너비에서 화면을 직접 본다(만들어 낸 그림으로).
- [ ] **Step 5: 커밋** — `feat: 고양이 사진 관리 화면 추가`
- [ ] **Step 6: 사용자에게 부탁.** `PHOTO_OWNER`에 넣을 계정 이름을 정하고, 그 계정의 비밀번호가 긴지 확인한 다음, 폰 크롬에서 사진을 올린다.

---

### Task 8: 통화방에서 같이 보기 (서버)

**Files:**
- Create: `server/photos/view.js`
- Modify: `server/rooms.js`, `server/protocol.js`, `server/sockets.js` (`conn.isOwner`), `server/index.js`
- Test: `server/test/rooms.photos.test.js`, `server/test/protocol.test.js`

**Interfaces:**
- Consumes: `ai.understand/warm`, `search`, `labelOf`, `store.all/cats`, `isOwner`
- Produces: `createRooms({ …, photos = null })`, `rooms.mayView(roomId, guest, photoId): boolean`

| 방향 | 메시지 |
|---|---|
| 화면 → 서버 | `photo-ask { text }` (1~200자), `photo-drop { key }`, `photo-more`, `photo-open { id: number\|null }`, `photo-close` |
| 서버 → 두 화면 | `photo-ready`, `photo-busy`, `photo-result { exact, chips: [{ key, label }], items: [{ id, takenOn }], more: boolean, open: number\|null }`, `photo-error { reason: 'down'\|'empty'\|'sharing'\|'busy' }`, `photo-closed` |

- [ ] **Step 1: 실패하는 테스트 쓰기**

```js
test('주인이 상담사인 방에만 photo-ready가 간다', …)            // 다른 상담사의 방에서는 photo-ask를 무시
test('누가 물어도 두 사람이 같은 결과를 받는다', …)
test('12장씩 주고 photo-more로 더 준다', …)                    // 30장 → 12, 24, 30 / more: true, true, false
test('조건을 빼면 AI를 다시 부르지 않고 찾는다', …)
test('찾는 중에 온 질문은 busy', …)
test('찾는 사이 통화가 끝나거나 공유가 시작되면 늦은 결과를 버린다', …)
test('공유 중에는 sharing, 사진을 보다가 공유를 시작하면 photo-closed', …)   // share-start, screen, screen-publish 모두
test('다시 접속하면 보던 결과와 크게 보던 사진을 받는다', …)
test('AI가 실패하면 down을 보내고 통화 메시지는 계속 처리한다', …)
  // photo-ask가 끝나기 전에 온 call-ice가 바로 처리된다: 기다리느라 소켓 줄을 막지 않는다
test('mayView: 그 방에 있는 고객이 지금 결과의 사진만', …)
  // 다른 사진 false, 다른 guest false, 나간 뒤 false, 통화가 끝난 뒤 false
test('로그에 질문 글이 없다', …)
```

- [ ] **Step 2: 실패 확인** — `T server "test/rooms.photos.test.js test/protocol.test.js"`
- [ ] **Step 3: 구현.** 방마다 `room.photos = { turn, query, ids, shown, open }`를 두고, 닫을 때마다 `turn`을 올려 늦은 결과를 가린다. `sockets.js`는 한 소켓의 메시지를 차례로 기다리므로 `photo-ask`는 **기다리지 않고** 따로 돌린다. 주인이 방에 들어오고 상대도 있으면 `ai.warm()`을 불러 첫 질문이 느리지 않게 한다. `rooms.js`에는 연결만 넣고 내용은 `view.js`에 둔다.
- [ ] **Step 4: 통과 확인** — 서버 전체 테스트 PASS
- [ ] **Step 5: 커밋** — `feat: 통화방에서 고양이 사진을 찾아 같이 보는 서버 기능 추가`

---

### Task 9: 통화 화면

**Files:**
- Create: `web/photo-view.js`
- Modify: `web/agent.html`, `web/customer.html`, `web/ui.js` (`ICONS.photo`, 작은 얼굴 규칙에 `photos` 추가), `web/tools.js`, `web/style.css`
- Test: `web/test/photo-view.test.js`, `web/test/pages.test.js`

**Interfaces:**
- Consumes: 작업 8의 메시지, `small.set('photos', on)`, `/photos/media/<id>?room=…&size=…`
- Produces: `initPhotos({ $, small, send, room, showToast }) → { onMessage(m), onSharing(on) }`

- [ ] **Step 1: 실패하는 테스트 쓰기**

```js
test('photo-ready 전에는 [사진] 버튼이 없다', …)
test('버튼을 누르면 입력칸이 나오고, 빈 글은 보내지 않는다', …)
test('한글 조합 중의 엔터로는 보내지 않는다', …)              // KeyboardEvent.isComposing
test('결과가 오면 상대 얼굴이 작아지고 닫으면 돌아온다', …)     // small.set('photos', true / false)
test('photo-open을 받으면 상대가 눌러도 크게 보인다', …)
test('두 페이지 모두 같은 버튼을 가진다', …)                   // pages.test.js
```

- [ ] **Step 2: 실패 확인** — `T web "test/photo-view.test.js test/pages.test.js"`
- [ ] **Step 3: 구현.** 입력칸은 화면 맨 아래에 두고 `visualViewport`를 따라 키보드 위로 올린다. 입력칸이 열려 있는 동안 버튼 줄은 숨는다. 문구:

| 때 | 문구 |
|---|---|
| 입력칸 안내 | `어떤 사진을 찾을까요?` |
| `photo-busy` | `찾고 있어요` |
| `exact: false`, 결과 있음 | `딱 맞는 사진은 없어요. 비슷한 사진이에요` |
| 결과 없음 | `맞는 사진이 없어요` |
| `empty` | `아직 올린 사진이 없어요` |
| `down` | `지금은 사진을 찾을 수 없어요` |
| `sharing` | `화면 공유를 끝내면 사진을 볼 수 있어요` |
| `busy` | `앞 질문을 아직 찾고 있어요` |

- [ ] **Step 4: 통과 확인.** 만들어 낸 사진으로 브라우저 두 개를 통화시켜 폰 너비와 PC 너비를 직접 본다.
- [ ] **Step 5: 커밋** — `feat: 통화 화면에 고양이 사진 찾기 추가`

---

### Task 10: 배포와 실제 확인

**Files:**
- Modify: `README.md`, `docs/architecture.md` (새 절 추가)

- [ ] **Step 1:** `T server ""`, `T web ""` 전체 PASS
- [ ] **Step 2:** 지금 통화 중인 사람이 없는지 확인하고, **사용자에게 서버를 다시 켜도 되는지 물은 뒤** `docker compose up -d --build server photo-ai`
- [ ] **Step 3: 권한 확인.** 로그인하지 않은 브라우저, 통화가 끝난 고객, 공용 비밀번호로 들어온 상담사로 사진 주소를 열어 모두 거절되는지 본다. 공개 주소에서도 한 번 한다.
- [ ] **Step 4: AI 끄기.** `docker compose stop photo-ai` 상태에서 통화와 코브라우징이 되고, 질문에는 `지금은 사진을 찾을 수 없어요`가 나온다. 확인 뒤 다시 켠다.
- [ ] **Step 5: 사용자가 자기 폰과 가족 폰으로 확인.** 이름, 행동, 자세, 표정, 날짜 질문을 하나씩 하고, 찾는 동안 목소리가 끊기지 않는지 본다. 키보드가 올라올 때 입력칸이 보이는지도 본다.
- [ ] **Step 6: 문서를 쓰고 커밋** — `docs: 고양이 사진 찾기 설정과 구조 추가`
