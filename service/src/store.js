import { randomHex } from './identity.js'
import { boardKey, periodKeys, sortValue } from './rules.js'

const DAY = 86_400_000
const RECONNECT_MS = 30 * DAY
const NEW_PLAYERS_A_DAY = 8
const SAME_NAME = 200

const PERIODS = ['today', 'week', 'all']

// How many replaced bests each row remembers.
const EARLIER = 10

// A player's rank: one more than the visible rows that beat theirs, counting no further than 1,000.
const rank = (board, period, person) => `(1 + (SELECT count(*) FROM (
  SELECT 1 FROM bests b
  WHERE b.board_key = ${board} AND b.period = ${period} AND b.hidden = 0 AND b.blocked = 0 AND b.person_id <> ${person}
    AND (b.sort_value, b.achieved_at, b.person_id) < (
      SELECT sort_value, achieved_at, person_id FROM bests
      WHERE board_key = ${board} AND period = ${period} AND person_id = ${person})
  LIMIT 1000)))`

const toPlayer = (row, keyHash) => ({
  id: row.id,
  handle: row.handle,
  tag: tagOf(row.id),
  owner: row.owner_key === keyHash,
  blocked: row.blocked === 1
})

const tagOf = (id) => id.slice(-3).toUpperCase()

export function createStore(db) {
  const sql = (text, ...values) => db.prepare(text).bind(...values)

  const seen = (conn, personId, now) =>
    sql(
      `INSERT INTO connections (conn, person_id, seen_at) VALUES (?, ?, ?)
       ON CONFLICT (conn, person_id) DO UPDATE SET seen_at = excluded.seen_at`,
      conn, personId, now
    )

  const personRow = (keyHash) =>
    sql(
      `SELECT p.id, p.handle, p.fold, p.owner_key, p.blocked
       FROM browsers w JOIN people p ON p.id = w.person_id WHERE w.key_hash = ?`,
      keyHash
    ).first()

  async function findPlayer(keyHash) {
    const row = await personRow(keyHash)
    return row && toPlayer(row, keyHash)
  }

  const addPerson = ({ id, keyHash, handle, fold, conn, now }) =>
    sql(
      `INSERT INTO people (id, handle, fold, owner_key, conn, created_at, flagged)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6,
         (SELECT count(*) FROM (SELECT 1 FROM people WHERE conn = ?5 AND created_at > ?6 - ${DAY} LIMIT ${NEW_PLAYERS_A_DAY})) >= ${NEW_PLAYERS_A_DAY})`,
      id, handle, fold, keyHash, conn, now
    )

  // Someone who cleared their browser data and typed the same handle from the same connection.
  // D1 bills by rows read, so this looks at a set number of players with that name, not at everyone
  // who ever used the connection.
  const returning = ({ fold, conn, now }) =>
    sql(
      `SELECT p.id FROM (SELECT id FROM people WHERE fold = ? LIMIT ${SAME_NAME}) p
       CROSS JOIN connections c ON c.person_id = p.id AND c.conn = ?
       WHERE c.seen_at >= ? ORDER BY c.seen_at DESC LIMIT 1`,
      fold, conn, now - RECONNECT_MS
    ).first()

  async function setHandle(request) {
    const { keyHash, handle, fold, conn, fresh, now } = request
    const answer = async (joined) => ({ ...(await findPlayer(keyHash)), joined })
    const current = await personRow(keyHash)

    if (current) {
      const owner = current.owner_key === keyHash
      if (!owner && current.fold === fold) return answer(true)
      if (owner) {
        await db.batch([
          sql('UPDATE people SET handle = ?, fold = ? WHERE id = ?', handle, fold, current.id),
          seen(conn, current.id, now)
        ])
        return answer(false)
      }
      const id = randomHex(8)
      await db.batch([
        addPerson({ ...request, id }),
        sql('UPDATE browsers SET person_id = ? WHERE key_hash = ?', id, keyHash),
        seen(conn, id, now)
      ])
      return answer(false)
    }

    const known = fresh ? null : await returning(request)
    const id = known?.id ?? randomHex(8)
    try {
      await db.batch([
        // First, so that a second request from the same browser undoes everything after it.
        sql('INSERT INTO browsers (key_hash, person_id) VALUES (?, ?)', keyHash, id),
        ...(known ? [] : [addPerson({ ...request, id })]),
        seen(conn, id, now)
      ])
    } catch (error) {
      if (await personRow(keyHash)) return setHandle(request)
      throw error
    }
    return answer(Boolean(known))
  }

  async function saveRun({ runId, game, player, conn, scores, now }) {
    const periods = periodKeys(now)
    const statements = [
      // A plain insert: if this run was already saved, the whole batch is undone.
      sql(
        'INSERT INTO runs (id, person_id, game, created_at, scores) VALUES (?, ?, ?, ?, ?)',
        runId, player.id, game, now,
        JSON.stringify(Object.fromEntries(scores.map(({ board, value }) => [board.id, value])))
      )
    ]
    for (const { board, value } of scores)
      for (const period of PERIODS)
        statements.push(
          sql(
            `INSERT INTO bests (board_key, period, person_id, value, sort_value, achieved_at, run_id, blocked)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, (SELECT blocked FROM people WHERE id = ?3))
             ON CONFLICT (board_key, period, person_id) DO UPDATE SET
               value = excluded.value, sort_value = excluded.sort_value, achieved_at = excluded.achieved_at,
               run_id = excluded.run_id, hidden = 0, blocked = excluded.blocked,
               earlier = iif(bests.hidden = 1, bests.earlier, json_insert(
                 iif(json_array_length(bests.earlier) < ${EARLIER}, bests.earlier, json_remove(bests.earlier, '$[0]')),
                 '$[#]', json_object('value', bests.value, 'sort', bests.sort_value, 'at', bests.achieved_at, 'run', bests.run_id)))
             WHERE excluded.sort_value < bests.sort_value OR bests.hidden = 1`,
            boardKey(board), periods[period], player.id, value, sortValue(board, value), now, runId
          )
        )
    statements.push(seen(conn, player.id, now))

    // ?1 run, ?2 player, ?3–?5 periods, then an id and a key for each board.
    const parts = scores.map((_, index) => {
      const [name, key] = [`?${6 + index * 2}`, `?${7 + index * 2}`]
      return `${name}, json_object(
        'today', ${rank(key, '?3', '?2')}, 'week', ${rank(key, '?4', '?2')}, 'all', ${rank(key, '?5', '?2')},
        'newBest', json(iif(EXISTS (SELECT 1 FROM bests
          WHERE board_key = ${key} AND period = ?5 AND person_id = ?2 AND run_id = ?1), 'true', 'false')))`
    })
    statements.push(
      sql(
        `UPDATE runs SET result = json_object('boards', json_object(${parts.join(', ')})) WHERE id = ?1`,
        runId, player.id, periods.today, periods.week, periods.all,
        ...scores.flatMap(({ board }) => [board.id, boardKey(board)])
      )
    )

    const stored = () => sql('SELECT person_id, result FROM runs WHERE id = ?', runId).first()
    try {
      await db.batch(statements)
    } catch (error) {
      const earlier = await stored()
      if (!earlier) throw error
      if (earlier.person_id !== player.id) return { error: 'ticket_used' }
      return { result: JSON.parse(earlier.result) }
    }
    return { result: JSON.parse((await stored()).result) }
  }

  // The CROSS JOIN keeps SQLite walking the ranking index in order.
  async function top({ board, period, limit, now }) {
    const { results } = await sql(
      `SELECT p.id, p.handle, b.value FROM bests b CROSS JOIN people p ON p.id = b.person_id
       WHERE b.board_key = ? AND b.period = ? AND b.hidden = 0 AND b.blocked = 0
       ORDER BY b.sort_value, b.achieved_at, b.person_id LIMIT ?`,
      boardKey(board), periodKeys(now)[period], limit
    ).all()
    return results.map(({ id, handle, value }, index) => ({ rank: index + 1, id, handle, tag: tagOf(id), value }))
  }

  // Hidden and blocked players still see their own row, so nothing tells them they were caught.
  const standing = ({ board, period, playerId, now }) =>
    sql(
      `SELECT ${rank('?1', '?2', '?3')} AS rank, value FROM bests
       WHERE board_key = ?1 AND period = ?2 AND person_id = ?3`,
      boardKey(board), periodKeys(now)[period], playerId
    ).first()

  async function forget(keyHash) {
    const person = await personRow(keyHash)
    if (!person) return
    if (person.owner_key !== keyHash) {
      await sql('DELETE FROM browsers WHERE key_hash = ?', keyHash).run()
      return
    }
    await db.batch([
      sql('DELETE FROM bests WHERE person_id = ?', person.id),
      sql('UPDATE runs SET person_id = NULL, scores = NULL, result = NULL WHERE person_id = ?', person.id),
      sql('DELETE FROM connections WHERE person_id = ?', person.id),
      sql('DELETE FROM browsers WHERE person_id = ?', person.id),
      sql('DELETE FROM people WHERE id = ?', person.id)
    ])
  }

  async function cleanup(now) {
    const { today } = periodKeys(now - 14 * DAY)
    const week = periodKeys(now - 56 * DAY).today.replace('d:', 'w:')
    await db.batch([
      sql('DELETE FROM runs WHERE created_at < ?', now - 7 * DAY),
      sql('DELETE FROM connections WHERE seen_at < ?', now - 30 * DAY),
      sql('UPDATE people SET conn = NULL WHERE conn IS NOT NULL AND created_at < ?', now - 30 * DAY),
      sql("DELETE FROM bests WHERE period >= 'd:' AND period < ?", today),
      sql("DELETE FROM bests WHERE period >= 'w:' AND period < ?", week)
    ])
  }

  return { findPlayer, setHandle, saveRun, top, standing, forget, cleanup }
}
