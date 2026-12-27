// The real service with a clock that tests can set. Never part of a release build.
import { createApp } from '../../service/src/app.js'

let fixed = null
let offset = 0
const app = createApp({ now: () => (fixed ?? Date.now()) + offset })

export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname !== '/__clock') return app.fetch(request, env, ctx)
    if (url.searchParams.has('fixed')) {
      fixed = Number(url.searchParams.get('fixed'))
      offset = 0
    }
    offset += Number(url.searchParams.get('advance') ?? 0)
    return new Response('ok')
  },
  scheduled: (event, env, ctx) => app.scheduled(event, env, ctx)
}
