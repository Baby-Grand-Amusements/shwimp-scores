# Shared Scoreboards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the public scoreboard service, browser library and components, then add them to Midnight Zoomies and Snow Taxi.

**Architecture:** A Cloudflare Worker with a D1 database checks and stores scores. A dependency-free browser library handles tickets, handles, local bests, retries and polling, and ships two web components. Board definitions live in one shared folder used by both.

**Tech Stack:** Plain JavaScript ES modules, `node --test`, esbuild, Miniflare (tests), Wrangler (migrations and local dev), Playwright (browser tests), OpenTofu with the Cloudflare v5 provider, `obscenity`.

**Spec:** `docs/superpowers/specs/2026-12-27-scoreboards-design.md`

## Global Constraints

- Node 22.19+, plain JavaScript, no TypeScript or framework, matching `shwimp.dev` and the games.
- The library has no runtime dependencies and is at most 12 KB gzipped, MIT.
- The plain-script build defines the global `ShwimpScores` and never contains `</script`, `@@word@@` or `__WORD__`.
- Library calls never throw or reject because of the network or server.
- A game with the service blocked plays exactly as it does today.
- Raw network addresses and player keys are never stored or logged. Keys travel only in the `Authorization: Player <key>` header.
- Handles are shown with `textContent`, never as HTML. All SQL values are bound parameters.
- Refused handle: "Try a different name." Service unreachable: "Scores are napping. Your best still counts here." Handle form note: "Everyone can see this. Don't use your full name."
- Production address: `https://scores.shwimp.dev`. No URL parameter may change it, because a crafted link could then collect player keys. Tests redirect requests in the browser instead.
- Never commit `.env`, OpenTofu state or `*.tfvars`.
- Nothing in this plan deploys, publishes or pushes. The owner does that.

## Review Focus

Likely ways this bites a real player that the spec only implies. Each has a test in the task named.

1. Typing "R", Space or Enter in the handle box restarts the game, losing the score (Tasks 7, 9, 10).
2. Double-clicking Save, or two tabs retrying the same saved run, posts twice or shows an error (Task 6).
3. A run starts before midnight UTC and ends after it. It counts for the new day (Task 3).
4. The device clock is wrong by days. Saved runs must not be thrown away early, so the server alone judges expiry (Task 6).
5. A player whose fake score was hidden later posts a real, lower one. The real one must appear (Task 3).

## Files

```
package.json  .gitignore  .env.example  LICENSE  README.md  .github/workflows/check.yml
boards/index.js  boards/midnight-zoomies.js  boards/shwimps-snow-taxi.js  boards/demo.js
shared/format.js                 number → text, used by library and tests
service/src/rules.js             periods, limits, time checks
service/src/handle.js            handle cleaning and profanity
service/src/identity.js          key hash, connection hash, ticket signing
service/src/store.js             every SQL statement
service/src/app.js               routes, CORS, rate limits, caching
service/src/worker.js            production entry: fetch + scheduled
service/migrations/0001_start.sql
service/wrangler.jsonc           local dev and migrations only
sdk/src/{index,client,storage,api,watch}.js
sdk/src/{board-element,entry-element,styles}.js
demo/index.html
infra/{main,variables,outputs}.tf  infra/README.md
scripts/{build,ops,mod,dev}.mjs
test/                            one file per module, plus test/browser/
```

---

### Task 1: Boards and scoring rules

**Files:** Create `package.json`, `LICENSE`, `boards/*`, `shared/format.js`, `service/src/rules.js`. Test: `test/boards.test.js`, `test/format.test.js`, `test/rules.test.js`

**Interfaces (produces):**
- `getBoard(game, board) → Board | null` and `games` from `boards/index.js`. `Board = { game, id, name, format, better, min, max, minSeconds, maxPerSecond?, season, unit?, labels? }`
- `formatScore(board, value) → string`
- `periodKeys(nowMs) → { today, week, all }`, e.g. `{ today: 'd:2026-12-27', week: 'w:2026-12-21', all: 'all' }`
- `boardKey(board) → 'midnight-zoomies/cart-attack@1'`
- `sortValue(board, value) → number` (lower is always better: negated for `high`)
- `checkScore(board, value, elapsedMs) → null | 'out_of_range' | 'too_fast' | 'bad_value'`
- `SLACK_MS = 5000`

