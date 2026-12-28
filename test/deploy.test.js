import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// A repository with this one's commands, but a deploy that only notes that it ran.
const folder = mkdtempSync(join(tmpdir(), 'shwimp-scores-'))
after(() => rmSync(folder, { recursive: true }))
const deployed = join(folder, 'node_modules/deployed')
for (const name of ['scripts', 'test', 'node_modules/.bin']) mkdirSync(join(folder, name), { recursive: true })
for (const name of ['package.json', '.gitignore', 'scripts/ready.mjs']) copyFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), join(folder, name))
const command = join(folder, 'node_modules/.bin/scorecade-cloudflare')
writeFileSync(command, `#!/bin/sh\necho "$@" > "${deployed}"\n`)
chmodSync(command, 0o755)
const write = (name, text) => writeFileSync(join(folder, name), text)
const git = (...words) => {
  const { status, stderr } = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...words], { cwd: folder, encoding: 'utf8' })
  assert.equal(status, 0, stderr)
}
const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message) }

function deploy() {
  rmSync(deployed, { force: true })
  // Without what the test runner tells its own children, or the tests in there would report to it.
  const { NODE_TEST_CONTEXT, NODE_OPTIONS, ...env } = process.env
  const { status, stderr } = spawnSync('npm', ['run', 'deploy'], { cwd: folder, encoding: 'utf8', env })
  return { ok: status === 0, went: existsSync(deployed), stderr }
}

test('only committed code that is on main goes live, and only once its tests pass', () => {
  write('test/some.test.js', '')
  git('init', '-q', '-b', 'main')
  commit('Start')
  assert.deepEqual(deploy(), { ok: true, went: true, stderr: '' })

  const refused = (why) => {
    const { ok, went, stderr } = deploy()
    assert.deepEqual([ok, went], [false, false], why)
    assert.match(stderr, /Only committed code that is on main can go live/, why)
  }
  write('new.js', '')
  refused('a file that isn’t committed')
  git('switch', '-q', '-c', 'feature')
  commit('Add a file')
  refused('a branch that isn’t merged')

  git('switch', '-q', 'main')
  git('merge', '-q', 'feature')
  assert.equal(deploy().went, true, 'merged')
  git('checkout', '-q', 'HEAD~1')
  assert.equal(deploy().went, true, 'an earlier commit, to go back to')

  git('switch', '-q', 'main')
  write('test/some.test.js', 'throw new Error("broken")')
  commit('Break a test')
  assert.deepEqual([deploy().ok, deploy().went], [false, false], 'a failing test')
})
