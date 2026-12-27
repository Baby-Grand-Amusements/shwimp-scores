// Stand-ins for what a browser page gives the library: storage, a server and a fresh page load.

export function fakeStorage() {
  const items = new Map()
  return {
    get length() {
      return items.size
    },
    key: (index) => [...items.keys()][index] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, String(value)),
    removeItem: (key) => void items.delete(key)
  }
}

export const brokenStorage = () => {
  const fail = () => {
    throw new Error('storage is blocked')
  }
  return { get length() { return fail() }, key: fail, getItem: fail, setItem: fail, removeItem: fail }
}

const BOARDS = { today: 1, week: 1, all: 1, newBest: true }

// Answers like the real service, and remembers what it was asked. Set `override` to answer
// something else: return { status, body }, a raw Response, a promise, or throw.
export function fakeServer() {
  const people = new Map()
  const runs = new Map()
  let ids = 0
  const server = {
    requests: [],
    override: null,
    people,
    expired: false,
    rows: [],
    asked: (text) => server.requests.filter((request) => request.line.startsWith(text)),
    fetch: async (url, { method = 'GET', headers = {}, body, signal } = {}) => {
      const { origin, pathname, search } = new URL(url)
      const key = new Headers(headers).get('authorization')?.replace('Player ', '') ?? null
      const request = { origin, line: `${method} ${pathname}${search}`, key, body: body ? JSON.parse(body) : null, url, signal }
      server.requests.push(request)
      const answer = (await server.override?.(request)) ?? respond(request)
      return answer instanceof Response
        ? answer
        : new Response(answer.body === undefined ? null : JSON.stringify(answer.body), { status: answer.status })
    }
  }
  const refuse = (status, error) => ({ status, body: { error } })
  function respond({ line, key, body }) {
    if (line === 'POST /v1/runs') {
      const id = String(++ids).padStart(32, '0')
      const payload = Buffer.from(JSON.stringify({ v: 1, id, g: body.game, t: 0 })).toString('base64url')
      return { status: 201, body: { ticket: `${payload}.signature` } }
    }
    if (line === 'POST /v1/scores') {
      if (server.expired) return refuse(410, 'ticket_expired')
      if (!people.has(key)) return refuse(409, 'handle_required')
      const earlier = runs.get(body.ticket)
      if (earlier && earlier !== key) return refuse(409, 'ticket_used')
      runs.set(body.ticket, key)
      return { status: 200, body: { boards: Object.fromEntries(Object.keys(body.scores).map((id) => [id, BOARDS])) } }
    }
    if (line === 'PUT /v1/player') {
      if (body.handle === 'rude') return refuse(422, 'handle_refused')
      const id = people.get(key)?.id ?? String(++ids).padStart(16, '0')
      people.set(key, { id, handle: body.handle, tag: id.slice(-3) })
      return { status: 200, body: { ...people.get(key), joined: false } }
    }
    if (line === 'DELETE /v1/player') {
      people.delete(key)
      return { status: 204 }
    }
    if (/^GET \/v1\/boards\/[^/]+\/[^/]+\/me\?/.test(line)) return { status: 200, body: people.has(key) ? { rank: 4, value: 70 } : { rank: null } }
    if (/^GET \/v1\/boards\/[^/]+\/[^/?]+\?/.test(line)) return { status: 200, body: { board: {}, rows: server.rows } }
    return refuse(404, 'not_found')
  }
  return server
}

let pages = 0

// A new page load: the library's own state is fresh, while storage and the server carry on.
export async function openPage({ game = 'demo', ...options }) {
  const { create } = await import(`../../sdk/src/index.js?page=${++pages}`)
  return create({ game, ...options })
}

export const pendingIn = (storage) =>
  Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key) => key.startsWith('shwimp-scores:v1:pending:'))

export const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(setImmediate)
}
