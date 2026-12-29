import demo from './demo.js'
import dills122CoreDump from './dills122-core-dump.js'
import dills122GreatIndoors from './dills122-great-indoors.js'
import dills122SixFeetDownhill from './dills122-six-feet-downhill.js'
import dills122SlackWater from './dills122-slack-water.js'
import dills122SnipShop from './dills122-snip-shop.js'
import dills122TharSheBlowsBack from './dills122-thar-she-blows-back.js'
import dills122TheNinthLife from './dills122-the-ninth-life.js'
import midnightZoomies from './midnight-zoomies.js'
import pulseDrive from './pulse-drive.js'
import shwimpActCasual from './shwimp-act-casual.js'
import shwimpBaitAndBallot from './shwimp-bait-and-ballot.js'
import shwimpOneAdult from './shwimp-one-adult.js'
import shwimpShoveCity from './shwimp-shove-city.js'
import shwimpSwingVote from './shwimp-swing-vote.js'
import shwimpWideAppeal from './shwimp-wide-appeal.js'
import shwimpsMidnightBakery from './shwimps-midnight-bakery.js'
import shwimpsMovingCompany from './shwimps-moving-company.js'
import shwimpsSnowTaxi from './shwimps-snow-taxi.js'
import violetOrbitPop from './violet-orbit-pop.js'

const define = (game, boards) => [game, boards.map((board) => ({ game, ...board }))]

export const games = Object.fromEntries([
  define('dills122-core-dump', dills122CoreDump),
  define('dills122-great-indoors', dills122GreatIndoors),
  define('dills122-six-feet-downhill', dills122SixFeetDownhill),
  define('dills122-slack-water', dills122SlackWater),
  define('dills122-snip-shop', dills122SnipShop),
  define('dills122-thar-she-blows-back', dills122TharSheBlowsBack),
  define('dills122-the-ninth-life', dills122TheNinthLife),
  define('midnight-zoomies', midnightZoomies),
  define('pulse-drive', pulseDrive),
  define('shwimp-act-casual', shwimpActCasual),
  define('shwimp-bait-and-ballot', shwimpBaitAndBallot),
  define('shwimp-one-adult', shwimpOneAdult),
  define('shwimp-shove-city', shwimpShoveCity),
  define('shwimp-swing-vote', shwimpSwingVote),
  define('shwimp-wide-appeal', shwimpWideAppeal),
  define('shwimps-midnight-bakery', shwimpsMidnightBakery),
  define('shwimps-moving-company', shwimpsMovingCompany),
  define('shwimps-snow-taxi', shwimpsSnowTaxi),
  define('violet-orbit-pop', violetOrbitPop),
  define('demo', demo)
])

export function getBoard(game, id) {
  if (!Object.hasOwn(games, game)) return null
  return games[game].find((board) => board.id === id) ?? null
}
