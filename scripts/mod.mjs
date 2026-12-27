// Moderation, run by the owner. It talks to the database directly, so there is no admin page to attack.
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import { games, getBoard } from '../boards/index.js'
import { cleanHandle } from '../service/src/handle.js'
import { boardKey, periodKeys } from '../service/src/rules.js'
import { queryDatabase } from './cloud.mjs'

const USAGE = `Usage: npm run mod -- <command> [--local]

  top <game> <board> [period]  the 50 best on a board: all (the default), week or today
  find <name>                  players with this in their name, and their all-time bests
  recent                       the last 30 runs
  flagged                      the last 30 runs by flagged players
  hide <run id>                take one run off every board, and bring back the best before it
  rename <player id> <handle>  give a player another handle
  block <player id>            hide a player and everything they post
  unblock <player id>          show them again

--local uses the database behind "npm run dev" instead of the live one.`

// Wrangler can't bind values here, so nothing reaches the SQL that hasn't matched one of these
// patterns or passed cleanHandle, which allows no quotes.
function runId(text) {
  if (typeof text !== 'string' || text.length !== 32 || !/^[0-9a-f]+$/.test(text)) throw new Error('A run id is 32 hex characters.')
  return text
}
function playerId(text) {
  if (typeof text !== 'string' || text.length !== 16 || !/^[0-9a-f]+$/.test(text)) throw new Error('A player id is 16 hex characters.')
  return text
}

// Any part of a name, which may be a rude one. No quotes or wildcards.
function namePart(words) {
  const text = words.join(' ').toLowerCase()
  if (!/^[a-z0-9 _-]{1,16}$/.test(text)) throw new Error('A name has 1 to 16 letters, numbers, spaces, _ or -.')
  return text
}

const listBoard = (board, period) => `SELECT b.value, p.handle, datetime(b.achieved_at / 1000, 'unixepoch') AS time,
  p.flagged, p.id AS player, b.run_id AS run
  FROM bests b CROSS JOIN people p ON p.id = b.person_id
  WHERE b.board_key = '${boardKey(board)}' AND b.period = '${period}' AND b.hidden = 0 AND b.blocked = 0
  ORDER BY b.sort_value, b.achieved_at, b.person_id LIMIT 50`

const listPlayers = (text) => `SELECT p.id AS player, p.handle, b.board_key AS board, b.value, b.run_id AS run, p.flagged, p.blocked
  FROM people p LEFT JOIN bests b ON b.person_id = p.id AND b.period = 'all'
  WHERE instr(p.fold, '${text}') > 0 ORDER BY p.fold, p.id, b.board_key LIMIT 50`

const listRuns = (where = '') => `SELECT r.id AS run, datetime(r.created_at / 1000, 'unixepoch') AS time, r.game,
  p.id AS player, p.handle, r.scores, p.flagged, p.blocked
  FROM runs r JOIN people p ON p.id = r.person_id ${where} ORDER BY r.created_at DESC LIMIT 30`

const showPlayer = (id) => `SELECT id, handle, flagged, blocked,
  (SELECT count(*) FROM bests WHERE person_id = people.id) AS board_rows FROM people WHERE id = '${id}'`

const read = (sql) => ({ sql, needsConfirm: false })
const change = (preview, sql) => ({ sql, preview, needsConfirm: true })

const COMMANDS = new Map([
  ['top', {
    words: 3,
    build([game, id, period = 'all'], now) {
      const board = getBoard(game, id)
      if (!board) {
        const names = Object.values(games).flat().map((known) => `${known.game} ${known.id}`)
        throw new Error(`Which board? ${names.join(', ')}`)
      }
      const periods = periodKeys(now)
      if (!Object.hasOwn(periods, period)) throw new Error('The period is all, week or today.')
      return read(listBoard(board, periods[period]))
    }
  }],
  ['find', { words: Infinity, build: (words) => read(listPlayers(namePart(words))) }],
  ['recent', { words: 0, build: () => read(listRuns()) }],
  ['flagged', { words: 0, build: () => read(listRuns('WHERE p.flagged = 1')) }],
  ['hide', {
    words: 1,
    build([text]) {
      const id = runId(text)
      return change(
        `SELECT b.board_key AS board, b.period, p.handle, b.value AS now,
           iif(b.run_id = '${id}', coalesce(b.earlier ->> '$[#-1].value', 'off the board'), b.value) AS after
         FROM bests b JOIN people p ON p.id = b.person_id
         WHERE b.run_id = '${id}' OR instr(b.earlier, '${id}') > 0`,
        // First where a better score has replaced it, then where it is the best.
        `UPDATE bests SET earlier = (SELECT json_group_array(json(e.value)) FROM json_each(bests.earlier) e WHERE e.value ->> 'run' <> '${id}')
           WHERE instr(earlier, '${id}') > 0;
         UPDATE bests SET
           value = coalesce(earlier ->> '$[#-1].value', value),
           sort_value = coalesce(earlier ->> '$[#-1].sort', sort_value),
           achieved_at = coalesce(earlier ->> '$[#-1].at', achieved_at),
           run_id = coalesce(earlier ->> '$[#-1].run', run_id),
           hidden = json_array_length(earlier) = 0,
           earlier = json_remove(earlier, '$[#-1]')
           WHERE run_id = '${id}'`
      )
    }
  }],
  ['rename', {
    words: Infinity, // a handle can contain spaces
    build([text, ...words]) {
      const id = playerId(text)
      const cleaned = cleanHandle(words.join(' '))
      if (!cleaned.ok) throw new Error('That handle would be refused.')
      return change(showPlayer(id), `UPDATE people SET handle = '${cleaned.handle}', fold = '${cleaned.fold}' WHERE id = '${id}'`)
    }
  }],
  ['block', { words: 1, build: ([text]) => setBlocked(playerId(text), 1) }],
  ['unblock', { words: 1, build: ([text]) => setBlocked(playerId(text), 0) }]
])

const setBlocked = (id, blocked) =>
  change(showPlayer(id), `UPDATE people SET blocked = ${blocked} WHERE id = '${id}'; UPDATE bests SET blocked = ${blocked} WHERE person_id = '${id}'`)

export function buildCommand([name, ...words], now = Date.now()) {
  const command = COMMANDS.get(name)
  if (!command) throw new Error(name ? `Unknown command: ${name}` : 'Which command?')
  if (words.length > command.words) throw new Error(`Too many words after ${name}.`)
  return command.build(words, now)
}

async function confirm(question) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await prompt.question(`${question} [y/N] `)
  prompt.close()
  return /^y(es)?$/i.test(answer.trim())
}

async function main(argv) {
  const local = argv.includes('--local')
  let command
  try {
    command = buildCommand(argv.filter((word) => word !== '--local'))
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`)
    return 1
  }
  if (command.needsConfirm) {
    const rows = queryDatabase(command.preview, { local })
    if (rows.length === 0) {
      console.error('Nothing matches that id.')
      return 1
    }
    console.table(rows)
    if (!(await confirm('Change this?'))) {
      console.log('Nothing changed.')
      return 0
    }
  }
  const rows = queryDatabase(command.sql, { local })
  if (command.needsConfirm) console.log('Done. Boards catch up within a minute.')
  else if (rows.length === 0) console.log('Nothing to show.')
  else console.table(rows)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exitCode = await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    return 1
  })
