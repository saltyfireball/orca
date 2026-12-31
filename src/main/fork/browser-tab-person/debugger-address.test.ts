// Fork test (BAD-2299): `browser exec` never hands an agent the address of the browser's debugger, which
// reads every site's cookies with no question. The real command of both page engines; no browser starts.
import { expect, it } from 'vitest'
import { AgentBrowserPassthroughCommands } from '../../browser/agent-browser/commands/agent-browser-passthrough-commands'
import { externalChromiumCommandArguments } from '../../orcad/browser-providers/chromium/external-chromium-command-arguments'

const ran: string[][] = []
const commands = new AgentBrowserPassthroughCommands({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the command reads only the page id.
  enqueueTargetedCommand: (async (
    _worktree: unknown,
    _page: unknown,
    run: (session: string, target: object) => unknown
  ) => run('session', { webContentsId: 1 })) as never,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these tests read the reply.
  execAgentBrowser: (async (_session: string, args: string[]) => {
    ran.push([...args])
    return 'ran'
  }) as never,
  notePassthroughFrameScope: () => {}
})
const exec = (command: string) => commands.exec(command)
const external = async (command: string) =>
  externalChromiumCommandArguments('browserExec', { command })

it.each([
  'get cdp-url',
  '  get   "cdp-url"  ',
  'get cdp-url --json',
  '--json get cdp-url',
  '--cdp 9222 get cdp-url',
  'batch "get cdp-url"',
  'batch --bail "get title" " get  cdp-url "',
  'batch \'batch "get cdp-url"\''
])('refuses %s', async (command) => {
  ran.length = 0
  await expect(exec(command)).rejects.toThrow(/exec does not run/)
  await expect(external(command)).rejects.toThrow(/exec does not run/)
  expect(ran).toEqual([])
})

it('names the command and the usual reason', async () => {
  await expect(exec('get cdp-url')).rejects.toThrow(
    'exec does not run `get cdp-url`. It acts outside the selected Orca page.'
  )
})

it.each([
  'get title',
  'get url',
  'get text body',
  'get text cdp-url',
  'batch "get title" "get url"'
])('runs %s', async (command) => {
  await expect(exec(command)).resolves.toBe('ran')
  await expect(external(command)).resolves.toBeTruthy()
})
