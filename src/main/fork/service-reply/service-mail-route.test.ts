// BAD-1645: a service's mail route (where a worker's answer to it goes) is written through the fork
// tables worker to the orchestration file, and the send answers only once it is there: a crash
// before it lands leaves a send that never answered, and a write that fails fails the send.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  installForkTablesForTest,
  type ForkTablesTestHost
} from '../fork-tables/fork-tables.test-fixture'
import { forkRecordServiceMailRoute, readServiceMailRoute } from './service-worker-mail'

const REPLY_TO = { botId: 'bot-heron', botName: 'Heron', chat: 'chat-heron-1' }
const receipt = (id: string) => ({ message: { id } })

let dir = ''
let db: OrchestrationDb
let tables: ForkTablesTestHost

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'service-mail-route-'))
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
  tables = await installForkTablesForTest(join(dir, 'orchestration.db'))
})

afterEach(() => {
  tables.close()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

it('answers the send once the route is on disk, and a restart still finds it', async () => {
  await forkRecordServiceMailRoute(receipt('msg-1'), REPLY_TO)
  await tables.restart()
  expect(readServiceMailRoute('msg-1')).toEqual(REPLY_TO)
})

it('never answers a send whose route had not landed when the process died, and keeps no route', async () => {
  tables.hangOn.add('serviceMailRoutes.record')
  let answered = false
  const sending = forkRecordServiceMailRoute(receipt('msg-2'), REPLY_TO).then(
    () => (answered = true),
    () => undefined
  )
  // The in-flight route is read by this process at once.
  expect(readServiceMailRoute('msg-2')).toEqual(REPLY_TO)
  await tables.crash()
  await sending
  expect(answered).toBe(false)
  expect(readServiceMailRoute('msg-2')).toBeNull()
})

it('fails the send when the route cannot be written, and keeps no route in memory', async () => {
  tables.crashOn.add('serviceMailRoutes.record')
  await expect(forkRecordServiceMailRoute(receipt('msg-3'), REPLY_TO)).rejects.toThrow(
    /could not be saved/
  )
  expect(readServiceMailRoute('msg-3')).toBeNull()
})
