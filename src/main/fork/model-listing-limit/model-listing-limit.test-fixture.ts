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

const CLI = `
const { appendFileSync, readFileSync } = require('node:fs')
const { spawn } = require('node:child_process')
const { join } = require('node:path')
const root = process.argv[2]
const args = process.argv.slice(3)
const answered = () => readFileSync(join(root, 'answers'), 'utf8').split(' ')
const answers = (name) => answered().includes('all') || answered().includes(name)
const waiting = []
const reply = (name, send) => {
  waiting.push({ name, send })
  if (!answers(name)) appendFileSync(join(root, 'unanswered'), name + '\\n')
}
const flush = () => {
  for (const item of waiting.splice(0)) answers(item.name) ? item.send() : waiting.push(item)
}
const version = args.includes('--version')
if (!answers(version ? 'version' : 'all')) {
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => {})
  const child = spawn('/bin/sh', ['-c', "trap '' TERM INT HUP; exec sleep 300"], { stdio: 'ignore' })
  appendFileSync(join(root, 'started'), process.pid + ' ' + child.pid + '\\n')
} else if (!version) {
  appendFileSync(join(root, 'started'), process.pid + '\\n')
}
setInterval(flush, 20)
const say = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
const model = 'stand-in-model'
const results = {
  initialize: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { delete: {} } } },
  'account/read': { account: { type: 'apiKey' }, requiresOpenaiAuth: false },
  'model/list': { data: [{ model, isDefault: true, supportedReasoningEfforts: [] }] },
  'config/read': { config: {} },
  'session/new': {
    sessionId: 'listing',
    models: { currentModelId: model, availableModels: [{ modelId: model, name: 'Stand-in' }] }
  },
  'cursor/list_available_models': { models: [{ value: model, name: 'Stand-in', configOptions: [] }] },
  'orca-model-discovery': { models: [{ value: model, displayName: 'Stand-in' }] },
  'orca-model-settings': { applied: {}, effective: { env: {} } },
  'orca-signin-discovery': { account: { tokenSource: 'claude.ai' } },
  get_state: { model: { provider: 'stand', id: model } },
  get_available_models: { models: [{ provider: 'stand', id: model }] }
}
if (version) {
  reply('version', () => { console.log('2099.12.31'); process.exit(0) })
} else if (args.includes('--list-models')) {
  reply('list', () => {
    say({ models: [{ model_id: model }], default_model: model })
    process.exit(0)
  })
} else {
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, type, request_id } = JSON.parse(line)
    if (request_id) {
      const response = { subtype: 'success', request_id, response: results[request_id] }
      reply(request_id, () => say({ type: 'control_response', response }))
    } else if (method && id !== undefined) {
      reply(method, () => say({ jsonrpc: '2.0', id, result: results[method] ?? {} }))
    } else if (type && id !== undefined) {
      reply(type, () => say({ type: 'response', id, command: type, success: true, data: results[type] ?? {} }))
    }
  }).on('close', () => answers('all') && setTimeout(() => process.exit(0), 100))
}
`

/** A stand-in for any agent's CLI. It answers only what `answer` names; until that is everything,
 *  it and the child it starts also ignore a polite stop. */
export function createStandInCli() {
  const root = mkdtempSync(join(tmpdir(), 'orca-hung-listing-'))
  const home = join(root, 'home')
  const command = join(root, 'agent')
  const started = join(root, 'started')
  mkdirSync(home)
  writeFileSync(join(root, 'cli.cjs'), CLI)
  writeFileSync(
    command,
    `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'cli.cjs')}' '${root}' "$@"\n`
  )
  chmodSync(command, 0o755)
  const starts = (): number[][] =>
    existsSync(started)
      ? readFileSync(started, 'utf8')
          .trim()
          .split('\n')
          .map((line) => line.split(' ').map(Number))
      : []
  const alive = (): number[] =>
    starts()
      .flat()
      .filter((pid) => {
        try {
          process.kill(pid, 0)
          return true
        } catch {
          return false
        }
      })
  const answer = (...names: string[]): void => writeFileSync(join(root, 'answers'), names.join(' '))
  answer('all')
  return {
    /** Whether it has been asked something it does not answer. */
    isStuck: () => existsSync(join(root, 'unanswered')),
    root,
    home,
    command,
    starts,
    alive,
    answer,
    dispose: () => {
      for (const pid of alive()) {
        process.kill(pid, 'SIGKILL')
      }
      rmSync(root, { recursive: true, force: true })
    }
  }
}
