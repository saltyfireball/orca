// BAD-1652: the learned routes are saved off the main thread, one save at a time; a restart reads
// what the last landed save wrote, and a save that never landed leaves the file as it was.
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { holdForkSecureWritesForTests } from '../secure-write/fork-secure-write'
import { ENDPOINT_ROUTES_FILE_NAME, EndpointRoutesFile } from './endpoint-routes-file'

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'endpoint-routes-'))
})

afterEach(() => {
  holdForkSecureWritesForTests(null)
  rmSync(dir, { recursive: true, force: true })
})

const lan = { addresses: [{ address: '192.168.50.10', kind: 'lan' as const }], learnedAt: 1 }
const tailnet = {
  addresses: [{ address: '100.64.0.7', kind: 'tailscale' as const }],
  learnedAt: 2
}

it('keeps what the last landed save wrote across a restart, for the same host key only', async () => {
  const routes = new EndpointRoutesFile(dir)
  routes.write('server-a', 'host-key-a', lan)
  routes.write('server-a', 'host-key-a', tailnet)
  await routes.saved()
  const again = new EndpointRoutesFile(dir)
  expect(again.read('server-a', 'host-key-a')).toEqual(tailnet)
  expect(again.read('server-a', 'host-key-other')).toBeNull()
  if (process.platform !== 'win32') {
    expect(statSync(join(dir, ENDPOINT_ROUTES_FILE_NAME)).mode & 0o777).toBe(0o600)
  }
})

it('leaves the file as it was when a save never lands', async () => {
  const routes = new EndpointRoutesFile(dir)
  routes.write('server-a', 'host-key-a', lan)
  await routes.saved()
  holdForkSecureWritesForTests(async () => {
    throw new Error('the app died first')
  })
  routes.write('server-a', 'host-key-a', tailnet)
  // The process still answers from memory.
  expect(routes.read('server-a', 'host-key-a')).toEqual(tailnet)
  await routes.saved()
  expect(new EndpointRoutesFile(dir).read('server-a', 'host-key-a')).toEqual(lan)
})
