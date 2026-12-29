// A perfect heist pays 2,350 at the hotel, 2,400 at the aquarium, 3,485 on the train and 2,975 at the opera.
// The quickest takes about 27 seconds. "More time" only makes one longer.
const heist = (id, name, max, minSeconds) => ({ id, name, format: 'points', better: 'high', min: 1, max, minSeconds, season: 1 })

export default [
  heist('hotel', 'Grand Marigold Hotel', 5_000, 20),
  heist('aquarium', 'Aquarium', 5_000, 20),
  heist('rail', 'Midnight Express', 7_000, 25),
  heist('opera', 'Royal Opera', 6_000, 15)
]
