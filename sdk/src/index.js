import { boardElement } from './board-element.js'
import { createScores } from './client.js'
import { entryElement } from './entry-element.js'

const made = new Map()

// One object per game, so the game's own code and the components share it.
export function create({ game, ...options } = {}) {
  if (!made.has(game)) made.set(game, createScores({ game, ...options }))
  return made.get(game)
}

const registry = globalThis.customElements
if (registry && !registry.get('score-board')) {
  registry.define('score-board', boardElement(create))
  registry.define('score-entry', entryElement(create))
}
