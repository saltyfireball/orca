// BAD-1470 proof: files attached to a chat on a custom ACP agent reach the program as embedded
// resources, through the real runtime, chat host, attachment store, ACP launch and client. The
// program (pebble) may hand its turns to a service on another computer, where this host's
// attachment paths do not exist.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { formatNativeChatFileReference } from '../../../shared/native-chat/input/composer/agent-image-paste'
import { resetForkCustomAcpEnvStoreForTests } from './custom-acp-agent-env-store'
import { resetForkCustomAcpAgentsHostForTests } from './custom-acp-agents-host'
import {
  buildProviderSupervisor,
  callCustomAcp,
  customAcpRuntime,
  reportEntries,
  savePebble,
  sendChat,
  until,
  waitForRow
} from './custom-acp.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, getVersion: () => '0.0.0' },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

// A 1x1 PNG: real image bytes, so a text decode would mangle them.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==',
  'base64'
)

let work = ''
let report = ''
let appRoot = ''

beforeAll(() => {
  appRoot = buildProviderSupervisor()
})

afterAll(() => {
  rmSync(appRoot, { recursive: true, force: true })
})

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'custom-acp-attach-data-'))
  work = mkdtempSync(join(tmpdir(), 'custom-acp-attach-work-'))
  report = `${work}-report.jsonl`
})

afterEach(async () => {
  await stopStructuredAgentSessionRuntime()
  await closeTestStores()
  resetForkCustomAcpAgentsHostForTests()
  resetForkCustomAcpEnvStoreForTests()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  rmSync(report, { force: true })
})

type Block = { type: string; text?: string; resource?: Record<string, unknown> }

const prompts = (): Block[][] =>
  reportEntries(report)
    .filter((entry) => entry.method === 'session/prompt')
    .map((entry) => (entry.params as { prompt: Block[] }).prompt)

/** Opens a chat on pebble, then sends one message naming two attached files and one other file. */
async function sendAttachments(env: Record<string, string>) {
  const { runtime } = await customAcpRuntime(appRoot, work)
  await savePebble(runtime, report, { env })
  const { sessionId } = await callCustomAcp<{ sessionId: string }>(
    runtime,
    'fork.customAcpAgents.startChat',
    { name: 'pebble', worktree: `id:r1::${work}`, prompt: 'hello pebble' }
  )
  await waitForRow(sessionId, 'Pebble heard you.')
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    throw new Error('no attachment store')
  }
  const notes = await store.storeFile('notes from the trip.txt', Buffer.from('tide tables, 6am'))
  const picture = await store.storeFile('Screenshot 1.png', PNG)
  const outside = join(work, 'private.txt')
  writeFileSync(outside, 'not attached')
  await sendChat(
    sessionId,
    `look at ${formatNativeChatFileReference(notes)} and ${formatNativeChatFileReference(picture)} ` +
      `but not ${formatNativeChatFileReference(outside)}`
  )
  await until(() => (prompts().length >= 2 ? true : null), 'the turn with attachments')
  return { prompt: prompts()[1]!, notes, picture, outside }
}

describe('files attached to a custom ACP chat (BAD-1470)', () => {
  // Starts the real agent program under Orca's supervisor and the real chat host: seconds, not ms.
  it('embeds each attached store file when the agent takes embedded context', async () => {
    const { prompt, notes, picture, outside } = await sendAttachments({
      PEBBLE_EMBEDDED_CONTEXT: '1'
    })
    // The text keeps its references, so the agent can tell which file the words mean.
    expect(prompt[0]?.text).toContain(formatNativeChatFileReference(notes))
    const resources = prompt.filter((block) => block.type === 'resource')
    expect(resources.map((block) => block.resource)).toEqual([
      { uri: pathToFileURL(notes).href, mimeType: 'text/plain', text: 'tide tables, 6am' },
      { uri: pathToFileURL(picture).href, mimeType: 'image/png', blob: PNG.toString('base64') }
    ])
    // A path the message names that is not an attachment is never read for the agent.
    expect(JSON.stringify(prompt)).not.toContain('not attached')
    expect(JSON.stringify(resources)).not.toContain(pathToFileURL(outside).href)
  }, 60_000)

  // Starts the real agent program under Orca's supervisor and the real chat host: seconds, not ms.
  it('sends only the references to an agent that does not take embedded context', async () => {
    const { prompt, notes } = await sendAttachments({})
    expect(prompt.map((block) => block.type)).toEqual(['text'])
    expect(prompt[0]?.text).toContain(formatNativeChatFileReference(notes))
  }, 60_000)
})
