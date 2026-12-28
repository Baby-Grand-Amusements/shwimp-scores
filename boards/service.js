// A game's boards the way Scorecade's service takes them: by id, with the limits on their own.
export const forService = (boards) => ({
  boards: Object.fromEntries(boards.map(({ id, name, format, better, unit, labels, min, season }) =>
    [id, { name, format, better, min, season, ...(unit && { unit }), ...(labels && { labels }) }])),
  limits: Object.fromEntries(boards.map(({ id, max, minSeconds, maxPerSecond }) =>
    [id, { max, minSeconds, ...(maxPerSecond && { maxPerSecond }) }]))
})
