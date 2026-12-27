# Shared scoreboards for the games: design

Date: 2026-12-27 · Status: approved 2026-12-27 · Working name: `shwimp-scores`

Items marked **(my call)** were chosen while writing this, not by the owner. They are the ones to check.

## Why

There are 21 published browser games and 5 jam entries. Ten of them already keep a best score, but only in the player's own browser. Public scoreboards give people a reason to come back and beat each other.

One small library should handle sending, storing, reading and refreshing scores. Each game adds a few lines and styles the board to match itself.

## What the owner decided

- A shared scoreboard SDK, plus a basic component library that each game can restyle.
- Hosted on Cloudflare, with infrastructure in OpenTofu.
- Several kinds of score, including points and time.
- Boards are public. Anyone can play and post. There are no accounts.
- Players type a username or handle. A profanity filter checks it.
- Duplicate players are reduced on a best-effort basis, using a browser ID and connection details (approach A below).

## Goals

1. Adding a board to a game takes one config entry, one call when a run starts, one when it ends, and one HTML element.
2. A game never breaks, stalls or loses a local best because the score service is slow, down or blocked.
3. The games' single-file downloads still work with no connection.
4. It runs on Cloudflare's free plan.

## Non-goals

- Cheat-proof scores. Scores are computed in the player's browser and the source is public, so a determined person can fake one. We make it tedious and easy to clean up.
- Accounts, passwords, email, friends lists, chat, achievements or cloud saves.
- Live push updates. Polling is enough.
- Boards for games without a natural score. Violet Computer Lab in particular promises that nothing is sent to a server, so it stays out.

## Anti-goals

These would make it a failure even if it works:

- A player sees an error, or waits, because of scores.
- Real players on a shared school or home network get blocked, or two people with different handles get merged.
- A rude name stays up because there is no quick way to remove it.

## Approaches considered

**Telling players apart**

| | Trade-off | |
|---|---|---|
| A. Random browser ID plus hashed connection details | Clearing browser data usually makes a new player | **Chosen by the owner** |
| B. A plus Turnstile | Stops simple bots, but loads a third-party script in every game and probably fails in offline copies | Can be added later if bots appear |
| C. Device fingerprinting | Merges real people with identical phones, and is the most invasive | Rejected |

**The service**

| | Trade-off | |
|---|---|---|
| Worker plus D1 | Simple SQL for ranks and periods. Same database type as `shwimp.dev`. No live push. | **Chosen (my call)** |
| Durable Object per board | Live updates and strict ordering, but more code, and live updates aren't needed | Rejected |
| KV | Only 1,000 free writes a day, and no ranking queries | Rejected |

## Parts

One new repository:

```
boards/     one config file per game
sdk/        the browser library and the two components
service/    the Cloudflare Worker and database migrations
infra/      OpenTofu
demo/       a page that exercises everything, with three example themes
```

## Boards

Every score is one whole number, a direction and a display format.

| Field | Meaning |
|---|---|
| `id`, `name` | `cart-attack`, "Cart Attack" |
| `format` | `points`, `time` (milliseconds, shown as `1:33.4`), `cash` (whole dollars), `count` (with a unit label) or `stage` (labels listed in the config) |
| `better` | `high` or `low` |
| `min`, `max` | Outside this range, the score is refused |
| `minSeconds` | The shortest real time a run can take |
| `maxPerSecond` | Optional ceiling for endless games |
| `season` | Starts at 1. Raising it starts a fresh board, for when a game's scoring changes. |

Limits come from reading each game's scoring rules, with generous headroom. A refused real score is worse than an accepted fake one.

| Game | Boards |
|---|---|
| Midnight Zoomies | `classic` (60 s), `cart-attack`, `soda-slide`, `pinball-panic` (40 s each): points |
| Snow Taxi | `coins`: points, high. `time`: time, low. Both are sent only when all eight cats are home. |
| Pulse Drive | `score`: points, with `maxPerSecond`. Boss practice never posts. |
| Midnight Bakery | One coins board per mode. Only finished shifts post. |
| Moving Company | Eight: four jobs in Cozy (`cash`, can be negative) and Demolition (`points`) |
| Wrenlight | `furthest`: `stage`, using the game's existing realm and stage number |
| Shwimp Valley | `fun-machine`: `count`, rounds cleared |

Frost Fair, Parasol and Slack Water get boards if they are published.

**Periods.** Today (UTC day), This week (from Monday 00:00 UTC) and All time. The server's clock decides which period a score belongs to. Each player has one row per board and period: their best. If scores tie, the earlier one ranks higher.

## Players

**Browser ID.** On first use the library makes a random 128-bit key and keeps it in `localStorage`. All `dills122.github.io` games share that storage, so one handle covers them all. The server stores only a hash of the key. The key is sent in a header, never in a URL, and is never shown publicly. If storage is blocked, the key lasts until the page closes.

