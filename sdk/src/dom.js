import { css } from './styles.js'

export const Element = globalThis.HTMLElement ?? class {}

export const NAPPING = 'Scores are napping. Your best still counts here.'

// Builds one element. Text always goes in as text, never as HTML.
export function h(name, props = {}, ...children) {
  const element = document.createElement(name)
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value)
    else if (typeof value === 'boolean') element.toggleAttribute(key, value)
    else element.setAttribute(key, value)
  }
  element.append(...children)
  return element
}

// Most games listen for keys and taps on the window. Anything meant for the scores stops here.
// Releases of a tap are let through, so a game never thinks a finger is still down.
const OURS = ['keydown', 'keyup', 'keypress', 'pointerdown', 'mousedown', 'touchstart', 'click']

export function attach(host) {
  const box = h('div', { class: 'box' })
  host.attachShadow({ mode: 'open' }).append(h('style', {}, css), box)
  for (const type of OURS) host.addEventListener(type, (event) => event.stopPropagation(), { passive: true })
  return box
}

// Ranks are only counted as far as 1,000.
export const rankText = (rank) => (rank > 1000 ? '1,000+' : rank.toLocaleString('en-US'))