- [ ] **Step 1: Scaffold.** `package.json`: name `shwimp-scores`, `type: module`, `engines.node >=22.19`, MIT. Scripts: `test` = `node --test test/*.test.js`, `test:browser` = `node --test test/browser/*.test.js`, `build` = `node scripts/build.mjs`. `.gitignore` is already in the repo.

- [ ] **Step 2: Write the board files** with these values. All seasons are 1.

| Game | id | name | format | better | min | max | minSeconds |
|---|---|---|---|---|---|---|---|
| midnight-zoomies | classic | Classic | points | high | 50 | 300000 | 60 |
| midnight-zoomies | cart-attack | Cart Attack | points | high | 50 | 200000 | 40 |
| midnight-zoomies | soda-slide | Soda Slide | points | high | 50 | 200000 | 40 |
| midnight-zoomies | pinball-panic | Pinball Panic | points | high | 50 | 200000 | 40 |
| shwimps-snow-taxi | coins | Coins | points | high | 1 | 5000 | 10 |
| shwimps-snow-taxi | time | Fastest ride | time | low | 10000 | 3600000 | 10 |

`demo` has one board per format, plus `endless` with `maxPerSecond: 100`. It is marked `dev: true`; the Worker serves it only when `env.DEV === '1'`.

- [ ] **Step 3: Write failing tests**

```js
test('formats', () => {
  assert.equal(formatScore({ format: 'points' }, 24150), '24,150')
  assert.equal(formatScore({ format: 'time' }, 93400), '1:33.4')
  assert.equal(formatScore({ format: 'time' }, 59990), '0:59.9')   // truncates, never flatters
  assert.equal(formatScore({ format: 'cash' }, -120), '−$120')
  assert.equal(formatScore({ format: 'count', unit: 'cleared' }, 7), '7 cleared')
  assert.equal(formatScore({ format: 'stage', labels: ['Dusk', 'Mire'] }, 1), 'Mire')
})
test('weeks start Monday, UTC', () => {
  assert.equal(periodKeys(Date.UTC(2026, 11, 27, 23, 59)).week, 'w:2026-12-21') // Sunday
  assert.equal(periodKeys(Date.UTC(2026, 11, 28)).week, 'w:2026-12-28')
  assert.equal(periodKeys(Date.UTC(2027, 0, 1)).week, 'w:2026-12-28')           // across a year
})
test('score checks', () => {
  assert.equal(checkScore(cart, 18450, 40_000), null)
  assert.equal(checkScore(cart, 18450, 35_000), null)            // five seconds of slack
  assert.equal(checkScore(cart, 18450, 34_999), 'too_fast')
  assert.equal(checkScore(cart, 200_001, 60_000), 'out_of_range')
  assert.equal(checkScore(cart, 1.5, 60_000), 'bad_value')
  assert.equal(checkScore(taxiTime, 90_000, 85_000), null)
  assert.equal(checkScore(taxiTime, 90_001, 85_000), 'too_fast') // claims more time than passed
  assert.equal(checkScore(endless, 1_501, 10_000), 'too_fast')   // 100/s × (10 + 5) s
})
```
Also in `boards.test.js`: every board has a unique lowercase-hyphen id, `min < max`, a known format, and `labels` if `stage` or `unit` if `count`.

- [ ] **Step 4:** `npm test` fails with missing modules. Implement. `npm test` passes.
- [ ] **Step 5: Commit** "Add board definitions and scoring rules".

---

### Task 2: Handles, identity and tickets

**Files:** Create `service/src/handle.js`, `service/src/identity.js`. Test: `test/handle.test.js`, `test/identity.test.js`. Add dependency `obscenity@0.4.6`.

**Interfaces (produces):**
- `cleanHandle(input) → { ok: true, handle, fold } | { ok: false }`. `fold` is lowercase and used for matching.
- `hashKey(key) → Promise<string>`: SHA-256 hex. `validKey(key) → boolean`: 32 lowercase hex characters.
- `connectionHash(secret, { ip, userAgent }) → Promise<string>`
- `issueTicket(secret, { game, now }) → Promise<string>`
- `readTicket(secret, ticket, now) → Promise<{ id, game, issuedAt } | { error: 'ticket_invalid' | 'ticket_expired' }>`

