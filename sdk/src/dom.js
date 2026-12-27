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

// Changes are made at once for people who prefer that, and while a game keeps the scores unseen until its
// results panel opens. Otherwise the panel would open in the middle of one.
const still = (element) =>
  matchMedia('(prefers-reduced-motion: reduce)').matches || getComputedStyle(element).visibility === 'hidden'

export function fade(element, from = 0, to = 1) {
  return still(element) ? null : element.animate({ opacity: [from, to] }, { duration: 140, easing: 'ease-out' })
}

// Makes a change, then lets the box grow or shrink to its new height instead of jumping there.
export function glide(box, change) {
  const { height: before } = getComputedStyle(box)
  box.getAnimations().forEach((animation) => animation.cancel())
  change()
  const { height: after } = getComputedStyle(box)
  if (before === after || after === 'auto' || before === 'auto' || still(box)) return
  box.animate({ height: [before, after], overflow: ['clip', 'clip'] }, { duration: 180, easing: 'ease-out' })
}

// Most games listen for keys and taps on the window. Anything meant for the scores stops here.
// Releases of a tap are let through, so a game never thinks a finger is still down.
const OURS = ['keydown', 'keyup', 'keypress', 'pointerdown', 'mousedown', 'touchstart', 'click', 'input']

export function attach(host) {
  const box = h('div', { class: 'box' })
  host.attachShadow({ mode: 'open' }).append(h('style', {}, css), box)
  for (const type of OURS) host.addEventListener(type, (event) => event.stopPropagation(), { passive: true })
  return box
}

// Ranks are only counted as far as 1,000.
export const rankText = (rank) => (rank > 1000 ? '1,000+' : rank.toLocaleString('en-US'))
