// Sends one request and always resolves: { ok: true, body } or { ok: false, error }.
// Anything that isn't a clear answer from the service counts as "offline".
export function createApi({ url, fetch }) {
  return async function request(method, path, { body, key, timeout = 8000 } = {}) {
    const controller = new AbortController()
    let timer
    const send = async () => {
      const response = await fetch(url + path, {
        method,
        headers: {
          ...(body && { 'Content-Type': 'application/json' }),
          ...(key && { Authorization: `Player ${key}` })
        },
        body: body && JSON.stringify(body),
        signal: controller.signal,
        credentials: 'omit',
        cache: 'no-store'
      })
      if (response.status === 204) return { ok: true, body: {} }
      const answer = await response.json()
      if (typeof answer !== 'object' || answer === null) throw new Error('not an answer')
      return response.ok ? { ok: true, body: answer } : { ok: false, error: String(answer.error) }
    }
    try {
      return await Promise.race([
        send(),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('too slow'))
            controller.abort()
          }, timeout)
        })
      ])
    } catch {
      return { ok: false, error: 'offline' }
    } finally {
      clearTimeout(timer)
    }
  }
}
