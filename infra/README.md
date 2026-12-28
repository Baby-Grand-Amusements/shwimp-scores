# Deploying

Run everything from the repository root, on your own computer. **Never check out or run someone else's branch in that folder:** its tests and build would run beside your token and the state file. Review it on GitHub, or in another copy without them. Changing the live service only works from committed code that is on `main`.

The OpenTofu state is created there on the first deploy, and losing it means importing every resource by hand.

You need Node.js 22.19 or newer and OpenTofu 1.8 or newer.

## The token

Create a Cloudflare API token with these permissions, and nothing more:

| Scope | Permission |
|---|---|
| Account | Workers Scripts: Edit |
| Account | D1: Edit |
| Zone, `shwimp.dev` only | Workers Routes: Edit |
| Zone, `shwimp.dev` only | DNS: Edit |

Copy `.env.example` to `.env` and fill in the token, the account ID and the zone ID. Leave the name and the domain as they are. Git ignores `.env`.

## First deploy

1. Check that `scores.shwimp.dev` has no DNS record yet. Cloudflare refuses the address if it already has a CNAME.
2. Run the deploy:

   ```bash
   npm run deploy
   ```

   It installs the committed packages afresh, runs the tests, builds, creates the database, creates the tables, then creates everything else and checks the result. It stops to ask three times: before the database, before the tables, and before the rest. Read each one before you say yes.
3. Read the checks at the end. All four should pass. If **the rate limiter works** fails, the limiter isn't available on this plan. Don't connect a game until recent runs are counted in the database instead.
   If it says this computer can't find the address, your network is probably still repeating that it didn't exist before the deploy. Wait half an hour and run `npm run check`.
4. Commit `infra/.terraform.lock.hcl`, which pins the provider versions.
5. Back up the state (below).

Later deploys use the same command. An `.env` from before Scorecade needs two more lines first, `SCORES_NAME` and `SCORES_DOMAIN`, copied from `.env.example`.

`npm run plan` shows what would change without changing it. `npm run check` repeats the checks. It slows your own connection down for a minute.

## The state file

`infra/terraform.tfstate` holds the secret that signs runs. Keep a private backup, such as an attachment in a password manager, and never commit it. Git ignores it.

If the secret leaks, replace it:

1. In `infra/main.tf`, take `prevent_destroy` out of `random_password.signing`, and put in `keepers = { replaced = "2027-01-31" }` with today's date.
2. Commit that to `main` and run `npm run deploy`.
3. Put `prevent_destroy` back and commit it.

Runs in progress at that moment stay on the players' devices, and returning players aren't recognized by their connection until they post again. Boards and handles are unaffected.

## Roll back

Check out the last good commit on `main`, then run `npm ci --ignore-scripts` and `npm run deploy`. Changes to the tables never remove anything, so an older version still runs against the database. That includes the service from before Scorecade, up to commit `a175521`, which works with the same database, secret and `.env`. Delete `.local` and `demo/.local` before deploying that one, because they count as uncommitted there.

To undo damage to the data, use D1's Time Travel in the Cloudflare dashboard or through Wrangler. It replaces the whole database with an earlier copy.

## The free plan's daily limits

These are shared with everything else in the account, and reset at midnight UTC.

| Limit | What uses it |
|---|---|
| 100,000 requests | Every request, even one the Worker refuses. An open board makes about 120 an hour |
| 5 million database rows read | Working out ranks, and a few hundred for a new player with a popular name. One post to one board reads up to about 3,000 rows, once 1,000 players are ahead in every period. That is about 1,600 such posts a day |
| 100,000 database rows written | Up to about 14 for each post to one board, so about 7,000 posts a day |

If one runs out, games fall back to local bests until the reset. Anything else in the account that uses a Worker or D1 stops too. Cloudflare's dashboard shows how much of each is used. If ordinary play gets close, move to the paid plan.

## If someone floods it

The Worker slows down players, connections and networks that send too much, but one steady script can still use up a day's allowance.

To stop most of a flood before it counts, add a rate-limiting rule for the service's address to the zone, and take it out again when the flood is over. A strict one can block a full classroom too. After that, the options are the paid plan or a separate account.