- [ ] **Step 1: Write failing tests**

```js
test('handles', () => {
  for (const h of ['Dylan', 'noodle_boss', 'Al', 'xX-Cat-Xx', 'player 123456', 'Scunthorpe'])
    assert.equal(cleanHandle(h).ok, true, h)
  assert.deepEqual(cleanHandle('  Tuna   Queen '), { ok: true, handle: 'Tuna Queen', fold: 'tuna queen' })
  for (const h of ['', 'a', '1234', 'x'.repeat(17), 'cat1234567', '<b>hi</b>', 'a.com', 'Дилан', 'cat\u200bnip', 'admin', null, 7])
    assert.equal(cleanHandle(h).ok, false, String(h))
})
```
Profanity cases (plain, stretched, number-swapped, and split by spaces, `_` or `-`) go in `test/fixtures/refused-handles.json`, with everyday false alarms in `allowed-handles.json`. Both lists are looped the same way.

```js
test('connection hash groups an IPv6 /64 and ignores browser version', async () => {
  const h = (ip, userAgent) => connectionHash('s', { ip, userAgent })
  assert.equal(await h('2001:db8:1:2::1', chrome140), await h('2001:db8:1:2:ffff::9', chrome141))
  assert.notEqual(await h('2001:db8:1:2::1', chrome140), await h('2001:db8:1:3::1', chrome140))
  assert.notEqual(await h('203.0.113.5', chrome140), await h('203.0.113.5', firefox))
})
test('tickets', async () => {
  const t = await issueTicket('s', { game: 'midnight-zoomies', now: 1000 })
  assert.equal((await readTicket('s', t, 1000)).game, 'midnight-zoomies')
  assert.equal((await readTicket('other', t, 1000)).error, 'ticket_invalid')
  assert.equal((await readTicket('s', t.slice(0, -2) + 'AA', 1000)).error, 'ticket_invalid')
  assert.equal((await readTicket('s', t, 1000 + 86_400_001)).error, 'ticket_expired')
  assert.equal((await readTicket('s', 'junk', 1000)).error, 'ticket_invalid')
})
```

- [ ] **Step 2:** Run, see failures, implement.
  - Handle pattern after collapsing spaces: `/^(?=.*[A-Za-z])[A-Za-z0-9 _-]{2,16}$/`, at most six digits. Run `obscenity`'s English dataset with its recommended transformers on the handle, then again with separators removed. `admin`, `moderator` and `mod` are refused as whole handles.
  - Ticket: `base64url(JSON {v:1,id,g,t}) + '.' + base64url(HMAC-SHA256)`, with a random 128-bit `id`. Verify with `crypto.subtle.verify`, which compares in constant time.
- [ ] **Step 3:** `npm test` passes. **Commit** "Add handle checks, player identity and run tickets".

---

### Task 3: Storage

**Files:** Create `service/migrations/0001_start.sql`, `service/src/store.js`, `test/helpers/d1.js`. Test: `test/store.test.js`. Add dev dependency `miniflare@5.20261217.1`.

**Interfaces**
- Consumes: Task 1's `periodKeys`, `boardKey`, `sortValue`.
- Produces: `createStore(db)` with
  - `findPlayer(keyHash) → { id, handle, tag, owner, blocked } | null`
  - `setHandle({ keyHash, handle, fold, conn, fresh, now }) → player & { joined }`
  - `saveRun({ runId, game, player, conn, scores: [{ board, value }], now }) → { result } | { error: 'ticket_used' }`
  - `top({ board, period, limit, now }) → [{ rank, id, handle, tag, value }]`
  - `standing({ board, period, playerId, now }) → { rank, value } | null`
  - `forget(keyHash)`, `cleanup(now)`
  - `result = { boards: { [id]: { today, week, all, newBest } } }`, holding ranks. Ranks past 1,000 are returned as 1001.
