// A shift has a fixed number of treats, spills and yarn: at most 2,825 coins, or 3,550 in Late rush.
export default [
  { id: 'cozy', name: 'Cozy shift', format: 'points', better: 'high', min: 1, max: 6_000, minSeconds: 8, season: 1 },
  { id: 'rush', name: 'Late rush', format: 'points', better: 'high', min: 1, max: 6_000, minSeconds: 10, season: 1 }
]
