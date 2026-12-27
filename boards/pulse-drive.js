// Scoring speeds up for as long as a run lasts: waves pay more each time, and Encore has no top level.
// A bot that can't be hit averages 4,000 points a second in its first minute and 122,000 over five hours.
export default [
  { id: 'score', name: 'High score', format: 'points', better: 'high', min: 1, max: 100_000_000_000, minSeconds: 5, maxPerSecond: 1_000_000, season: 1 }
]
