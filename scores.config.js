// The live service at https://scores.shwimp.dev. The boards are in boards/.
import { games } from './boards/index.js'
import { forService } from './boards/service.js'

/** @type {import('@scorecade/cloudflare').ServiceConfig} */
export default {
  sites: ['https://baby-grand-amusements.github.io', 'https://dills122.github.io', 'https://shwimp.dev'],
  // The games can be downloaded and opened from disk.
  offlineCopies: true,
  reservedNames: ['dills122', 'shwimpdev', 'shwimpofficial'],
  games: Object.fromEntries(
    Object.entries(games).filter(([, boards]) => !boards.some(({ dev }) => dev)).map(([game, boards]) => [game, forService(boards)])
  )
}
