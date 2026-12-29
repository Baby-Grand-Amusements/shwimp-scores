// Only a win counts: the seconds left, reporters caked and photos avoided. Caking all five every time they are back
// would make 8,800 by day and 6,630 at night. Winning takes at least 9 seconds.
export default [
  { id: 'day', name: 'Day shift', format: 'points', better: 'high', min: 1, max: 15_000, minSeconds: 8, season: 1 },
  { id: 'night', name: 'Night shift', format: 'points', better: 'high', min: 1, max: 12_000, minSeconds: 8, season: 1 }
]
