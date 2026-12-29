// A round lasts 45 seconds. Waiting in a corner where fish appear can bring in thousands of votes, and anyone may
// find that out, so this is far more than usual play makes.
export default [
  { id: 'votes', name: 'Most votes', format: 'points', better: 'high', min: 1, max: 8_000, minSeconds: 40, season: 1 }
]
