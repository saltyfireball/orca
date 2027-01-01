// BAD-2385: on a server agent-browser starts Chromium itself. Its clicks on a ref whose element is gone
// must still meet the guard, also when Chromium writes its own port file before the relay is up.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { DEAD_PAGE_REF_MESSAGE } from '../../browser/cdp/transport/dead-page-ref'

const nodeRequire = createRequire(import.meta.url)
const TSX = pathToFileURL(nodeRequire.resolve('tsx')).href
const ENTRY = join(
  import.meta.dirname,
  '../../orcad/browser-providers/chromium/guarded-chromium-entry.ts'
)
const DELETED = 2
const LATER = 3

/** Node 2 is gone from the page; every command it is sent is answered with its session. */
const CHROMIUM = `
const { createServer } = require('node:http')
const { writeFileSync } = require('node:fs')
const { WebSocketServer } = require(${JSON.stringify(join(nodeRequire.resolve('ws/package.json'), '..'))})
const value = (name) => process.argv.find((arg) => arg.startsWith(name)).slice(name.length)
const port = Number(value('--remote-debugging-port='))
const url = 'ws://127.0.0.1:' + port + '/devtools/browser/real'
try { writeFileSync(value('--user-data-dir=') + '/DevToolsActivePort', port + '\\n/devtools/browser/real') } catch {}
const http = createServer((_, reply) => reply.end(JSON.stringify({ webSocketDebuggerUrl: url })))
new WebSocketServer({ server: http }).on('connection', (socket) => socket.on('message', (data) => {
  const { id, method, params, sessionId } = JSON.parse(data)
  const gone = method === 'DOM.resolveNode' && params.backendNodeId === ${DELETED}
  const result = { sessionId: 's1', object: { objectId: 'o' }, result: { value: true }, nodes: [] }
  socket.send(JSON.stringify(gone ? { id, sessionId, error: { message: 'No node' } } : { id, sessionId, result }))
}))
setTimeout(() => http.listen(port, '127.0.0.1'), 200)
`

let folder: string
let entry: ChildProcess

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'guarded-chromium-'))
  const chromium = join(folder, 'chromium')
  await writeFile(`${chromium}.cjs`, CHROMIUM)
  await writeFile(chromium, `#!/bin/sh\nexec '${process.execPath}' '${chromium}.cjs' "$@"\n`)
  await chmod(chromium, 0o700)
  entry = spawn(
    process.execPath,
    ['--import', TSX, ENTRY, chromium, '--remote-debugging-port=0', `--user-data-dir=${folder}`],
    { stdio: 'inherit', detached: true }
  )
})

afterEach(async () => {
  // The helper ends the browser the same way: the whole group.
  if (entry.pid && entry.exitCode === null) {
    process.kill(-entry.pid, 'SIGKILL')
  }
  await rm(folder, { recursive: true, force: true })
})

// A Windows server starts Chromium directly.
it.skipIf(process.platform === 'win32')(
  'refuses a ref whose element is gone, and reads the tree for one that is there',
  async () => {
    const file = join(folder, 'DevToolsActivePort')
    await vi.waitFor(
      async () => expect(existsSync(file) && (await stat(file)).isFile()).toBe(true),
      {
        timeout: 10_000
      }
    )
    const [port, path] = readFileSync(file, 'utf8').split('\n')
    const client = new WebSocket(`ws://127.0.0.1:${port}${path}`)
    await new Promise((resolve, reject) => client.once('open', resolve).once('error', reject))
    let id = 0
    const call = (method: string, params: object = {}, sessionId?: string) =>
      new Promise((resolve) => {
        client.once('message', (data) => resolve(JSON.parse(data.toString())))
        client.send(JSON.stringify({ id: (id += 1), method, params, sessionId }))
      })

    await call('Target.attachToTarget', { targetId: 't1', flatten: true })
    await call('DOM.resolveNode', { backendNodeId: DELETED }, 's1')
    expect(await call('Accessibility.getFullAXTree', {}, 's1')).toEqual({
      id: 3,
      sessionId: 's1',
      error: { code: -32000, message: DEAD_PAGE_REF_MESSAGE }
    })

    await call('DOM.resolveNode', { backendNodeId: LATER }, 's1')
    expect(await call('Accessibility.getFullAXTree', {}, 's1')).toHaveProperty('result')
    client.close()
  },
  20_000
)