- `freshDb() → D1Database` from `test/helpers/d1.js`: Miniflare with migrations applied.

**Schema**

| Table | Columns |
|---|---|
| `people` | `id` PK (random 16 hex), `handle`, `fold`, `owner_key`, `conn`, `created_at`, `flagged`, `blocked` |
| `browsers` | `key_hash` PK, `person_id` |
| `connections` | `conn`, `person_id`, `seen_at`, PK(`conn`,`person_id`) |
| `bests` | `board_key`, `period`, `person_id`, `value`, `sort_value`, `achieved_at`, `run_id`, `hidden`, PK(`board_key`,`period`,`person_id`) |
| `runs` | `id` PK, `person_id`, `game`, `created_at`, `result` |

Indexes: `bests(board_key, period, sort_value, achieved_at)`, `people(fold)`, `people(conn, created_at)`, `runs(created_at)`. `tag` is the last three characters of `people.id`, uppercase. `hidden` and `blocked` rows never appear or count toward others' ranks.

- [ ] **Step 1: Write failing tests**, one per rule:

```js
test('keeps each player’s best and ranks ties by who got there first')
  // A 500 at t1, B 500 at t2, A 300 at t3 → top = [A 500 #1, B 500 #2]
test('low-is-better boards rank the smallest first')
test('a run finished after midnight UTC counts for the new day')
  // saved at 2026-12-28T00:00:10Z → today 'd:2026-12-28', and also a new week
test('repeating a run returns the first answer and stores nothing new')
test('another player reusing a run id gets ticket_used')
test('two simultaneous saves of one run both get the same answer')     // Promise.all
test('a hidden score is replaced by a later, lower one')
test('blocked players vanish from boards but still get an answer')
test('rank stops counting at 1,000')                                   // seed 1,005 → 1001
test('raising the season starts an empty board')

test('new browser, same handle, same connection joins the old player')  // joined: true, one row
test('the same handle from a different connection is a new player')
test('a connection last seen 31 days ago does not join')
test('fresh: true never joins')
test('a joined browser that changes handle becomes a new player and leaves the old name alone')
test('an owner’s rename shows on existing rows')
test('the ninth new player from one connection in a day is flagged, and still listed')
test('forget: an owner removes the player everywhere; a joined browser only detaches')
test('cleanup: runs after 7 days, connection hashes after 30 (people.conn is cleared too), daily rows after 14, weekly after 8 weeks, all-time kept')
```

- [ ] **Step 2:** Run, see failures, implement.
  - `saveRun` uses one `db.batch` with the plain `INSERT INTO runs` first, so a repeated id rolls everything back. It then reads the stored run.
  - The best-score upsert replaces a row when `excluded.sort_value < bests.sort_value OR bests.hidden = 1`.
  - Ranks count better visible rows through a subquery with `LIMIT 1000`.
  - `newBest` refers to the all-time board.
- [ ] **Step 3:** `npm test` passes. **Commit** "Store players, runs and rankings in D1".

---

### Task 4: The HTTP service

**Files:** Create `service/src/app.js`, `service/src/worker.js`, `service/wrangler.jsonc`, `scripts/dev.mjs`, `test/helpers/service.js`. Test: `test/service.test.js`

**Interfaces**
- Consumes: Tasks 1–3.
- Produces: `createApp({ now = Date.now }) → { fetch(request, env, ctx), scheduled(event, env, ctx) }`. Env: `DB`, `SIGNING_SECRET`, `PLAYER_LIMIT`, `CONN_LIMIT`, `DEV`.
- `startService({ now? }) → { url, db, close }` for tests, and `npm run dev`, which serves on `127.0.0.1:8787` with the demo boards.

| Request | Body | Success |
|---|---|---|
| `POST /v1/runs` | `{ game }` | `201 { ticket }` |
| `POST /v1/scores` | `{ ticket, scores: { [board]: value } }` | `200 { boards }` |
| `GET /v1/boards/:game/:board?period=today\|week\|all&limit=1..50` | | `200 { board: { name, format, better, unit, labels }, rows }`; defaults are `today` and 10 |
| `GET /v1/boards/:game/:board/me?period=` | | `200 { rank, value }` or `200 { rank: null }` |
| `PUT /v1/player` | `{ handle, fresh? }` | `200 { id, handle, tag, joined }` |
| `DELETE /v1/player` | | `204` |

