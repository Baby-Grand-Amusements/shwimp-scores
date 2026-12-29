// Every crossing is a race against a ferry that leaves after 90 seconds, so a time never goes past that. A street has
// a bend every 1,000 paces and nothing does more than 473 in a second, not even in a grave cut. The dawn service has
// streets of its own.
const STREETS = [
  ['Daisy Hill', 18], ['Chapel Steps', 19], ['Mourning Market', 19], ['Wakewater Quay', 19], ['Bellringer’s Bend', 19],
  ['Widow’s Walk', 20], ['The Cinder Mill', 20], ['Pallbearer Pass', 20], ['The Last Mile', 21]
]
const DAWN = [
  ['Sunrise Garden', 22], ['Angel’s Landing', 22], ['Petal Parade', 22], ['River of Souls', 22], ['Matins', 22],
  ['Windfall', 22], ['Ember Lane', 22], ['Snowblind', 22], ['First Light', 23]
]
const id = (name) => name.toLowerCase().replaceAll('’', '').replaceAll(' ', '-')
const board = ([name, bends], service = '') => ({
  id: id(name) + (service && `-${service}`), name: name + (service && `, ${service}`), format: 'time', better: 'low',
  min: bends * 2_000, max: 90_100, minSeconds: bends * 2, season: 1
})

export default [...STREETS.map((street) => board(street)), ...STREETS.map((street) => board(street, 'night')), ...DAWN.map((street) => board(street))]
