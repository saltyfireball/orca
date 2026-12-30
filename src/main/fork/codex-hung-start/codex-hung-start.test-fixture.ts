import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SERVER = `
const answers = {
  initialize: {},
  'account/read': { account: { type: 'apiKey' }, requiresOpenaiAuth: false },
  'account/rateLimits/read': {
    rateLimits: { planType: 'plus', primary: { usedPercent: 12, windowDurationMins: 300 } },
    rateLimitResetCredits: { availableCount: 0 }
  },
  'model/list': { data: [{ model: 'stand-in-model', isDefault: true, supportedReasoningEfforts: [] }] },
  'config/read': { config: {} }
}
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line)
  if (id !== undefined) console.log(JSON.stringify({ id, result: answers[method] ?? {} }))
}).on('close', () => process.exit(0))
`

/** A stand-in codex whose launcher starts a child, as the npm package's does. While `hang` is set
 *  neither reads anything, and the child ignores a polite stop. */
export function createStandInCodex() {
  const root = mkdtempSync(join(tmpdir(), 'orca-hung-codex-'))
  const bin = join(root, 'bin')
  const home = join(root, 'home')
  const hang = join(root, 'hang')
  const slow = join(root, 'slow')
  const started = join(root, 'started')
  mkdirSync(bin)
  mkdirSync(home)
  writeFileSync(join(root, 'server.cjs'), SERVER)
  const command = join(bin, 'codex')
  writeFileSync(
    command,
    `#!/bin/sh
if [ -e '${hang}' ]; then
  (trap '' TERM INT HUP; : > '${root}'/ready.$$; exec sleep 120) &
  child=$!
  while [ ! -e '${root}'/ready.$$ ]; do sleep 0.02; done
  echo "$$ $child" >> '${started}'
  wait
  exit
fi
echo "$$" >> '${started}'
[ -e '${slow}' ] && sleep 2
exec '${process.execPath}' '${join(root, 'server.cjs')}'
`
  )
  chmodSync(command, 0o755)
  const starts = (): number[][] =>
    existsSync(started)
      ? readFileSync(started, 'utf8')
          .trim()
          .split('\n')
          .map((line) => line.split(' ').map(Number))
      : []
  return {
    root,
    home,
    command,
    starts,
    hang: (on: boolean) => (on ? writeFileSync(hang, '') : rmSync(hang, { force: true })),
    slow: () => writeFileSync(slow, ''),
    alive: () =>
      starts()
        .flat()
        .filter((pid) => {
          // A killed process stays a zombie until its parent collects it.
          const state = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
          return /^[^Z]/.test(state.stdout.trim())
        }),
    dispose: () => rmSync(root, { recursive: true, force: true })
  }
}