Errors are `{ error: code }`: 400 `bad_request`, 401 `key_required`, 403 `origin_refused`, 404 `not_found`, 409 `handle_required` / `ticket_used`, 410 `ticket_expired`, 413 `too_large`, 422 `handle_refused` / `score_refused` / `ticket_invalid`, 429 `slow_down`, 503 `unavailable`.

- [ ] **Step 1: Write failing tests**

```js
test('a full run: ticket, handle, score, board, own row')
test('posting without a handle returns handle_required and leaves the ticket usable')
test('one ticket posts to two boards; if either value is refused, neither is stored')
test('refuses reused, expired, altered and wrong-game tickets')
test('refuses unknown boards, extra fields, non-JSON, arrays and bodies over 2,048 bytes')
test('allows https://dills122.github.io, https://shwimp.dev and null; refuses https://evil.test')
test('preflight allows Authorization and Content-Type for 7200 seconds')
test('a cached board carries the caller’s own CORS header, not the first caller’s')
test('a board response is reused for 15 seconds and never includes keys, hashes or connection data')
test('the 13th write in a minute from one player gets slow_down')
test('database failure returns 503 unavailable with no details')
test('demo boards are 404 unless DEV is 1')
test('scheduled runs cleanup')
```

- [ ] **Step 2:** Run, see failures, implement.
  - Localhost origins are allowed only when `DEV` is `1`. A missing `Origin` is allowed on GET and refused on writes.
  - Every write counts against `CONN_LIMIT` (60 per 60 s). Writes with a key also count against `PLAYER_LIMIT` (12 per 60 s).
  - Read the body as a stream and stop at 2,048 bytes. Don't trust `Content-Length`.
  - Cache with `caches.default`, storing the body without CORS headers and adding them on the way out.
  - `console.error` gets the error name only, never the request.
- [ ] **Step 3:** `npm test` passes, and `npm run dev` answers `curl http://127.0.0.1:8787/v1/boards/demo/points` with an empty board. **Commit** "Add the score service".

---

### Task 5: Moderation commands

**Files:** Create `scripts/mod.mjs`. Test: `test/mod.test.js`

**Interfaces (produces):** `npm run mod -- <command> [--local]`, and `buildCommand(argv) → { sql, needsConfirm }` for tests.

| Command | Effect |
|---|---|
| `recent` | Last 30 runs: time, game, player id, handle, scores, flagged |
| `flagged` | The same, for flagged players only |
| `hide <runId>` | Hides that run's rows on every board and period |
| `rename <playerId> <handle>` | Must pass `cleanHandle` |
| `block <playerId>` / `unblock <playerId>` | Hides or restores a player |

- [ ] **Step 1: Write failing tests:** each command, run against `freshDb()`, changes only its target; ids that aren't exactly 32 hex (run) or 16 hex (player) are refused before any SQL is built; an unknown command prints usage and exits 1.
- [ ] **Step 2:** Implement. Run SQL through `wrangler d1 execute`. Wrangler takes no bound values here, so ids must match the hex pattern and handles must pass `cleanHandle`, whose character set contains no quotes. Commands that change data show the affected rows and ask `y/N`.
- [ ] **Step 3:** `npm test` passes. **Commit** "Add moderation commands".

---

### Task 6: Browser library

**Files:** Create `sdk/src/{index,client,storage,api,watch}.js`, `scripts/build.mjs`. Test: `test/sdk.test.js`, `test/build.test.js`

**Interfaces (produces):**

```js
ShwimpScores.create({ game, url?, storage?, fetch?, now? }) → scores   // same game twice returns the same object
scores.start() → run
run.finish({ [board]: value }) → Promise<Result>
// Result = { status: 'posted' | 'needs-handle' | 'local' | 'refused', boards?, reason? }
scores.latest → Result | { status: 'sending' } | null
scores.board(id, { period, limit }) → Promise<{ rows, me, offline }>
scores.watch(id, { period, limit }, callback) → stop()
scores.best(id) → number | null
scores.info(id) → { name, format, better, unit, labels }
scores.format(id, value) → string
scores.player → { id, handle, tag } | null
scores.setHandle(text) → Promise<{ ok } | { ok: false, reason: 'refused' | 'offline' | 'slow_down' }>
scores.players → [{ handle }]      // up to five on this browser
scores.newPlayer()   scores.switchPlayer(index)   scores.forgetMe() → Promise<{ ok }>
scores.addEventListener('change', …)   // after latest or player changes
```

