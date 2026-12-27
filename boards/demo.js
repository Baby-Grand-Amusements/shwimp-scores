// One board per format, for the demo page and tests. Never served in production.
export default [
  { id: 'points', name: 'Points', format: 'points', better: 'high', min: 1, max: 1_000_000, minSeconds: 1, season: 1, dev: true },
  { id: 'time', name: 'Fastest lap', format: 'time', better: 'low', min: 1_000, max: 3_600_000, minSeconds: 1, season: 1, dev: true },
  { id: 'cash', name: 'Tips', format: 'cash', better: 'high', min: -10_000, max: 100_000, minSeconds: 1, season: 1, dev: true },
  { id: 'count', name: 'Rounds', format: 'count', unit: 'cleared', better: 'high', min: 1, max: 1_000, minSeconds: 1, season: 1, dev: true },
  {
    id: 'stage', name: 'Furthest', format: 'stage', labels: ['Dusk', 'Mire', 'Hollow', 'Crown'],
    better: 'high', min: 0, max: 3, minSeconds: 1, season: 1, dev: true
  },
  { id: 'endless', name: 'Endless', format: 'points', better: 'high', min: 1, max: 1_000_000, minSeconds: 1, maxPerSecond: 100, season: 1, dev: true }
]
