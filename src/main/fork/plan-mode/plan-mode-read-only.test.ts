// BAD-1872: in Plan entered from Full access, Orca allows a Claude permission request only for a
// tool known to be read-only (Claude's own readers, or an MCP tool its server marks read-only); any
// other shows the person's card. Plan entered from Ask allows nothing, and leaving Plan gives Full
// access back. Through claudeLaunchPermissions with a Full access launch and Claude's status frames.
import { describe, expect, it, vi } from 'vitest'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import { ClaudePromptRegistry } from '../../claude/structured/permissions/claude-prompt-registry'
import { claudeLaunchPermissions } from '../../claude/structured/permissions/claude-structured-inbound-control'
import type { ClaudeMcpControls } from '../../claude/sdk-transport/claude-agent-sdk-control-requests'
import { forkClaudeMcpReadOnlyServer } from './claude-plan-mcp-read-only'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { forkSettingNeedsPerson } from '../../../shared/fork/settings-catalog/settings-access'

const status = (mode: string): string =>
  `${JSON.stringify({ type: 'system', subtype: 'status', session_id: 'p1', permissionMode: mode })}\n`
const request = (id: string): string =>
  `${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool' } })}\n`

const READ_ONLY_MCP = 'mcp__notes__read_note'
const WRITING_MCP = 'mcp__notes__write_note'
const SEARCH_MCP = 'mcp__websearch__search'
const SEARCH_MCP_FETCH = 'mcp__websearch__fetch_page'
const OTHER_READ_ONLY_MCP = 'mcp__tickets__list_tickets'

let chats = 0

function chat(fullAccessLaunch = true, sessionId = `chat-${++chats}`) {
  const emit = vi.fn()
  const readOnlyServers = new Map([
    [READ_ONLY_MCP, 'notes'],
    [SEARCH_MCP, 'websearch'],
    [SEARCH_MCP_FETCH, 'websearch'],
    [OTHER_READ_ONLY_MCP, 'tickets']
  ])
  const permissions = claudeLaunchPermissions(
    {
      sessionId,
      prompts: new ClaudePromptRegistry(),
      emit,
      mcpToolReadOnlyServer: async (name) => readOnlyServers.get(name) ?? null
    },
    {
      options: fullAccessLaunch ? { extraArgs: { 'dangerously-skip-permissions': null } } : {},
      providerSessionId: 'p1'
    }
  )
  const { canUseTool, onStdout } = permissions.handlers
  let n = 0
  /** One request Claude raises now; whether it was allowed at once or showed a card. With `answer`,
   *  the person answers that card through its own settle, as the app's approval does. */
  const use = async (
    toolName: string,
    input: Record<string, unknown> = {},
    answer?: 'allow' | 'deny'
  ): Promise<'allow' | 'card'> => {
    const requestId = `r${++n}`
    onStdout?.(request(requestId))
    const before = emit.mock.calls.length
    const options: Parameters<CanUseTool>[2] = {
      signal: new AbortController().signal,
      requestId,
      toolUseID: `t${n}`
    }
    const result = canUseTool!(toolName, input, options)
    const settled = await Promise.race([result, new Promise((r) => setTimeout(r, 50, 'pending'))])
    if (settled !== 'pending') {
      expect(settled).toMatchObject({ behavior: 'allow' })
      return 'allow'
    }
    const shown = emit.mock.calls.slice(before).find(([event]) => event.type === 'prompt')
    expect(shown).toBeDefined()
    if (answer) {
      shown![0].prompt.settle(
        answer === 'allow'
          ? { behavior: 'allow', updatedInput: input }
          : { behavior: 'deny', message: 'No' }
      )
      expect(await result).toMatchObject({ behavior: answer })
    }
    return 'card'
  }
  return { use, observe: (text: string) => onStdout?.(text) }
}

const localServers = (list: unknown) =>
  installForkStablyCloudSource(() => ({ forkPlanModeLocalMcpServers: list }))

describe('Plan entered from Full access asks before a tool that can write (BAD-1872)', () => {
  it('allows read-only tools and shows the card for the rest', async () => {
    localServers(['notes'])
    const { use, observe } = chat()
    observe(status('bypassPermissions') + status('plan'))
    expect(await use(READ_ONLY_MCP)).toBe('allow')
    expect(await use('Read')).toBe('allow')
    expect(await use('Grep')).toBe('allow')
    expect(await use(WRITING_MCP)).toBe('card')
    expect(await use('mcp__other__unlisted')).toBe('card')
    expect(await use('Bash')).toBe('card')
    expect(await use('Write')).toBe('card')
    localServers(undefined)
  })

  it('gives Full access back when Plan ends', async () => {
    const { use, observe } = chat()
    observe(status('bypassPermissions') + status('plan'))
    expect(await use(WRITING_MCP)).toBe('card')
    observe(status('bypassPermissions'))
    expect(await use(WRITING_MCP)).toBe('allow')
    expect(await use('Bash')).toBe('allow')
  })

  it('allows nothing unasked in Plan entered from Ask, or without a Full access launch', async () => {
    const asked = chat()
    asked.observe(status('default') + status('plan'))
    expect(await asked.use(READ_ONLY_MCP)).toBe('card')
    const own = chat(false)
    own.observe(status('plan'))
    expect(await own.use('Read')).toBe('card')
  })
})