Storage keys: `shwimp-scores:v1:players` (`{ active, list: [{ key, id, handle, tag }] }`), `shwimp-scores:v1:pending:<ticket id>` (one per waiting run) and `shwimp-scores:v1:best:<boardKey>`.

- [ ] **Step 1: Write failing tests** with a fake `fetch`, storage and clock:

```js
test('start returns at once and finish never rejects: offline, 500, bad JSON, hanging fetch')
test('a ticket slower than five seconds makes the run local')
test('updates the local best before any network call, respecting high and low boards')
test('scores under a board’s min are not sent; if none are left the run is local')
test('without a handle: needs-handle, then setHandle posts the waiting run once')
test('calling setHandle twice at once sends one request')
test('two tabs retrying one saved run: both end as posted and the saved run is removed')
test('a saved run is retried on the next create(), and dropped only when the server says expired, used, invalid or refused')
test('a device clock that is wrong by a year does not drop saved runs')
test('newPlayer then setHandle claims the waiting run for the new player')
test('a handle already used by another player on this browser is sent with fresh: true')
test('a sixth player replaces the least recently used one that isn’t active')
test('forgetMe removes the key and that player’s waiting runs, and keeps local bests')
test('works for the page’s lifetime when storage throws')
test('watch: polls every 30 s while visible, not while hidden, waits longer after errors up to 5 min, stops after 10 min without input and resumes on input')
test('two watchers on one board share one request')
```
`build.test.js`: the plain script defines `ShwimpScores` when run in `node:vm`; it has none of the three forbidden patterns; its gzipped size is at most 12,288 bytes.

- [ ] **Step 2:** Run, see failures, implement. Request timeout is 8 seconds and 5 for tickets. `build.mjs` uses esbuild (target `es2020`, minified) to write `dist/shwimp-scores.js`, `dist/shwimp-scores.mjs` and `dist/worker.js`, with a version and license comment at the top. Only `name`, `format`, `better`, `unit`, `labels`, `min` and `season` from each non-demo board go into the library. The demo board info is included only in the dev build.
- [ ] **Step 3:** `npm run build && npm test` passes. **Commit** "Add the browser library".

---

### Task 7: Components and demo page

**Files:** Create `sdk/src/{board-element,entry-element,styles}.js`, `demo/index.html`. Test: `test/browser/components.test.js`. Add dev dependency `playwright@1.66.1`, launched with `executablePath: '/opt/pw-browsers/chromium'` when that path exists.

**Interfaces (produces):**
- `<score-board game board period="today|week|all" rows="10">`, `<score-entry game>`. Both find their `scores` object through `ShwimpScores.create({ game })`.
- CSS variables: `--score-font`, `--score-size` (default 16px), `--score-text`, `--score-muted`, `--score-surface`, `--score-accent`, `--score-on-accent`, `--score-line`, `--score-radius`, `--score-gap`.
- Parts: `title`, `tabs`, `tab`, `row`, `me`, `rank`, `name`, `value`, `message`, `form`, `input`, `button`, `link`.

Sizes use `px` or `rem` with their own base. Snow Taxi sets its page font to about 2px, so inherited `em` would make text unreadable. The input sets `user-select: text` and `touch-action: auto`, because Snow Taxi turns both off.

- [ ] **Step 1: Write failing browser tests** against `npm run dev` and the demo page:

