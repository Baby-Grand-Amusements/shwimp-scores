// Serves the demo page with a freshly built library, and nothing else on this computer.
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { buildLibrary } from './build.mjs'

const demo = new URL('../demo/index.html', import.meta.url)

export async function serveDemo({ port = 0 } = {}) {
  const library = await buildLibrary({ format: 'iife', dev: true })
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost')
    const send = (type, body) => response.setHeader('content-type', `${type}; charset=utf-8`).end(body)
    if (pathname === '/demo/index.html') send('text/html', await readFile(demo))
    else if (pathname === '/dist/shwimp-scores.dev.js') send('text/javascript', library)
    else if (pathname === '/') response.writeHead(302, { location: '/demo/index.html' }).end()
    else response.writeHead(pathname === '/favicon.ico' ? 204 : 404).end()
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  return {
    library,
    url: `http://127.0.0.1:${server.address().port}/demo/index.html`,
    close: () => new Promise((resolve) => server.close(resolve))
  }
}
