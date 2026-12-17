// BAD-1872: in Plan entered from Full access, Orca allows a Claude permission request only for a
// tool known to be read-only (Claude's own readers, or an MCP tool its server marks read-only); any
// other shows the person's card. Plan entered from Ask allows nothing, and leaving Plan gives Full
// access back. Through claudeLaunchPermissions with a Full access launch and Claude's status frames.
import { describe, expect, it, vi } from 'vitest'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import { ClaudePromptRegistry } from '../../claude/structured/permissions/claude-prompt-registry'
import { claudeLaunchPermissions } from '../../claude/structured/permissions/claude-structured-inbound-control'
import type { ClaudeMcpControls } from '../../claude/sdk-transport/claude-agent-sdk-control-requests'
import { forkClaudeMcpToolReadOnly } from './claude-plan-mcp-read-only'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { forkSettingNeedsPerson } from '../../../shared/fork/settings-catalog/settings-access'

const status = (mode: string): string =>
  `${JSON.stringify({ type: 'system', subtype: 'status', session_id: 'p1', permissionMode: mode })}\n`
const request = (id: string): string =>
  `${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool' } })}\n`

const READ_ONLY_MCP = 'mcp__notes__read_note'
const WRITING_MCP = 'mcp__notes__write_note'

function chat(fullAccessLaunch = true) {
  const emit = vi.fn()
  const marks = new Map([
    [READ_ONLY_MCP, true],
    [WRITING_MCP, false]
  ])
  const permissions = claudeLaunchPermissions(
    {
      sessionId: 's1',
      prompts: new ClaudePromptRegistry(),
      emit,
      mcpToolReadOnly: async (name) => marks.get(name) ?? false
    },
    {
      options: fullAccessLaunch ? { extraArgs: { 'dangerously-skip-permissions': null } } : {},
      providerSessionId: 'p1'
    }
  )
  const { canUseTool, onStdout } = permissions.handlers
  let n = 0
  /** One request Claude raises now; whether it was allowed at once or showed a card. */
  const use = async (
    toolName: string,
    input: Record<string, unknown> = {}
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
    expect(emit.mock.calls.slice(before).some(([event]) => event.type === 'prompt')).toBe(true)
    return 'card'
  }
  return { use, observe: (text: string) => onStdout?.(text) }
}

describe('Plan entered from Full access asks before a tool that can write (BAD-1872)', () => {
  it('allows read-only tools and shows the card for the rest', async () => {
    const { use, observe } = chat()
    observe(status('bypassPermissions') + status('plan'))
    expect(await use(READ_ONLY_MCP)).toBe('allow')
    expect(await use('Read')).toBe('allow')
    expect(await use('Grep')).toBe('allow')
    expect(await use(WRITING_MCP)).toBe('card')
    expect(await use('mcp__other__unlisted')).toBe('card')
    expect(await use('Bash')).toBe('card')
    expect(await use('Write')).toBe('card')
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
    const readOnly = forkClaudeMcpToolReadOnly(attempt)
    expect(await readOnly(READ_ONLY_MCP)).toBe(true)
    expect(await readOnly(WRITING_MCP)).toBe(false)
    expect(await readOnly('mcp__down__read')).toBe(false)
    attempt.connection.closed = true
    expect(await readOnly(READ_ONLY_MCP)).toBe(false)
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
