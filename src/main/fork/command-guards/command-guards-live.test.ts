// Proof for COMMAND_GUARD_SURFACE_PROOFS.terminal: the terminal hook's answer denies a force push
// to the default branch and the block lands in the audit list.
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { installForkWorkspaceFolders } from '../workspace-folder/workspace-folder-path'
import { forkChatGuardOptions } from './command-guards-native-chat'
import { listCommandGuardAudit } from './command-guards-audit'
import { forkCommandGuardAnswer, startForkCommandGuards } from './command-guards-live'
import { forkCommandGuardStatus } from './command-guards-status'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'guard-live-'))
  mkdirSync(join(root, '.git'))
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  startForkCommandGuards({
    parts: { host: { requireStore: () => ({ getSettings: () => ({}), getRepos: () => [] }) } }
  })
  const folders: Record<string, Partial<FolderWorkspace>> = {
    notes: { id: 'notes', folderPath: root, projectGroupId: 'group-1' },
    remote: { id: 'remote', folderPath: root, projectGroupId: 'group-1', connectionId: 'ssh-1' }
  }
  installForkWorkspaceFolders({
    parts: {
      host: {
        requireStore: () => ({
          getFolderWorkspace: (id) => folders[id] as FolderWorkspace | undefined,
          getProjectGroups: () => []
        })
      }
    }
  })
})

afterEach(() => {
  installForkWorkspaceFolders(null)
  rmSync(root, { recursive: true, force: true })
})

const body = (command: string): unknown => ({
  payload: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }
})

describe('command guard proof: terminal', () => {
  it('denies a force push to the default branch and audits it', async () => {
    const before = listCommandGuardAudit(500).length
    const answer = await forkCommandGuardAnswer(
      'claude',
      body('git push --force origin main'),
      { paneKey: 'tab:1', worktreeId: `repo1::${root}`, hookEventName: 'PreToolUse' },
      true
    )
    expect(JSON.parse(answer ?? '{}').hookSpecificOutput.permissionDecision).toBe('deny')
    expect(listCommandGuardAudit(500)).toHaveLength(before + 1)
    expect(listCommandGuardAudit(1)[0]).toMatchObject({ agent: 'claude', rule: 'force-push' })
  })

  it('reads a heredoc body as data, and as commands when a shell reads it (BAD-785)', async () => {
    const owner = { paneKey: 'tab:1', worktreeId: `repo1::${root}`, hookEventName: 'PreToolUse' }
    const ask = (command: string): Promise<string | null> =>
      forkCommandGuardAnswer('claude', body(command), owner, true)
    expect(await ask("cat > notes.md <<'EOF'\nit's a `quoted` note\nEOF")).toBeNull()
    expect(await ask("git commit -F - <<'EOF'\nfix: user's input\nEOF")).toBeNull()
    expect(await ask("bash <<'EOF'\ngit push --force origin main\nEOF")).toContain('force-push')
    expect(await ask("cat <<'EOF' | bash\ngit push --force origin main\nEOF")).toContain(
      'force-push'
    )
  })

  it('lets a script that does not read the answer through', async () => {
    const answer = await forkCommandGuardAnswer(
      'claude',
      body('git push --force origin main'),
      { paneKey: 'tab:1', worktreeId: `repo1::${root}`, hookEventName: 'PreToolUse' },
      false
    )
    expect(answer).toBeNull()
  })

  it('reports the terminal as guarded only because this test exists', async () => {
    const terminal = forkCommandGuardStatus([]).surfaces?.find((row) => row.surface === 'terminal')
    expect(terminal).toMatchObject({
      guarded: true,
      proof: 'src/main/fork/command-guards/command-guards-live.test.ts'
    })
  })
})

describe('command guard proof: terminal in a folder workspace', () => {
  it('denies a force push to the default branch from a folder workspace and audits it', async () => {
    const before = listCommandGuardAudit(500).length
    const answer = await forkCommandGuardAnswer(
      'claude',
      body('git push --force origin main'),
      { paneKey: 'tab:2', worktreeId: 'folder:notes', hookEventName: 'PreToolUse' },
      true
    )
    expect(JSON.parse(answer ?? '{}').hookSpecificOutput.permissionDecision).toBe('deny')
    expect(listCommandGuardAudit(500)).toHaveLength(before + 1)
    expect(listCommandGuardAudit(1)[0]).toMatchObject({
      rule: 'force-push',
      surface: 'terminal',
      workspaceId: 'folder:notes'
    })
  })

  it('lets a folder workspace with no folder here through and says so in the status', async () => {
    for (const worktreeId of ['folder:remote', 'folder:gone']) {
      const answer = await forkCommandGuardAnswer(
        'claude',
        body('git push --force origin main'),
        { paneKey: 'tab:3', worktreeId, hookEventName: 'PreToolUse' },
        true
      )
      expect(answer).toBeNull()
    }
    const live = ['folder:remote', 'folder:gone'].map((worktreeId) => ({
      worktreeId,
      paneKey: 'tab:3',
      agentType: 'claude'
    }))
    const terminal = forkCommandGuardStatus(live).surfaces?.find(
      (row) => row.surface === 'terminal'
    )
    expect(terminal?.guarded).toBe(false)
    expect(terminal?.note).toMatch(/^unguarded: 2 workspaces with no folder on this host/)
  })

  it('clears the terminal row once those workspaces have no live agent', async () => {
    await forkCommandGuardAnswer(
      'claude',
      body('git push --force origin main'),
      { paneKey: 'tab:4', worktreeId: 'folder:gone', hookEventName: 'PreToolUse' },
      true
    )
    const status = (live: { worktreeId: string; paneKey: string }[]) =>
      forkCommandGuardStatus(live).surfaces?.find((row) => row.surface === 'terminal')
    expect(status([{ worktreeId: 'folder:gone', paneKey: 'tab:4' }])?.guarded).toBe(false)
    expect(status([{ worktreeId: 'folder:notes', paneKey: 'tab:5' }])).toMatchObject({
      guarded: true,
      note: expect.stringMatching(/^Claude Code in a terminal/)
    })
  })
})

