// BAD-1652: the webhooks file is written off the main thread. Through the real listener (real
// signed HTTP POSTs), the real webhook service and store (only the automation run is a fake): a
// hook being removed or rotated refuses deliveries at once, a change answers only once it is on
// disk, and a change whose write never landed (the app died) leaves the file as it was, so the
// next start reads the hooks the last answered change left.
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { holdForkSecureWritesForTests } from '../secure-write/fork-secure-write'

import {
  addForkWebhook,
  attachForkWebhooks,
  listForkWebhooks,
  removeForkWebhook,
  rotateForkWebhook
} from './webhook-service'

const AUTOMATION = { id: 'auto-deploy', name: 'Deploy check' }
let dir = ''
let port = 0
let runs = 0

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port: free } = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return free
}

/** A start of the app on the data folder: the store reads the webhooks file afresh. */
async function start(enabled = true): Promise<void> {
  attachForkWebhooks({
    userDataPath: dir,
    runtime: {
      parts: {
        commands: {
          automations: {
            runNow: async () => {
              runs += 1
              return { id: `run-${runs}` }
            },
            ownerPrecondition: () => null
          }
        },
        host: {
          requireStore: () => ({
            getSettings: () =>
              enabled ? { forkWebhooks: { enabled: true, bindHost: '127.0.0.1', port } } : {},
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only id and name.
            listAutomations: () => [AUTOMATION] as never
          })
        }
      }
    }
  })
  if (enabled) {
    await vi.waitFor(async () =>
      expect((await listForkWebhooks()).listening).toBe(`127.0.0.1:${port}`)
    )
  }
}

/** The listener's answer to one delivery signed with `secret`. */
async function deliver(id: string, secret: string): Promise<number> {
  const body = JSON.stringify({ action: 'completed' })
  const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
  const response = await fetch(`http://127.0.0.1:${port}/hooks/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
    body
  })
  await response.arrayBuffer()
  return response.status
}

// A held write stands for the app dying before it lands; failing it is that death.
const held = { writes: 0 }

/** Holds every later write until the returned function is called with whether it lands. */
function holdWrites(): (lands: boolean) => void {
  let settle: (lands: boolean) => void = () => {}
  const write = new Promise<void>((resolve, reject) => {
    settle = (lands) => (lands ? resolve() : reject(new Error('the app died first')))
  })
  held.writes = 0
  holdForkSecureWritesForTests(async () => {
    held.writes += 1
    await write
  })
  return (lands) => {
    settle(lands)
    holdForkSecureWritesForTests(null)
  }
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'webhook-store-writes-'))
  port = await freePort()
  runs = 0
  held.writes = 0
  await start()
})

afterEach(async () => {
  holdForkSecureWritesForTests(null)
  await start(false)
  rmSync(dir, { recursive: true, force: true })
})

it('refuses a hook being removed at once, and a remove that never landed leaves it after a restart', async () => {
  const hook = await addForkWebhook({ name: 'ci', automationId: AUTOMATION.id })
  expect(await deliver(hook.id, hook.secret)).toBe(202)
  const release = holdWrites()
  let answered = false
  const removing = removeForkWebhook(hook.id).then(
    () => (answered = true),
    () => 'failed'
  )
  await vi.waitFor(() => expect(held.writes).toBe(1))
  expect(await deliver(hook.id, hook.secret)).toBe(401)
  release(false)
  expect(await removing).toBe('failed')
  expect(answered).toBe(false)
  // The remove failed: the hook passes again here, and is still in the file at the next start.
  expect(await deliver(hook.id, hook.secret)).toBe(202)
  await start()
  expect(await deliver(hook.id, hook.secret)).toBe(202)
})

it('answers a remove once the hook is gone from disk', async () => {
  const hook = await addForkWebhook({ name: 'ci', automationId: AUTOMATION.id })
  const release = holdWrites()
  const removing = removeForkWebhook(hook.id)
  await vi.waitFor(() => expect(held.writes).toBe(1))
  release(true)
  await removing
  expect(await deliver(hook.id, hook.secret)).toBe(401)
  await start()
  expect(await deliver(hook.id, hook.secret)).toBe(401)
})

it('passes neither secret while a rotate is written, then only the new one', async () => {
  const hook = await addForkWebhook({ name: 'ci', automationId: AUTOMATION.id })
  const release = holdWrites()
  const rotating = rotateForkWebhook(hook.id)
  await vi.waitFor(() => expect(held.writes).toBe(1))
  expect(await deliver(hook.id, hook.secret)).toBe(401)
  release(true)
  const rotated = await rotating
  expect(rotated.secret).not.toBe(hook.secret)
  expect(await deliver(hook.id, rotated.secret)).toBe(202)
  expect(await deliver(hook.id, hook.secret)).toBe(401)
  await start()
  expect(await deliver(hook.id, rotated.secret)).toBe(202)
})

it('shows no secret for an add that never landed, and keeps no hook after a restart', async () => {
  const release = holdWrites()
  let shown = false
  const adding = addForkWebhook({ name: 'ci', automationId: AUTOMATION.id }).then(
    () => (shown = true),
    () => 'failed'
  )
  await vi.waitFor(() => expect(held.writes).toBe(1))
  expect((await listForkWebhooks()).hooks).toEqual([])
  release(false)
  expect(await adding).toBe('failed')
  expect(shown).toBe(false)
  await start()
  expect((await listForkWebhooks()).hooks).toEqual([])
})
