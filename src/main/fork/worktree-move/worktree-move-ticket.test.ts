// BAD-1689: a workspace move's ticket lets the import set the new workspace's review base, so an
// agent's fork.worktreeMove.begin waits for a person, and the ticket names the workspace the move
// creates (the target's repo and the branch): an import for another workspace keeps no carried base.
// Through the real RPC dispatcher and fork.worktreeMove methods, the real person gate and the target's
// real move service and base handover over an in-memory workspace store.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { ForkWorktreeMoveImportParams } from '../../../shared/fork/worktree-move/worktree-move-wire'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { FORK_WORKTREE_MOVE_METHODS } from '../../runtime/rpc/methods/fork/fork-worktree-move'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'
import { worktreeMoveBaseDeps } from './worktree-move-base'
import { WorktreeMoveService } from './worktree-move-service'

const MOVE = { repo: 'id:repo_1', branch: 'team/task' }
const RECORDED = { ref: 'origin/main', sha: 'a'.repeat(40) }
const CHOSEN = { ref: 'origin/main', sha: 'f'.repeat(40) }

let home: string
let metas: Map<string, Partial<WorktreeMeta>>

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'move-ticket-'))
  metas = new Map()
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  await rm(home, { recursive: true, force: true })
})

const begin = (
  params: Record<string, unknown>,
  options: Parameters<RpcDispatcher['dispatch']>[1]
) =>
  new RpcDispatcher({
    runtime: new OrcaRuntimeService(),
    methods: FORK_WORKTREE_MOVE_METHODS
  }).dispatch({ id: '1', authToken: 'owner', method: 'fork.worktreeMove.begin', params }, options)

async function ticketFrom(options: Parameters<RpcDispatcher['dispatch']>[1]): Promise<string> {
  const reply = await begin(MOVE, options)
  if (!reply.ok) {
    throw new Error(JSON.stringify(reply))
  }
  return (reply.result as { moveTicket: string }).moveTicket
}

/** A workspace Orca created just now (after the ticket), with the base its own create recorded. */
function workspace(id: string, repoId: string, branch: string) {
  metas.set(id, { orcaCreatedAt: Date.now(), forkCreationBase: { ...RECORDED } })
  const store = {
    getWorktreeMetaForHost: (worktreeId: string) => metas.get(worktreeId),
    setWorktreeMeta: (target: { id: string }, meta: Partial<WorktreeMeta>) =>
      metas.set(target.id, { ...metas.get(target.id), ...meta })
  }
  const unused = async () => {
    throw new Error('not used by an import without a patch')
  }
  return new WorktreeMoveService({
    fs: {
      size: async () => null,
      read: unused,
      write: unused,
      exists: async () => false,
      rename: unused,
      copy: unused,
      tempDir: unused,
      remove: unused
    },
    home: () => home,
    claudeHome: () => join(home, '.claude'),
    codexHome: () => join(home, '.codex'),
    now: () => new Date(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the import reads only these fields.
    showWorktree: async () =>
      ({ id, repoId, git: { path: join(home, id), branch: `refs/heads/${branch}` } }) as never,
    git: unused,
    gitBuffer: unused,
    records: () => [],
    summary: () => undefined,
    stopTurn: async () => true,
    findTranscript: async () => null,
    isWslPath: () => false,
    sleep: async () => undefined,
    moveBase: worktreeMoveBaseDeps({
      parts: {
        commands: {
          resolveRuntimeFileTarget: async () => ({ executionHostId: 'local' as const })
        },
        host: { requireStore: () => store as never }
      }
    })
  })
}

const importWith = (service: WorktreeMoveService, id: string, moveTicket: string) =>
  service.import(
    ForkWorktreeMoveImportParams.parse({
      worktree: `id:${id}`,
      sourcePath: '/elsewhere/work',
      sourceHome: '/home/someone',
      creationBase: CHOSEN,
      moveTicket
    })
  )

describe("an agent's fork.worktreeMove.begin waits for a person (BAD-1689)", () => {
  it("refuses an agent's call from this host's shell or a paired computer with no window", async () => {
    for (const caller of [{ kind: 'local-cli' }, { kind: 'paired-device', deviceId: 'pc-1' }]) {
      const reply = await begin(
        { ...MOVE, callerAgentMarker: 'CLAUDECODE' },
        { caller: caller as never }
      )
      expect(reply.ok).toBe(false)
      expect(JSON.stringify(reply)).toMatch(
        /moving a workspace onto this host with its review base .* needs a person, and an agent/u
      )
    }
  })

  it('issues the ticket once the person allows it, naming the branch and repo', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return asks.length > 1
    })
    const agent = { ...MOVE, callerAgentMarker: 'CODEX_THREAD_ID' }
    expect((await begin(agent, { caller: { kind: 'local-cli' } })).ok).toBe(false)
    expect((await begin(agent, { caller: { kind: 'local-cli' } })).ok).toBe(true)
    expect(asks.map((ask) => ask.action)).toEqual(['worktree-move-begin', 'worktree-move-begin'])
    expect(asks[0]!.detail).toBe('Branch team/task into id:repo_1.')
  })

  it("issues at once to the window, a paired window and a person's own terminal", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    expect((await begin(MOVE, { caller: { kind: 'desktop' } })).ok).toBe(true)
    expect(
      // A paired window shows its claim; a paired client that shows none is an agent (BAD-1824).
      (
        await begin(MOVE, {
          pairedDeviceId: 'pc-1',
          clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
        })
      ).ok
    ).toBe(true)
    expect((await begin(MOVE, { caller: { kind: 'local-cli' } })).ok).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('refuses a begin that names no workspace (an older mover gets no ticket)', async () => {
    const reply = await begin({}, { caller: { kind: 'desktop' } })
    expect(reply.ok).toBe(false)
  })
})

describe('a move ticket is bound to the workspace it names (BAD-1689)', () => {
  it('keeps the carried base on the workspace the ticket names', async () => {
    const moveTicket = await ticketFrom({ caller: { kind: 'desktop' } })
    const service = workspace('moved', 'repo_1', 'team/task')

    expect((await importWith(service, 'moved', moveTicket)).creationBase).toBe('kept')
    expect(metas.get('moved')?.forkCreationBase).toEqual(CHOSEN)
  })

  it('keeps nothing on a new workspace on another branch or in another repo', async () => {
    for (const [id, repoId, branch] of [
      ['other-branch', 'repo_1', 'team/own-work'],
      ['other-repo', 'repo_2', 'team/task']
    ] as const) {
      const moveTicket = await ticketFrom({ caller: { kind: 'desktop' } })
      const service = workspace(id, repoId, branch)

      expect((await importWith(service, id, moveTicket)).creationBase).toBe('not-kept')
      expect(metas.get(id)?.forkCreationBase).toEqual(RECORDED)
    }
  })
})
