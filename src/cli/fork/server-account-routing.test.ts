// BAD-939: the Claude token account forms act on the paired server --environment names.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_HANDLERS } from '../accounts/account'
import { ignoresRemoteSelection } from '../dispatch/remote-selection-scope'
import { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { accountFormActsOnServer } from './server-account-routing'

const SERVER: [string, string] = ['environment', 'build-box']
const TOKEN_ADD: [string, string | boolean][] = [
  ['agent', 'claude'],
  ['label', 'Account A'],
  ['token-kind', 'oauth-token'],
  ['token-command', 'stub-command']
]

function flags(...entries: [string, string | boolean][]): Map<string, string | boolean> {
  return new Map(entries)
}

afterEach(() => vi.restoreAllMocks())

describe('which account forms follow --environment', () => {
  it('routes the token forms to the server', () => {
    expect(accountFormActsOnServer('add', flags(SERVER, ...TOKEN_ADD))).toBe(true)
    expect(accountFormActsOnServer('list', flags(SERVER))).toBe(true)
    expect(accountFormActsOnServer('list', flags(SERVER, ['agent', 'claude']))).toBe(true)
    expect(accountFormActsOnServer('select', flags(SERVER, ['agent', 'claude']))).toBe(true)
    expect(accountFormActsOnServer('rm', flags(SERVER, ['agent', 'claude']))).toBe(true)
    expect(accountFormActsOnServer('add', flags(['pairing-code', 'x'], ...TOKEN_ADD))).toBe(true)
    expect(accountFormActsOnServer('which', flags(SERVER))).toBe(true)
    expect(accountFormActsOnServer('move', flags(['pairing-code', 'x']))).toBe(true)
  })

  it('keeps every other form on this machine', () => {
    expect(accountFormActsOnServer('add', flags(SERVER, ['agent', 'claude']))).toBe(false)
    expect(accountFormActsOnServer('list', flags(SERVER, ['agent', 'codex']))).toBe(false)
    expect(accountFormActsOnServer('select', flags(SERVER, ['agent', 'codex']))).toBe(false)
    expect(accountFormActsOnServer('rm', flags(SERVER))).toBe(false)
    expect(accountFormActsOnServer('list', flags(['environment', 'local']))).toBe(false)
    expect(accountFormActsOnServer('list', flags())).toBe(false)
  })

  it('lets dispatch pick the server for those forms only', () => {
    expect(ignoresRemoteSelection(['account', 'add'], flags(SERVER, ...TOKEN_ADD))).toBe(false)
    expect(ignoresRemoteSelection(['account', 'add'], flags(SERVER))).toBe(true)
    expect(ignoresRemoteSelection(['account', 'list'], flags())).toBe(true)
    expect(ignoresRemoteSelection(['account', 'list'], flags(SERVER))).toBe(false)
    expect(ignoresRemoteSelection(['account', 'move'], flags(SERVER))).toBe(false)
    expect(ignoresRemoteSelection(['account', 'which'], flags())).toBe(true)
  })
})

/** The CLI client a paired server would give: a remote RuntimeClient answering these methods. */
function pairedServer(answers: Record<string, unknown>) {
  const client = new RuntimeClient('/tmp/orca-server-account-test', 60_000, null, null)
  vi.spyOn(client, 'isRemote', 'get').mockReturnValue(true)
  const call = vi.fn(async (method: string) => {
    const reply: RuntimeRpcSuccess<unknown> = {
      id: 'req',
      ok: true,
      result: answers[method],
      _meta: { runtimeId: 'server-1' }
    }
    return reply
  })
  vi.spyOn(client, 'call').mockImplementation(call)
  return { client, call }
}

const STATE = {
  accounts: [{ id: 'acc-1', email: 'Account A', tokenAuth: { kind: 'oauth-token' } }]
}

describe('the account handlers on a named server', () => {
  it('adds a token account through the server client, not this machine', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { client, call } = pairedServer({ 'fork.claudeTokenAccount.add': STATE })
    await ACCOUNT_HANDLERS['account add']({
      flags: flags(SERVER, ...TOKEN_ADD, ['select', true]),
      client,
      cwd: '/tmp/worktree',
      json: false
    })
    expect(call).toHaveBeenCalledWith(
      'fork.claudeTokenAccount.add',
      { name: 'Account A', kind: 'oauth-token', command: 'stub-command', select: true },
      expect.anything()
    )
  })

  it('selects and removes a Claude account by label on the server', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { client, call } = pairedServer({
      'accounts.list': { claude: STATE, codex: { accounts: [] } },
      'accounts.selectClaude': STATE,
      'accounts.removeClaude': { accounts: [] }
    })
    const base = { client, cwd: '/tmp/worktree', json: false }
    const forAccount = flags(SERVER, ['agent', 'claude'], ['account', 'account a'])
    await ACCOUNT_HANDLERS['account select']({ ...base, flags: forAccount })
    expect(call).toHaveBeenCalledWith('accounts.selectClaude', { accountId: 'acc-1' })
    await ACCOUNT_HANDLERS['account rm']({ ...base, flags: forAccount })
    expect(call).toHaveBeenCalledWith('accounts.removeClaude', { accountId: 'acc-1' })
  })

  it('still refuses --environment on a form that acts on this machine', async () => {
    const { client } = pairedServer({})
    await expect(
      ACCOUNT_HANDLERS['account rm']({
        flags: flags(SERVER, ['agent', 'codex'], ['account', 'x']),
        client,
        cwd: '/tmp/worktree',
        json: false
      })
    ).rejects.toThrow('does not retarget')
  })
})