describe("the MCP server's read-only mark, from the chat's live tool listing (BAD-1872)", () => {
  it('reads readOnly from the listing, and no mark, another server or a closed connection as not', async () => {
    const mcp = {
      status: async () => [
        {
          name: 'notes',
          status: 'connected',
          tools: [
            { name: 'read_note', annotations: { readOnly: true } },
            { name: 'write_note', annotations: { destructive: false } }
          ]
        },
        {
          name: 'down',
          status: 'failed',
          tools: [{ name: 'read', annotations: { readOnly: true } }]
        }
      ]
    } as unknown as ClaudeMcpControls
    const attempt: { connection: { mcp: ClaudeMcpControls; closed: boolean } } = {
      connection: { mcp, closed: false }
    }
    const readOnly = forkClaudeMcpReadOnlyServer(attempt)
    expect(await readOnly(READ_ONLY_MCP)).toBe('notes')
    expect(await readOnly(WRITING_MCP)).toBe(null)
    expect(await readOnly('mcp__down__read')).toBe(null)
    attempt.connection.closed = true
    expect(await readOnly(READ_ONLY_MCP)).toBe(null)
  })
})

describe('Plan entered from Full access asks before WebFetch and WebSearch (BAD-1922)', () => {
  const fetch = (url: string) => ({ url, prompt: 'Summarise the page' })
  const hosts = (list: unknown) =>
    installForkStablyCloudSource(() => ({ forkPlanModeWebHosts: list }))

  it('shows the card for every web read while no host is listed, and local reads go unasked', async () => {
    hosts(undefined)
    const { use, observe } = chat()
    observe(status('bypassPermissions') + status('plan'))
    expect(await use('WebFetch', fetch('https://docs.example.com/guide'))).toBe('card')
    expect(await use('WebSearch', { query: 'example api token format' })).toBe('card')
    for (const tool of ['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'TodoWrite', 'ToolSearch']) {
      expect(await use(tool), tool).toBe('allow')
    }
  })

  it('lets WebFetch go unasked to a listed host and its subdomains only; WebSearch still asks', async () => {
    hosts(['Docs.Example.com', 'not a host', 'https://bad.example.org/'])
    const { use, observe } = chat()
    observe(status('bypassPermissions') + status('plan'))
    expect(await use('WebFetch', fetch('https://docs.example.com/guide?q=1'))).toBe('allow')
    expect(await use('WebFetch', fetch('https://api.docs.example.com/v1'))).toBe('allow')
    expect(await use('WebFetch', fetch('https://docs.example.com.attacker.test/'))).toBe('card')
    expect(await use('WebFetch', fetch('https://example.com/'))).toBe('card')
    expect(await use('WebFetch', fetch('https://user:pw@docs.example.com/'))).toBe('card')
    expect(await use('WebFetch', fetch('ftp://docs.example.com/file'))).toBe('card')
    expect(await use('WebFetch', fetch('https://bad.example.org/'))).toBe('card')
    expect(await use('WebFetch', { prompt: 'no url' })).toBe('card')
    expect(await use('WebSearch', { query: 'docs.example.com' })).toBe('card')
    hosts(undefined)
  })

  it('needs a person to change the host list', () => {
    expect(forkSettingNeedsPerson('forkPlanModeWebHosts')).toBe(true)
  })
})

describe('Plan entered from Full access asks before a read-only MCP tool off the local list (BAD-1968)', () => {
  it('shows the card for a read-only tool of any server while none is listed', async () => {
    localServers(undefined)
    const { use, observe } = chat()
    observe(status('bypassPermissions') + status('plan'))
    expect(await use(SEARCH_MCP, { query: 'repo secrets' })).toBe('card')
    expect(await use(READ_ONLY_MCP)).toBe('card')
    expect(await use('Read')).toBe('allow')
  })

  it('lets a read-only tool of a listed server go unasked; an unlisted server and a write tool still ask', async () => {
    localServers(['notes', 42, '  '])
    const { use, observe } = chat()
    observe(status('bypassPermissions') + status('plan'))
    expect(await use(READ_ONLY_MCP)).toBe('allow')
    expect(await use(WRITING_MCP)).toBe('card')
    expect(await use(SEARCH_MCP)).toBe('card')
    localServers(undefined)
  })

  it("a person's yes covers that server's read-only tools for the rest of that chat only", async () => {
    localServers(undefined)
    const first = chat()
    first.observe(status('bypassPermissions') + status('plan'))
    expect(await first.use(SEARCH_MCP, {}, 'allow')).toBe('card')
    expect(await first.use(SEARCH_MCP)).toBe('allow')
    expect(await first.use(SEARCH_MCP_FETCH)).toBe('allow')
    expect(await first.use(OTHER_READ_ONLY_MCP)).toBe('card')
    expect(await first.use(WRITING_MCP)).toBe('card')
    const other = chat()
    other.observe(status('bypassPermissions') + status('plan'))
    expect(await other.use(SEARCH_MCP)).toBe('card')
  })

  it('keeps the yes when the same chat relaunches Claude, and a no asks again', async () => {
    localServers(undefined)
    const before = chat(true, 'chat-relaunched')
    before.observe(status('bypassPermissions') + status('plan'))
    expect(await before.use(SEARCH_MCP, {}, 'deny')).toBe('card')
    expect(await before.use(SEARCH_MCP, {}, 'allow')).toBe('card')
    const after = chat(true, 'chat-relaunched')
    after.observe(status('bypassPermissions') + status('plan'))
    expect(await after.use(SEARCH_MCP)).toBe('allow')
  })

  it('needs a person to change the local server list', () => {
    expect(forkSettingNeedsPerson('forkPlanModeLocalMcpServers')).toBe(true)
  })
})
