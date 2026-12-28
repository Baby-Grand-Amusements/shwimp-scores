// Runs before a deploy. The tests and the build run beside the token and the state file, so nothing goes
// live that isn't committed and on main.
import { spawnSync } from 'node:child_process'

const git = (...words) => spawnSync('git', words, { encoding: 'utf8' })
const merged = git('merge-base', '--is-ancestor', 'HEAD', 'main').status === 0
const { status, stdout } = git('status', '--porcelain')

if (!merged || status !== 0 || stdout !== '') {
  console.error('Only committed code that is on main can go live. Merge it first.')
  process.exitCode = 1
}
