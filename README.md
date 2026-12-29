# shwimp-scores

Shared public scoreboards for fifteen small browser games: the boards and their limits, the settings of the service behind them, and the library and components that four of the games still use. Players choose a name if they want one. There are no accounts.

**For scoreboards in your own games, use [Scorecade](https://github.com/dills122/scorecade)**, which grew out of this repository. The service here runs on it, with [`@scorecade/cloudflare`](https://github.com/dills122/scorecade/tree/main/packages/cloudflare).

**Status: the service has been live at `https://scores.shwimp.dev` since 2026-12-27.** Midnight Zoomies, Snow Taxi, Pulse Drive, Midnight Bakery and Moving Company use it on their live pages.

The boards for ten more are here as well: the six games of the [Shwimp for Mayor jam](https://github.com/dills122/shwimp-for-mayor-game-jam) that keep score, The Ninth Life, Slack Water, The Great Indoors, and Orbit Pop in the Violet Computer Lab.

It only knows the games in this repository, and refuses every other site.

The [design](docs/superpowers/specs/2026-12-27-scoreboards-design.md) explains why things are the way they are.

## Try it

Needs Node.js 22.19 or newer.

```bash
npm ci --ignore-scripts
npm run dev
```

Open <http://127.0.0.1:8788>. The page posts to a service on port 8787 with its own local database.

```bash
npm test              # settings, service, library, deploy guard
npm run test:browser  # the components in a real browser
npm run build         # dist/
```

To test the copies inside the games as well, build the games and say where they are:

```bash
ZOOMIES=../midnight-zoomies/dist/index.html TAXI=../shwimps-snow-taxi/dist/index.html \
PULSE=../pulse-drive/dist/index.html BAKERY=../shwimps-midnight-bakery/dist/index.html \
MOVING=../shwimps-moving-company/dist/index.html npm run test:browser
```

The browser tests use Playwright's Chromium if it is installed (`npx playwright install chromium`), and otherwise the Chrome on your computer. With `BROWSER=webkit` they run in Safari's engine, once `npx playwright install webkit` has installed it.

## Add a board to a game

1. Add the game's file to `boards/` and list it in `boards/index.js`. Read the game's scoring rules first and leave plenty of room in `max` and `minSeconds`. A refused real score is worse than an accepted fake one.
2. Run `npm run deploy`, so that the service knows the board before the game does.
3. Run `npm run build`. Copy `dist/shwimp-scores.js` and `LICENSE` into the game, and load the script before the game's own.
4. Start a run when play begins, and finish it when it ends:

   ```js
   const scores = ShwimpScores.create({ game: 'midnight-zoomies' })
   let run = scores.start()                    // when play begins, not when it resumes
   await run.finish({ 'cart-attack': 18450 })  // whole numbers; times in milliseconds
   ```

5. Put the components on the results screen:

   ```html
   <score-entry game="midnight-zoomies"></score-entry>
   <score-board game="midnight-zoomies" board="cart-attack" rows="5"></score-board>
   ```

If a game's scoring changes, raise the board's `season` to start it afresh.

`finish` always resolves, to `posted`, `needs-handle`, `local` or `refused`. Nothing in the library throws because of the network. Games that draw their own board on a canvas can use `scores.watch(board, { period }, draw)`, `scores.best(board)` and `scores.format(board, value)`.

## The service

| What | Where |
|---|---|
| The boards and their limits | `boards/` |
| The sites the games are on, and names nobody may take | `scores.config.js` |
| The address and everything on Cloudflare | `infra/main.tf` |
| The service itself | [`@scorecade/cloudflare`](https://www.npmjs.com/package/@scorecade/cloudflare) and [`@scorecade/service`](https://www.npmjs.com/package/@scorecade/service) from npm, always the same exact version of both |

[infra/README.md](infra/README.md) says how to deploy it.

## Style it

Set CSS variables on `score-board` and `score-entry`:

| Variable | Default |
|---|---|
| `--score-font` | the system font |
| `--score-size` | `16px` |
| `--score-text`, `--score-muted` | near-black, gray |
| `--score-surface`, `--score-line` | white, light gray |
| `--score-accent`, `--score-on-accent` | blue, white |
| `--score-radius`, `--score-gap` | `8px`, `12px` |

A board keeps the height of its `rows` from the start, so nothing around it moves as scores load or the tabs change. Animations are left out for people who ask their device for less motion.

For anything else, use `::part()` with `title`, `tabs`, `tab`, `row`, `me`, `rank`, `name`, `value`, `message`, `form`, `input`, `button` or `link`. The demo page has three themes to copy from.

Typing, clicking and tapping inside the components don't reach a game that listens on `window` or `document` in the usual way, so entering a name can't restart it. Two things still get through: listeners added with `capture: true`, and the end of a tap (`pointerup`, `mouseup`, `touchend`). Check that the game doesn't restart on those.

## Fair play

Scores are worked out in the player's browser, so a determined person can fake one. The service makes that tedious: each run needs a signed ticket that works once, a score has to fit the time played and the board's limits, and requests are limited for each player and network. What still gets through is taken down by hand.

## Moderate

These use the live database and need `.env`, OpenTofu and the state file (see [infra/README.md](infra/README.md)). For the scores of `npm run dev`, use `npm run mod:local` instead, and not the `mod local` that the command suggests.

```bash
npm run mod top midnight-zoomies cart-attack
```

| Command | Effect |
|---|---|
| `top <game> <board> [period]` | The 50 best on a board, with the ids the other commands need. The period is `all` (the default), `week` or `today` |
| `find <name>` | Players with this anywhere in their name, and their all-time bests |
| `recent`, `flagged` | The last 30 runs, from everyone or from flagged players |
| `hide <run id>` | Takes one run off every board and brings back the player's best before it |
| `rename <player id> <handle>` | Gives a player another handle |
| `block <player id>`, `unblock <player id>` | Hides or restores a player and everything they post |
| `delete <player id>` | Deletes a player and everything stored about them, for good |

Anything that changes data shows what it will affect and asks first. Boards catch up within a minute.

When two players share a name, boards add a tag such as `#4F2`. It is the last three characters of the player id.

Each best remembers the last ten it replaced, so several fake scores can be hidden in any order. If none are left, the player's next score takes the place, even a lower one. A real score posted while a higher fake was showing isn't kept.

## What is stored

| Data | Kept for |
|---|---|
| Handle, and each player's all-time bests with the ten before each | Until they choose "Remove my scores" |
| Daily bests | 14 days |
| Weekly bests | 8 weeks |
| Runs, so that a ticket works once | 7 days |
| A keyed hash of network, browser family and operating system | 30 days |
| A hash of the browser's random key | Until they choose "Remove my scores" |

The service never stores or logs network addresses or the keys themselves. Cloudflare, which hosts it, handles the addresses to deliver each request. Its database backups can hold removed data for up to 30 days. The browser keeps the key, up to five players, local bests and any runs waiting to be sent.

A new browser that picks a name already used on the same network, browser and system in the last 30 days becomes that player again. That keeps someone who cleared their browser from appearing twice. It also means that a person on the same school or home network can post under a name they saw on a board, though they can't rename or remove the player.

## Security

Please report problems privately, as described in [SECURITY.md](SECURITY.md).
