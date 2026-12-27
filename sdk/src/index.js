import { createScores } from './client.js'

const made = new Map()

// One object per game, so the game's own code and the components share it.
export function create({ game, ...options } = {}) {
  if (!made.has(game)) made.set(game, createScores({ game, ...options }))
  return made.get(game)
}
