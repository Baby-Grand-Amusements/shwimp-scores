// A bot that never puts a paw wrong gets everyone home in about 6.4 seconds, for up to 2,400 coins.
// There is no slowest: one time out of range would refuse the coins as well. A ticket lasts a day.
export default [
  { id: 'coins', name: 'Coins', format: 'points', better: 'high', min: 1, max: 5_000, minSeconds: 5, season: 1 },
  { id: 'time', name: 'Fastest ride', format: 'time', better: 'low', min: 5_000, max: 86_400_000, minSeconds: 5, season: 1 }
]
