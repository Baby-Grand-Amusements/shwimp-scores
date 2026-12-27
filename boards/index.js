import demo from './demo.js'
import midnightZoomies from './midnight-zoomies.js'
import shwimpsSnowTaxi from './shwimps-snow-taxi.js'

const define = (game, boards) => [game, boards.map((board) => ({ game, ...board }))]

export const games = Object.fromEntries([
  define('midnight-zoomies', midnightZoomies),
  define('shwimps-snow-taxi', shwimpsSnowTaxi),
  define('demo', demo)
])

export function getBoard(game, id) {
  if (!Object.hasOwn(games, game)) return null
  return games[game].find((board) => board.id === id) ?? null
}
