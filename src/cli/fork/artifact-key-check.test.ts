// BAD-2194: `orca artifacts share` and `update` through their real handlers, by an agent and a person.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PAIRING_AGENT_ENV_MARKERS } from '#shared/fork/pairing-person'
import { ARTIFACT_HANDLERS } from '../artifacts/artifacts'
import type { HandlerContext } from '../dispatch/dispatch'

const confirm = vi.hoisted((): { answer: boolean | undefined; asked: string } => ({
  answer: undefined,
  asked: ''
}))
vi.mock('../plugins/dev-watch/plugin-dev-watch-approval', () => ({
  // Undefined away from a terminal, as the real one is.
  pluginDevWatchConfirmFor: () =>
    confirm.answer === undefined
      ? undefined
      : async (question: string) => ((confirm.asked = question), confirm.answer)
}))

const TOKEN = 'q8Zr71mWc04Tq8Zr71mW'
let dir = ''
let uploads: string[] = []

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-artifact-keys-'))
  uploads = []
  confirm.answer = undefined
  confirm.asked = ''
  for (const name of PAIRING_AGENT_ENV_MARKERS) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

async function run(verb: 'share' | 'update', content: string | Buffer): Promise<void> {
  const file = join(dir, 'report.md')
  writeFileSync(file, content)
  const call = async (method: string) => {
    if (method === 'settings.get') {
      return { result: { settings: { artifactSharingEnabled: true } } }
    }
    uploads.push(method)
    return { result: { status: 'ok', value: { shareUrl: 'https://share.example.test/a/x' } } }
  }
  await ARTIFACT_HANDLERS[`artifacts ${verb}`]!({
    flags: new Map([['file', file]]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: dir,
    json: true
  })
}

const HOLDS_KEY = `# Report\n\nAPI_TOKEN=${TOKEN}\n`

it.each(['share', 'update'] as const)(
  'refuses an agent’s %s of a file with a key, naming the line and not the value',
  async (verb) => {
    vi.stubEnv('CLAUDECODE', '1')
    // An agent in a terminal pane has a terminal too; it is still not asked.
    confirm.answer = true
    const refusal = await run(verb, HOLDS_KEY).catch((error: unknown) => error)
    expect(refusal).toMatchObject({
      code: 'artifact_holds_key',
      message: expect.stringContaining('line 3 (password or token)')
    })
    expect(JSON.stringify(refusal) + String(refusal)).not.toContain(TOKEN)
    expect(uploads).toEqual([])
  }
)

it('asks a person at a terminal, and goes on only on yes', async () => {
  confirm.answer = false
  await expect(run('share', HOLDS_KEY)).rejects.toMatchObject({ code: 'artifact_holds_key' })
  expect(uploads).toEqual([])
  expect(confirm.asked).toContain('line 3')
  expect(confirm.asked).not.toContain(TOKEN)
  confirm.answer = true
  await run('share', HOLDS_KEY)
  expect(uploads).toEqual(['artifacts.share'])
})

it('refuses when nobody is there to ask', async () => {
  await expect(run('share', HOLDS_KEY)).rejects.toMatchObject({ code: 'artifact_holds_key' })
  expect(uploads).toEqual([])
})

it('shares a file without a key as before, for an agent too', async () => {
  vi.stubEnv('CLAUDECODE', '1')
  await run('share', '# Report\n\nThe API_TOKEN setting is required.\n')
  await run('update', '# Report\n')
  expect(uploads).toEqual(['artifacts.share', 'artifacts.update'])
})

it('never reads a binary file as text', async () => {
  const binary = Buffer.concat([Buffer.from([0x89, 0xff, 0xfe, 0x00]), Buffer.from(HOLDS_KEY)])
  await expect(run('share', binary)).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(uploads).toEqual([])
})
