// A hunt has one to four fleets. Even the first flagship takes two full flings, which are about 3 seconds. There is no
// slowest: a whale may take all day, and a ticket lasts no longer. A hunt picked up from a save has more on its clock
// than the service has seen, so the game sends only those sailed in one go.
const HUNTS = [
  ['First Blood', 1], ['The Narrows', 2], ['Flash Point', 2], ['The Towpath', 2], ['White Teeth', 3], ['The Gauntlet', 3],
  ['Pilot’s End', 3], ['Downstream', 3], ['A Cold Fuse', 3], ['Iron Choir', 3], ['Dead Reckoning', 4], ['The Last Whaler', 4]
]
const id = (name) => name.toLowerCase().replaceAll('’', '').replaceAll(' ', '-')
const board = ([name, fleets], tide = '') => ({
  id: id(name) + (tide && `-${id(tide)}`), name: name + (tide && `, ${tide}`), format: 'time', better: 'low',
  min: fleets * 1_000, max: 86_400_000, minSeconds: fleets, season: 1
})

export default [...HUNTS.map((hunt) => board(hunt)), ...HUNTS.map((hunt) => board(hunt, 'Black Tide'))]
