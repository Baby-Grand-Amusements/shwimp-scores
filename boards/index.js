import demo from './demo.js'
import midnightZoomies from './midnight-zoomies.js'
import pulseDrive from './pulse-drive.js'
import shwimpsMidnightBakery from './shwimps-midnight-bakery.js'
import shwimpsMovingCompany from './shwimps-moving-company.js'
import shwimpsSnowTaxi from './shwimps-snow-taxi.js'

const define = (game, boards) => [game, boards.map((board) => ({ game, ...board }))]

export const games = Object.fromEntries([
  define('midnight-zoomies', midnightZoomies),
  define('pulse-drive', pulseDrive),
  define('shwimps-midnight-bakery', shwimpsMidnightBakery),
  define('shwimps-moving-company', shwimpsMovingCompany),
  define('shwimps-snow-taxi', shwimpsSnowTaxi),
  define('demo', demo)
])

export function getBoard(game, id) {
  if (!Object.hasOwn(games, game)) return null
  return games[game].find((board) => board.id === id) ?? null
}
