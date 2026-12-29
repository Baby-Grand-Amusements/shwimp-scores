// Only a win counts, and Walter takes 36.8 seconds by day and 27.4 at night. At top speed all the way it would be 15.9.
export default [
  { id: 'day', name: 'Day race', format: 'time', better: 'low', min: 10_000, max: 75_000, minSeconds: 10, season: 1 },
  { id: 'night', name: 'Night race', format: 'time', better: 'low', min: 10_000, max: 75_000, minSeconds: 10, season: 1 }
]
