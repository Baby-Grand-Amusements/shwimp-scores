const whole = (value) => value.toLocaleString('en-US')

export function formatScore(board, value) {
  switch (board.format) {
    case 'time': {
      // Whole tenths, cut off rather than rounded, so a time never looks better than it was.
      const tenths = Math.floor(value / 100)
      const minutes = Math.floor(tenths / 600)
      const seconds = Math.floor((tenths % 600) / 10)
      return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths % 10}`
    }
    case 'cash':
      return `${value < 0 ? '−' : ''}$${whole(Math.abs(value))}`
    case 'count':
      return `${whole(value)} ${board.unit}`
    case 'stage':
      return board.labels[value] ?? String(value)
    default:
      return whole(value)
  }
}
