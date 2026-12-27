// Builds dist/: the library as a plain script and a module, a demo version, and the Worker.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { listBoards } from '../sdk/src/boards.js'

const path = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url))
const { version } = JSON.parse(readFileSync(path('package.json'), 'utf8'))
const banner = { js: `/*! shwimp-scores ${version} | MIT License | Copyright (c) 2026 dills122 */` }

// Swaps the board list for its finished contents, so no server-side limit reaches a game.
const boardList = (dev) => ({
  name: 'board-list',
  setup(context) {
    context.onLoad({ filter: /sdk[\\/]src[\\/]boards\.js$/ }, () => ({
      contents: `export const boards = ${JSON.stringify(listBoards({ dev }))}`
    }))
  }
})

async function bundle(options) {
  const { outputFiles } = await build({ bundle: true, write: false, legalComments: 'none', logLevel: 'warning', ...options })
  return outputFiles[0].text
}

export const buildLibrary = ({ format, dev = false }) =>
  bundle({
    entryPoints: [path(format === 'iife' ? 'sdk/src/global.js' : 'sdk/src/index.js')],
    format, banner, target: 'es2020', minify: true, plugins: [boardList(dev)]
  })

export const buildWorker = () => bundle({ entryPoints: [path('service/src/worker.js')], format: 'esm', target: 'es2022' })

async function main() {
  mkdirSync(path('dist'), { recursive: true })
  const files = {
    'shwimp-scores.js': await buildLibrary({ format: 'iife' }),
    'shwimp-scores.mjs': await buildLibrary({ format: 'esm' }),
    'shwimp-scores.dev.js': await buildLibrary({ format: 'iife', dev: true }),
    'worker.js': await buildWorker()
  }
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(path(`dist/${name}`), contents)
    console.log(`dist/${name}  ${gzipSync(contents).length} bytes gzipped`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
