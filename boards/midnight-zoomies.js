// Limits leave generous headroom over the game's own scoring rules.
// Refusing a real score is worse than accepting a fake one.
export default [
  { id: 'classic', name: 'Classic', format: 'points', better: 'high', min: 50, max: 300_000, minSeconds: 60, season: 1 },
  { id: 'cart-attack', name: 'Cart Attack', format: 'points', better: 'high', min: 50, max: 200_000, minSeconds: 40, season: 1 },
  { id: 'soda-slide', name: 'Soda Slide', format: 'points', better: 'high', min: 50, max: 200_000, minSeconds: 40, season: 1 },
  { id: 'pinball-panic', name: 'Pinball Panic', format: 'points', better: 'high', min: 50, max: 200_000, minSeconds: 40, season: 1 }
]