**Handle.** Asked for after the first run worth posting, never before play. The player can skip, and the score stays on their device.

- 2–16 characters: `A–Z a–z 0–9`, space, `_` and `-`, with at least one letter. Repeated spaces collapse. This excludes accented and non-Latin names, which is the cost of blocking lookalike characters. **(my call)**
- No more than six digits in total, to keep phone numbers out. **(my call)**
- The form says: "Everyone can see this. Don't use your full name."
- The server checks for profanity with the `obscenity` package plus our own block and allow lists. A refused handle gets "Try a different name," with no explanation of what matched.
- Handles aren't unique. If two rows in view share one, each gets a short tag, such as `Robin #4F2`.
- Players can change their handle at any time, and the new one shows on all their rows.

**Connection details.** The server combines the network address (the /64 for IPv6), browser family and operating system into a keyed hash. Raw addresses are never stored or logged. Hashes are deleted after 30 days. They do three things:

1. **Slow floods.** Starting point: 12 writes a minute per player and 60 a minute per connection.
2. **Flag.** More than eight new players from one connection in a day flags the later ones for review. Their scores still show.
3. **Reconnect a returning player. (my call)** If a brand-new browser ID picks a handle that already belongs to a player seen on the same connection hash in the last 30 days, it joins that player instead of creating a second row. This is the main cure for duplicates after clearing browser data.
   - It is decided once, when the first handle is chosen.
   - A joined browser can add scores but can't rename or delete the original player. If it changes its handle, it becomes a new player from then on.
   - Known cost: two people named "Alex" on identical school laptops would share a row. Someone on the same network and browser type who copies a name from the board could also post under it. `hide` takes those scores away again, but a best remembers only the last ten it replaced, so more fakes than that lose the real one. Pages without an address (origin `null`) never reconnect, because any website can make one. This is accepted because the owner asked for the best effort at cutting duplicates.

**Sharing a computer. (my call)** Changing a handle renames the current player's rows, so a sibling typing their own name would take over the first person's scores. The form therefore offers "Someone else playing?", which starts a new player and leaves the old rows alone. The browser remembers up to five players and can switch between them. A player added this way never goes through reconnecting if the handle belongs to another player on the same browser; it is a separate person.

**Forget me.** The handle form has a "Remove my scores" link that deletes the player and their rows. From a joined browser, it only detaches that browser. **(my call)**

## A run, start to finish

1. The game calls `scores.start()`. It returns at once. In the background the library asks the server for a signed start ticket.
2. The game calls `run.finish({ 'cart-attack': 18450 })`. The library updates the local best first.
3. If there is no handle yet, the entry form asks for one. The score waits.
4. The server checks the ticket, limits, time and player, stores any new bests, and returns the ranks.

**Ticket.** Signed by the server, tied to the game, valid for 24 hours and usable once. It isn't tied to a player, so "Someone else playing?" can claim the run that just ended. Retrying the same run returns the original answer. One run can post to several boards in one call.

**Time checks.** These allow five seconds for slow networks. Wall time since the ticket must be at least `minSeconds`. On a time board, the claimed time can't exceed the wall time. If the ticket takes more than five seconds to arrive, the run stays local.

**No connection.** A run that starts offline stays local. A run that started online but can't post is saved and retried on later visits, until its ticket expires.

## The library

No dependencies, at most 12 KB gzipped, MIT. Built as both an ES module and a plain script that defines `ShwimpScores`. The plain script matters because most games paste their scripts into one HTML file.

Each game carries a copy of one released version, with its license, the way several already carry Phaser. That way no game build depends on a registry. The package is also set up for public npm, like `playroom-theme`, and the owner can publish it whenever they like. **(my call)**

The plain script must not contain `</script`, `@@word@@` or `__WORD__`. The games' build scripts treat those as markers, and Pulse Drive's build fails on the last one. A test enforces this.

```js
const scores = ShwimpScores.create({ game: 'midnight-zoomies' })

const run = scores.start()                                 // when play begins
const result = await run.finish({ 'cart-attack': 18450 })  // when it ends
// { status: 'posted', boards: { 'cart-attack': { today: 4, week: 9, all: 31, newBest: true } } }

const rows = await scores.board('cart-attack', { period: 'today' })
const stop = scores.watch('cart-attack', { period: 'today' }, draw)  // for canvas games
scores.best('cart-attack')                                 // local best, works offline
```

- `status` is `posted`, `needs-handle`, `local` or `refused`. These calls never throw or reject because of the network or server.
- `watch` checks every 30 seconds while the tab is visible. It slows down after errors, and stops after 10 minutes without input until the player returns.
- Existing local bests in the games are left alone and are not uploaded, since they have no ticket.

## The components

- `<score-board game="…" board="…">` shows the period tabs, the top 10 and the player's own row, even when it's outside the top 10.
- `<score-entry>` shows the result, the handle form and "You're #4 today."

