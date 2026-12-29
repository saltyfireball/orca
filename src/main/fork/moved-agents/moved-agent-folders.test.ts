// BAD-2213: a chat or terminal dragged to another workspace keeps working in the folder it started
// in. A cleanup that missed it would delete that folder from under the running agent.
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { forkFiledAgentFolders, forkHoldsMovedAgent } from './moved-agent-folders'

const OLD = resolve('/work/old')
const NEW = resolve('/work/new')
const oldId = `repo-1::${OLD}`
const newId = `repo-1::${NEW}`

const chats = (records: Record<string, { launchDirectory?: string; workspaceId: string }>) =>
  ({
    listVisibleSessionIds: () => Object.keys(records),
    listBackgroundSessionIds: () => [],
    getRecord: (id: string) => ({
      launchDirectory: records[id].launchDirectory,
      location: { executionHostId: 'local', workspaceId: records[id].workspaceId }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read asks these three only.
  }) as unknown as NonNullable<Parameters<typeof forkFiledAgentFolders>[1]>

describe('an agent moved to another workspace', () => {
  it('holds the folder it started in, and not the workspace it is filed under', () => {
    const filed = forkFiledAgentFolders(
      null,
      chats({ moved: { launchDirectory: OLD, workspaceId: newId } })
    )
    expect(forkHoldsMovedAgent(oldId, filed)).toBe(true)
    expect(forkHoldsMovedAgent(newId, filed)).toBe(false)
  })

  it('counts a moved terminal by the folder its tab opens in', () => {
    const store = {
      getWorkspaceSessionHostIds: () => ['local'],
      getWorkspaceSession: () => ({
        tabsByWorktree: { [newId]: [{ startupCwd: resolve(OLD, 'app') }, {}] }
      })
    }
    expect(forkHoldsMovedAgent(oldId, forkFiledAgentFolders(store, null))).toBe(true)
  })

  it('does not hold for a folder beside it or an agent of its own', () => {
    const filed = forkFiledAgentFolders(
      null,
      chats({
        beside: { launchDirectory: resolve('/work/old-2'), workspaceId: newId },
        own: { launchDirectory: OLD, workspaceId: oldId }
      })
    )
    expect(forkHoldsMovedAgent(oldId, filed)).toBe(false)
  })
})
