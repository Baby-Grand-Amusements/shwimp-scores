// A bot got 32 townsfolk and 28 seafolk through the last tide. Twelve tides leave no room for many more.
// A saved town can be picked up again right before that tide, so a round may take only seconds.
export default [
  { id: 'town', name: 'Townsfolk', format: 'count', unit: 'townsfolk', better: 'high', min: 1, max: 200, minSeconds: 1, season: 1 },
  { id: 'sea', name: 'Seafolk', format: 'count', unit: 'seafolk', better: 'high', min: 1, max: 200, minSeconds: 1, season: 1 }
]
