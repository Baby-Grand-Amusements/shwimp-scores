import { games } from '../../boards/index.js'

// The games that still use this library. All others have Scorecade, which brings no boards of its own.
const USERS = ['midnight-zoomies', 'shwimps-midnight-bakery', 'shwimps-moving-company', 'shwimps-snow-taxi', 'demo']

// What the library knows about each board. The limits stay on the server.
// The build replaces this file with the finished list (see scripts/build.mjs).
export const listBoards = ({ dev }) =>
  Object.fromEntries(
    USERS
      .map((game) => [game, games[game].filter((board) => dev || !board.dev)])
      .filter(([, boards]) => boards.length > 0)
      .map(([game, boards]) => [
        game,
        boards.map(({ id, name, format, better, unit, labels, min, season }) => ({ id, name, format, better, unit, labels, min, season }))
      ])
  )

export const boards = listBoards({ dev: true })
