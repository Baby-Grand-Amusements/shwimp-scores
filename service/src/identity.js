const TICKET_MS = 86_400_000

const encoder = new TextEncoder()
const toHex = (bytes) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
const toBase64Url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const fromBase64Url = (text) =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0))

export const randomHex = (bytes) => toHex(crypto.getRandomValues(new Uint8Array(bytes)))

const hmacKey = (secret) =>
  crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])

export const validKey = (key) => typeof key === 'string' && key.length === 32 && /^[0-9a-f]+$/.test(key)

export const hashKey = async (key) => toHex(await crypto.subtle.digest('SHA-256', encoder.encode(key)))

// One household or phone usually holds a whole IPv6 /64, so only the first four groups count.
function network(ip) {
  const address = (ip ?? '').toLowerCase()
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return mapped[1]
  if (!address.includes(':')) return address
  const [head, tail] = address.split('::')
  const before = head ? head.split(':') : []
  const after = tail ? tail.split(':') : []
  const middle = tail === undefined ? [] : Array(Math.max(0, 8 - before.length - after.length)).fill('0')
  return [...before, ...middle, ...after].slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')
}

const firstMatch = (text, table) => table.find(([, test]) => test.test(text))?.[0] ?? 'other'

const browser = (userAgent) =>
  firstMatch(userAgent, [
    ['edge', /Edg(e|A|iOS)?\//],
    ['opera', /OPR\//],
    ['samsung', /SamsungBrowser\//],
    ['firefox', /Firefox\/|FxiOS\//],
    ['chrome', /Chrome\/|CriOS\//],
    ['safari', /Safari\//]
  ])

const system = (userAgent) =>
  firstMatch(userAgent, [
    ['ios', /iPhone|iPad|iPod/],
    ['android', /Android/],
    ['windows', /Windows/],
    ['chromeos', /CrOS/],
    ['mac', /Mac OS X|Macintosh/],
    ['linux', /Linux/]
  ])

const keyedHash = async (secret, text) =>
  toHex(await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(text)))

export function connectionHash(secret, { ip, userAgent }) {
  const agent = userAgent ?? ''
  return keyedHash(secret, `connection:${network(ip)}|${browser(agent)}|${system(agent)}`)
}

// Only for counting requests, never stored. The caller picks their browser name, but not their address.
export const networkHash = (secret, ip) => keyedHash(secret, `network:${network(ip)}`)

export async function issueTicket(secret, { game, now }) {
  const body = toBase64Url(encoder.encode(JSON.stringify({ v: 1, id: randomHex(16), g: game, t: now })))
  return `${body}.${toBase64Url(await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(body)))}`
}

export async function readTicket(secret, ticket, now) {
  const invalid = { error: 'ticket_invalid' }
  const parts = typeof ticket === 'string' ? ticket.match(/^([\w-]+)\.([\w-]+)$/) : null
  if (!parts) return invalid
  try {
    const signature = fromBase64Url(parts[2])
    if (!(await crypto.subtle.verify('HMAC', await hmacKey(secret), signature, encoder.encode(parts[1])))) return invalid
    const { v, id, g: game, t: issuedAt } = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1])))
    if (v !== 1) return invalid
    return now - issuedAt > TICKET_MS ? { error: 'ticket_expired' } : { id, game, issuedAt }
  } catch {
    return invalid
  }
}
