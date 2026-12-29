// The score is one byte of an emulated PC, so it ends at 255. Errors come at least 4 steps apart, a step is a sixth of
// a second, and all of it runs 1/64 faster for every error blocked: 255 of them take at least 41 seconds.
export default [
  { id: 'blocked', name: 'Errors blocked', format: 'count', unit: 'blocked', better: 'high', min: 1, max: 255, minSeconds: 1, maxPerSecond: 10, season: 1 }
]