// BAD-1647: the git state is read with fs/promises, and the verdict is still decided before the
// hook answers: a linked worktree's HEAD and its shared origin/HEAD, and a folder `-C` names.
describe('command guard git state through the terminal hook', () => {
  it("denies a history rewrite on the default branch a linked worktree's shared refs name, here and through -C", async () => {
    const common = join(root, 'shared.git')
    const linked = join(common, 'worktrees', 'side')
    mkdirSync(join(common, 'refs', 'remotes', 'origin'), { recursive: true })
    mkdirSync(linked, { recursive: true })
    writeFileSync(
      join(common, 'refs', 'remotes', 'origin', 'HEAD'),
      'ref: refs/remotes/origin/trunk\n'
    )
    writeFileSync(join(linked, 'commondir'), '../..\n')
    const checkout = (folder: string, branch: string) => {
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, '.git'), `gitdir: ${linked}\n`)
      writeFileSync(join(linked, 'HEAD'), `ref: refs/heads/${branch}\n`)
    }
    const side = join(root, 'side')
    checkout(side, 'trunk')
    mkdirSync(join(side, 'src'))
    const ask = (worktree: string, command: string): Promise<string | null> =>
      forkCommandGuardAnswer(
        'claude',
        body(command),
        { paneKey: 'tab:4', worktreeId: `repo1::${worktree}`, hookEventName: 'PreToolUse' },
        true
      )
    expect(await ask(join(side, 'src'), 'git reset --hard HEAD~1')).toContain(
      'default-branch-rewrite'
    )
    expect(await ask(root, `git -C ${join(side, 'src')} rebase main`)).toContain(
      'default-branch-rewrite'
    )
    checkout(side, 'feature')
    expect(await ask(join(side, 'src'), 'git reset --hard HEAD~1')).toBeNull()
    expect(await ask(root, `git -C ${join(side, 'src')} rebase main`)).toBeNull()
  })
})

// BAD-2252: Claude Code names the folder its shell is in, which an earlier call may have changed.
describe('the folder the hook names', () => {
  const ask = (command: string, cwd?: string): Promise<string | null> =>
    forkCommandGuardAnswer(
      'claude',
      {
        payload: JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command },
          cwd
        })
      },
      { paneKey: 'tab:1', worktreeId: `repo1::${join(root, 'app')}`, hookEventName: 'PreToolUse' },
      true
    )

  beforeEach(() => {
    mkdirSync(join(root, 'app', '.git'), { recursive: true })
    mkdirSync(join(root, 'app', 'sub'))
    writeFileSync(join(root, 'app', '.git', 'HEAD'), 'ref: refs/heads/feature\n')
    const store = { getSettings: () => ({ forkCommandGuardAllowTempDeletes: false }) }
    startForkCommandGuards({ parts: { host: { requireStore: () => store } } })
  })

  it('is where relative paths and the branch are read from', async () => {
    expect(await ask('rm -rf ../dist')).toContain('delete-outside-workspace')
    expect(await ask('rm -rf ../dist', join(root, 'app', 'sub'))).toBeNull()
    expect(await ask('rm -rf dist', root)).toContain('delete-outside-workspace')
    expect(await ask('git reset --hard')).toBeNull()
    expect(await ask('git reset --hard', root)).toContain('default-branch-rewrite')
    expect(await ask('cd - && git reset --hard')).toContain('cannot tell which folder')
  })

  it('is read from a native chat too', async () => {
    const { hooks } = forkChatGuardOptions<Pick<Options, 'hooks'>>({}, 'c1', join(root, 'app'))
    const hook = hooks!.PreToolUse![0]!.hooks[0]!
    const chatAsk = async (cwd: string) =>
      JSON.stringify(
        await hook(
          {
            hook_event_name: 'PreToolUse',
            tool_name: 'Bash',
            tool_input: { command: 'git reset --hard' },
            tool_use_id: 'use-1',
            session_id: 'c1',
            transcript_path: '',
            cwd
          },
          'use-1',
          { signal: new AbortController().signal }
        )
      )
    expect(await chatAsk(join(root, 'app'))).toBe('{}')
    expect(await chatAsk(root)).toContain('default-branch-rewrite')
  })

  it.skipIf(process.platform === 'win32')('may be named behind a link', async () => {
    symlinkSync(join(root, 'app'), join(root, 'link'))
    expect(await ask('rm -rf dist', join(root, 'link', 'sub'))).toBeNull()
    expect(await ask('rm -rf ../../dist', join(root, 'link', 'sub'))).toContain(
      'delete-outside-workspace'
    )
  })
})
