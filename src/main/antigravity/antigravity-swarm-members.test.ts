import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readSwarmMembersFile } from './antigravity-swarm-members'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function memberState(member: Record<string, unknown>): Promise<string | undefined> {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-swarm-'))
  tempDirs.push(dir)
  const membersPath = join(dir, 'members.json')
  writeFileSync(
    membersPath,
    JSON.stringify({
      members: {
        monitor: { conversation_id: 'monitor-conv', role: 'worker', phase: 'RUNNING', ...member }
      }
    })
  )
  const read = await readSwarmMembersFile(membersPath, { mtimeMs: 0, size: 0 })
  return read.kind === 'snapshot' ? read.members[0]?.state : undefined
}

describe('Swarm members.json state', () => {
  it('reads a member parked on any post as idle, and one a post woke as working', async () => {
    expect(await memberState({ wake_mode: 'anything', killed: false })).toBe('idle')
    expect(await memberState({ wake_mode: 'mentions', killed: false })).toBe('idle')
    expect(await memberState({ wake_mode: 'working', killed: false })).toBe('working')
  })
})

describe('Swarm members.json change detection', () => {
  it('sees a same-size rewrite that keeps the mtime, and settles once the next read matches', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-agy-swarm-'))
    tempDirs.push(dir)
    const membersPath = join(dir, 'members.json')
    // Both writes land in one timestamp tick, as they can on a coarse file system clock.
    const write = (name: string, id: string): void => {
      writeFileSync(
        membersPath,
        JSON.stringify({ members: { [name]: { conversation_id: id, role: 'worker' } } })
      )
      utimesSync(membersPath, 1_700_000_000, 1_700_000_000)
    }
    write('b', 'conv-b')
    const first = await readSwarmMembersFile(membersPath, { mtimeMs: 0, size: 0 })
    expect(first.kind).toBe('snapshot')
    if (first.kind !== 'snapshot') {
      return
    }
    write('c', 'conv-c')
    const second = await readSwarmMembersFile(membersPath, first.stat)
    expect(second.kind === 'snapshot' ? second.members.map((m) => m.id) : second.kind).toEqual([
      'conv-c'
    ])
    if (second.kind !== 'snapshot') {
      return
    }
    const third = await readSwarmMembersFile(membersPath, second.stat)
    expect(third.kind).toBe('confirmed')
    if (third.kind !== 'confirmed') {
      return
    }
    expect(await readSwarmMembersFile(membersPath, third.stat)).toEqual({ kind: 'unchanged' })
  })
})