```js
test('keys typed in the handle box never reach window: r, w, Space, Enter, Escape, arrows')   // keydown and keyup
test('Enter on a button inside the form presses it and nothing else')
test('finish a run, choose a handle, see “You’re #1 today”, and the board marks your row')
test('your row shows below the top rows when you are outside them')
test('two visible rows with the same handle get tags; a single one doesn’t')
test('a refused handle shows “Try a different name.” and keeps the text')
test('double-clicking Save sends one request')
test('Skip keeps the score on this device and hides the form')
test('Someone else playing? claims the finished run and leaves the first player’s rows alone')
test('Change name renames existing rows; Remove my scores asks first, then clears them')
test('service down: “Scores are napping. Your best still counts here.” plus the local best')
test('opened from disk (file://): posts when online, still works offline')
test('neither component takes focus when it appears')
test('keyboard only: tabs, form and links are reachable, with visible focus')
test('results are announced through a polite live region; the board is a real table with a caption')
test('styles from the page do not leak in; variables and parts restyle it')
```

- [ ] **Step 2:** Run, see failures, implement. Stop `keydown`, `keyup` and `keypress` at each component's host. The demo page has three themes: plain, neon arcade and pixel.
- [ ] **Step 3:** Tests pass. Screenshot all three themes at 1280px and 390px wide and look at them. **Commit** "Add score components and a demo page".

---

### Task 8: Infrastructure, checks and handover guide

**Files:** Create `infra/*.tf`, `infra/README.md`, `scripts/ops.mjs`, `.env.example`, `README.md`, `.github/workflows/check.yml`. Test: `test/ops.test.js`

**Interfaces (produces):** `npm run plan`, `npm run apply`, `npm run migrate`, `npm run deploy`, `npm run smoke`.

- [ ] **Step 1: OpenTofu** (`>= 1.8, < 2.0`, `cloudflare/cloudflare ~> 5.0`, `hashicorp/random ~> 3.0`):

| Resource | Notes |
|---|---|
| `cloudflare_d1_database.scores` | `shwimp-scores`, `prevent_destroy` |
| `random_password.signing` | 64 characters, `prevent_destroy` |
| `cloudflare_workers_script.scores` | `content_file` = `dist/worker.js` with `filesha256`; bindings `DB` (d1), `SIGNING_SECRET` (secret_text), `PLAYER_LIMIT` (ratelimit 12/60), `CONN_LIMIT` (ratelimit 60/60) |
| `cloudflare_workers_script_subdomain.scores` | off, previews off |
| `cloudflare_workers_custom_domain.scores` | `scores.shwimp.dev` |
| `cloudflare_workers_cron_trigger.scores` | `17 4 * * *` |

Variables: `account_id`, `zone_id`. Output: `database_id`. Do not touch `shwimp.dev`'s zone ruleset.

- [ ] **Step 2: `ops.mjs`**, following `shwimp.dev/cloudflare.mjs`: reads `.env`, checks ids look like 32 hex characters, passes them as `TF_VAR_*`. `deploy` runs tests, builds, creates only the database if it doesn't exist yet, migrates, applies everything, then runs `smoke`. OpenTofu's own approval prompt stays on. Tests cover id checks and the command order, with a stubbed runner.
- [ ] **Step 3: `smoke`** checks that a board loads, a bad origin is refused, `workers.dev` doesn't answer, and 150 quick requests to `/v1/runs` produce at least one `slow_down` (the limiter is approximate, so go well past 60). The last check confirms the rate limiter works on the free plan. If it fails, print the spec's fallback: count recent runs in D1.
- [ ] **Step 4: Validate.** Run `tofu init`, `tofu fmt -check` and `tofu validate`. None of these needs credentials.
- [ ] **Step 5: Docs.** `README.md`: add a board to a game in five steps, theming, moderation, and what is stored and for how long. `infra/README.md`: token permissions (Workers Scripts, D1 and Workers Routes edit on the account; DNS edit on the `shwimp.dev` zone only), first deploy, rollback, backing up state, and widening the zone rule if there's a flood. The first deploy happens on the owner's computer.
- [ ] **Step 6: CI** on push and pull request: `npm ci --ignore-scripts`, `npm test`, `npm run build`, browser tests. Read-only permissions, no secrets, actions pinned by commit as in the games.
- [ ] **Step 7:** `npm test` passes. **Commit** "Add infrastructure, deploy steps and docs".

---

### Task 9: Midnight Zoomies

