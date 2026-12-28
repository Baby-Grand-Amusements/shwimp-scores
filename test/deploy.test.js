import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// A repository with this one's commands, and in place of the real package one whose deploy only notes that it ran.
const folder = mkdtempSync(join(tmpdir(), 'shwimp-scores-'))
after(() => rmSync(folder, { recursive: true }))
const [repository, stub, deployed] = ['repository', 'stub', 'deployed'].map((name) => join(folder, name))
for (const name of [join(repository, 'scripts'), join(repository, 'test'), join(repository, 'vendor'), stub]) mkdirSync(name, { recursive: true })
const tool = `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(deployed)}, 'as packed')\n`
writeFileSync(join(stub, 'cli.js'), tool)
writeFileSync(join(stub, 'package.json'), JSON.stringify({ name: 'stub', version: '1.0.0', bin: { 'scorecade-cloudflare': 'cli.js' } }))
for (const name of ['.gitignore', 'scripts/ready.mjs']) copyFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), join(repository, name))
const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const npm = (words, cwd = repository) => {
  // Without what the test runner tells its own children, or the tests in there would report to it.
  const { NODE_TEST_CONTEXT, NODE_OPTIONS, ...env } = process.env
  return spawnSync('npm', words, { cwd, encoding: 'utf8', env })
}
const write = (name, text) => writeFileSync(join(repository, name), text)
const git = (...words) => {
  const { status, stderr } = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...words], { cwd: repository, encoding: 'utf8' })
  assert.equal(status, 0, stderr)
}
const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message) }

function deploy(...flags) {
  rmSync(deployed, { force: true })
  const { status, stderr } = npm(['run', 'deploy', ...flags])
  return { ok: status === 0, went: existsSync(deployed) && readFileSync(deployed, 'utf8'), stderr }
}

test('only committed code that is on main goes live, and only once its tests pass', () => {
  write('test/some.test.js', '')
  assert.equal(npm(['pack', '--pack-destination', join(repository, 'vendor')], stub).status, 0)
  write('package.json', JSON.stringify({ name: 'try', version: '1.0.0', private: true, type: 'module', scripts, devDependencies: { stub: 'file:vendor/stub-1.0.0.tgz' } }))
  const installed = npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'])
  assert.equal(installed.status, 0, installed.stderr)
  git('init', '-q', '-b', 'main')
  commit('Start')
  assert.deepEqual(deploy(), { ok: true, went: 'as packed', stderr: '' })

  const refused = (why) => {
    for (const flags of [[], ['--ignore-scripts']]) {
      const { ok, went, stderr } = deploy(...flags)
      assert.deepEqual([ok, went], [false, false], `${why} ${flags}`)
      assert.match(stderr, /Only committed code that is on main can go live/, why)
    }
  }
  write('new.js', '')
  refused('a file that isn’t committed')
  git('switch', '-q', '-c', 'feature')
  commit('Add a file')
  refused('a branch that isn’t merged')

  git('switch', '-q', 'main')
  git('merge', '-q', 'feature')
  assert.equal(deploy().went, 'as packed', 'merged')
  git('checkout', '-q', 'HEAD~1')
  assert.equal(deploy().went, 'as packed', 'an earlier commit, to go back to')

  git('switch', '-q', 'main')
  write('node_modules/stub/cli.js', tool.replace('as packed', 'left over from another commit'))
  assert.equal(deploy().went, 'as packed', 'what is committed, and not what happens to be installed')

  write('test/some.test.js', 'throw new Error("broken")')
  commit('Break a test')
  assert.deepEqual([deploy().ok, deploy().went], [false, false], 'a failing test')
})
