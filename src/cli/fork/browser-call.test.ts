// BAD-1869: `orca <url>` run as BROWSER prints the address and exits 0, through cli-main.
import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

const URL_ARG = 'https://github.com/login/device'

async function run(argv: string[], fail: boolean) {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_AGENT_PANE', '')
  vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
  vi.stubEnv('ORCA_TAB_ID', '')
  const call = vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method) => {
    const meta = { runtimeId: 'h' }
    // No workspace or folder holds the cwd, so the page opens without a worktree selector.
    if (method === 'worktree.list') {
      return { id: 'call', ok: true, result: { worktrees: [] }, _meta: meta }
    }
    if (method === 'folderWorkspace.list') {
      return { id: 'call', ok: true, result: { folderWorkspaces: [] }, _meta: meta }
    }
    if (method !== 'browser.openUrl' || fail) {
      throw new Error('No Orca window is connected to open the page.')
    }
    return { id: 'call', ok: true, result: { browserPageId: 'page_1' }, _meta: meta }
  })
  const out: string[] = []
  const err: string[] = []
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out.push(String(chunk))
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    err.push(String(chunk))
    return true
  })
  vi.spyOn(console, 'log').mockImplementation((line) => void out.push(String(line)))
  vi.spyOn(console, 'error').mockImplementation((line) => void err.push(String(line)))
  await runCliMain(argv, process.cwd())
  return { call, out: out.join(''), err: err.join('') }
}

it('prints the address and exits 0 when no window opens the page', async () => {
  const { call, out, err } = await run([URL_ARG], true)

  expect(call).toHaveBeenCalledWith(
    'browser.openUrl',
    expect.objectContaining({ url: URL_ARG }),
    expect.anything()
  )
  expect(out).toContain(`Opening ${URL_ARG}`)
  expect(err).toContain('No Orca window is connected')
  expect(err).toContain(`Open it in a browser yourself: ${URL_ARG}`)
  expect(process.exitCode ?? 0).toBe(0)
})

it('prints the address and the tab when a window opens the page', async () => {
  const { out } = await run([URL_ARG], false)

  expect(out).toContain(`Opening ${URL_ARG}`)
  expect(out).toContain('Opened URL in tab page_1')
  expect(process.exitCode ?? 0).toBe(0)
})

it('keeps open-url --url failing with a non-zero exit', async () => {
  const { out } = await run(['open-url', '--url', URL_ARG], true)

  expect(out).not.toContain('Opening ')
  expect(process.exitCode).toBe(1)
})

it('keeps the address free of terminal control bytes', async () => {
  const { out } = await run([`${URL_ARG}?x=\u001b]0;pwn\u0007`], true)

  expect(out).not.toContain('\u001b')
  expect(process.exitCode ?? 0).toBe(0)
})
