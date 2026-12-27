const DAY = 86_400_000

// Room for slow networks in every time check.
export const SLACK_MS = 5000

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)

export function periodKeys(nowMs) {
  const sinceMonday = (new Date(nowMs).getUTCDay() + 6) % 7
  return {
    today: `d:${isoDay(nowMs)}`,
    week: `w:${isoDay(nowMs - sinceMonday * DAY)}`,
    all: 'all'
  }
}

export const boardKey = (board) => `${board.game}/${board.id}@${board.season}`

// Lower is always better, so one index and one comparison serve every board.
export const sortValue = (board, value) => (board.better === 'high' ? -value : value)

export function checkScore(board, value, elapsedMs) {
  if (!Number.isSafeInteger(value)) return 'bad_value'
  if (value < board.min || value > board.max) return 'out_of_range'
  const allowed = elapsedMs + SLACK_MS
  if (allowed < board.minSeconds * 1000) return 'too_fast'
  if (board.format === 'time' && value > allowed) return 'too_fast'
  if (board.maxPerSecond && value > (board.maxPerSecond * allowed) / 1000) return 'too_fast'
  return null
}