```
CART ATTACK        Today | Week | All time
 1  noodle_boss      24,150
 2  Robin            21,900
 3  Robin #4F2       18,450   ← you
```

- Both use shadow DOM so game styles don't leak in. Games restyle them with CSS variables (colors, font, radius, spacing) and `::part()` for anything deeper. The defaults are plain and readable.
- Typing a handle must not steer the game. Most of these games listen for WASD, Space and Escape on the window, so the form keeps its key events to itself.
- They work by keyboard, touch and screen reader, and respect reduced motion. They never take focus on their own.
- When the service can't be reached, the board says "Scores are napping. Your best still counts here." and shows the local best.

## The service

| Request | Purpose |
|---|---|
| `POST /v1/runs` | Get a start ticket |
| `POST /v1/scores` | Post a finished run |
| `GET /v1/boards/:game/:board?period=` | Top rows. Public, and cached for 15 seconds. |
| `GET /v1/boards/:game/:board/me?period=` | The player's own row and rank. Read when a board opens and after posting. |
| `PUT /v1/player` | Set the handle |
| `DELETE /v1/player` | Forget me |

- Stored data: players, linked browsers, bests per period, recent runs, and connection hashes. All handles and scores go through bound SQL parameters and are displayed as text, never HTML.
- Ranks are exact up to 1,000, then shown as "1,000+", to keep database reads low.
- A daily cleanup deletes runs after 7 days, connection hashes after 30, daily rows after 14 days and weekly rows after 8 weeks.
- Bodies over 2 KB, unknown games or boards, and unexpected fields are refused.
- Browsers may call it from `https://dills122.github.io`, `https://shwimp.dev`, and files opened from disk (origin `null`), so offline copies can post when they have a connection. This only keeps other websites' pages out. It does not stop scripts, which is why the other checks exist.
- Error replies carry a short code and no internals.

**Moderation.** Commands run from the repo with the owner's Cloudflare token: `recent`, `flagged`, `hide <score>`, `rename <player>` and `block <player>`. They talk to the database directly, so there is no public admin page to attack. A change shows on boards within a minute. Blocking hides all of a player's rows, and their later scores quietly stay off the boards. **(my call)**

## Infrastructure

- OpenTofu manages the D1 database, Worker, `scores.shwimp.dev` address, rate limits, daily cleanup and signing secret. The default `workers.dev` address is off.
- Wrangler is used only for database migrations and local development.
- `shwimp.dev`'s single zone rate-limit rule is not touched at launch. The Worker uses Cloudflare's rate-limit binding, which is approximate and counts per location. Cloudflare's docs don't state a free-plan restriction, but this must be confirmed on the first deploy. The fallback is to count recent runs in D1.
- The first `apply` is run on the owner's own computer, never in a temporary cloud session, because the state would be lost with it.
- State stays local and private, as in `shwimp.dev`. It contains the signing secret, so it must never be committed.
- Deploys are run by hand with `npm run plan`, `npm run apply` and `npm run deploy`. CI runs tests only and holds no credentials.
- The free plan's 100,000 daily requests are shared with `shwimp.dev`. One open board uses about 120 an hour. If the limit is hit, games fall back to local bests until midnight UTC.
- **Effect on `shwimp.dev`:** the site itself stays up, because only `/api/shwimp` runs code there. Shwimp Rewind would show its existing "asleep" message until the reset. Requests refused by the Worker's own limiter still count, so a steady script could cause this. **(my call)** Accept that at first. If it happens, extend `shwimp.dev`'s zone rule to cover `scores.shwimp.dev` too, which stops floods before they count. After that, the options are the paid plan or a separate account.

## Testing

- Rules (limits, time checks, periods, ties, seasons, handle checks, reconnecting) have unit tests with a fixed clock.
- The service is tested against a local D1 database, including reused, expired and altered tickets.
- The library is tested in a real browser on the demo page: offline, slow server, server errors, blocked storage, two tabs, keyboard only, and opened from disk.
- Each game's own checks still pass, and the game plays normally with the score service blocked.

## Order of work

1. Service, library, components and demo page.
2. First deploy, run by the owner. This confirms the rate limiter works on the free plan before any game depends on it.
3. Midnight Zoomies: four boards, ordinary HTML end screens.
4. Snow Taxi: proves time boards and posting to two boards at once.
5. Pulse Drive, Midnight Bakery, Moving Company, Wrenlight and Shwimp Valley, one small change each.

The first plan covers steps 1–4. Building and local testing need no Cloudflare access; the deploy step is written instructions for the owner. Each game changes on its own branch in its own repository, for the owner to review.

**Done means:** a stranger can finish a Cart Attack run, pick a handle and see their rank, then open Snow Taxi and already be known. With the service switched off, both games play exactly as they do today.

## Left to the builder

Table layout and indexes, signing details, exact limits per board, the profanity block and allow lists, visual defaults, test tools and file structure within each folder.
