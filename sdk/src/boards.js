import { games } from '../../boards/index.js'

// What the library knows about each board. The limits stay on the server.
// The build replaces this file with the finished list (see scripts/build.mjs).
export const listBoards = ({ dev }) =>
  Object.fromEntries(
    Object.entries(games)
      .map(([game, boards]) => [game, boards.filter((board) => dev || !board.dev)])
      .filter(([, boards]) => boards.length > 0)
      .map(([game, boards]) => [
        game,
        boards.map(({ id, name, format, better, unit, labels, min, season }) => ({ id, name, format, better, unit, labels, min, season }))
      ])
  )

export const boards = listBoards({ dev: true })