**Files:** Fresh clone of `dills122/midnight-zoomies`, branch `scoreboards`. Create `vendor/shwimp-scores.js`, `licenses/shwimp-scores.txt`. Modify `build.cjs`, `check.cjs`, `src/game.js`, `src/mall.js`, `src/styles.css`, `README.md`, `NOTICE.md`. Test: `test/browser/zoomies.test.js` in `shwimp-scores`, which takes the built game's path.

**Interfaces:** Consumes the plain script from Task 6 and components from Task 7.

- [ ] **Step 1: Write failing browser tests** on `dist/index.html`, with `scores.shwimp.dev` redirected to the local service by Playwright:

```js
test('finishing Cart Attack posts to cart-attack; Classic posts to classic')
test('typing “r p wasd” with spaces in the handle box, then Enter, stays on the results screen')
test('with the service blocked: a full round, the results screen and local best all work, with no console errors')
test('retrying mid-round never posts the abandoned round')
```
Tests shorten a round by setting the page's `time` variable, and use a service clock moved forward to satisfy `minSeconds`.

- [ ] **Step 2: Hook in.**
  - `build.cjs`: put `vendor/shwimp-scores.js` first in `bits.script`, and add its license to `notices`. The page must still have exactly three scripts, which `check.cjs` asserts. Add the new notice to its list.
  - `game.js`: create `scores` once, call `run = scores.start()` in `start()`, and call `run.finish({ [slug]: score })` in both `end()` and `floorEnd()`. Slugs by level: `['classic', 'cart-attack', 'soda-slide', 'pinball-panic']`.
  - Append `<score-entry>` and `<score-board rows="5">` to the results panel after its existing text. `panel()` keeps focusing its own first button.
  - Add a "High scores" button on the floor picker that opens a panel with one board and a floor switcher.
  - Theme with the game's own fonts and colors.
- [ ] **Step 3:** `npm run check` in the game passes, and so do the browser tests. Play a round and look at the results screen at 1280×800 and 844×390.
- [ ] **Step 4:** Update the README's scoring section: scores are public, a handle is optional, offline play still works. **Commit** on the branch. Don't push or merge until the service is live.

---

### Task 10: Snow Taxi

**Files:** Fresh clone of `dills122/shwimps-snow-taxi`, branch `scoreboards`. Create `vendor/shwimp-scores.js`, `vendor/shwimp-scores.LICENSE.txt`. Modify `scripts/build.mjs`, `src/game.js`, `src/index.html`, `README.md`. Test: `test/browser/taxi.test.js` in `shwimp-scores`.

**Interfaces:** As Task 9.

- [ ] **Step 1: Write failing browser tests**

```js
test('a win posts coins and time from one run, and both boards show it')
test('a handle set in Midnight Zoomies is already known here')          // same origin in the test
test('typing R, Space or Enter in the handle box does not restart the game')
test('pausing and resuming keeps one run; restarting starts another')
test('with the service blocked, winning and playing again work as before, with no console errors')
```

- [ ] **Step 2: Hook in.**
  - `build.mjs`: put the library ahead of `text('src/art.js')` in `game`, and its license in `notices`.
  - `game.js`: call `scores.start()` in `go()` where `mode` becomes `'play'`, not on resume. In `win()`, after the bonus is added, call `run.finish({ coins: tips, time: Math.round(elapsed * 1000) })`.
  - Add `<score-entry>` and `<score-board rows="3">` with a Coins / Fastest ride switch to `.panel`. They are hidden on the pause panel. The panel gets a maximum height and scrolls, because the frame clips anything taller.
- [ ] **Step 3:** The game's `npm run check` and the browser tests pass. Win a round and look at the end panel at 1280×800, 390×844 and 844×390.
- [ ] **Step 4:** Update the README. **Commit** on the branch. Don't push or merge until the service is live.

---

## After the last task

1. Run every test in all three repositories.
2. Have a fresh reviewer read the full change, with attention to the public endpoints.
3. Hand over to the owner: run the first deploy, read the `smoke` output, then push and merge the two game branches.

Pulse Drive, Midnight Bakery, Moving Company, Wrenlight and Shwimp Valley follow as small separate changes.
