// No route has more than 584 votes in it, and driving one takes at least 50 seconds.
export default [
  { id: 'votes', name: 'Top candidates', format: 'points', better: 'high', min: 1, max: 1_000, minSeconds: 40, season: 1 }
]
