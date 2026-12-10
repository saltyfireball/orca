// Read and classify Swarm worker state from Antigravity's local members.json snapshot.

import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { NativeChatSubagentState } from '../../shared/native-chat/native-chat-types'
import { isMissingFsError } from './antigravity-brain-paths'

const MAX_MEMBERS_BYTES = 256 * 1024

const rawMemberSchema = lazyZodSchema(() =>
  z.looseObject({
    conversation_id: z.string().optional(),
    role: z.string().optional(),
    desired_state: z.string().optional(),
    phase: z.string().optional(),
    wake_mode: z.string().optional(),
    killed: z.boolean().optional(),
    model: z.string().optional(),
    applied_model: z.string().optional(),
    desired_model: z.string().optional()
  })
)

const membersFileSchema = lazyZodSchema(() =>
  z.looseObject({
    members: z.record(z.string(), rawMemberSchema).optional()
  })
)

export type SwarmMemberSnapshot = {
  id: string
  label: string
  state: NativeChatSubagentState
}

/** `confirmed: false` marks a snapshot whose file may still be rewritten within the same timestamp
 *  tick at the same size, which its stat alone cannot show. */
export type SwarmMembersStat = {
  mtimeMs: number
  size: number
  digest?: string
  confirmed?: boolean
}

export type SwarmMembersReadResult =
  | { kind: 'unchanged' | 'missing' | 'invalid' | 'error' }
  | { kind: 'confirmed'; stat: SwarmMembersStat }
  | {
      kind: 'snapshot'
      stat: SwarmMembersStat
      members: SwarmMemberSnapshot[]
    }

export async function readSwarmMembersFile(
  membersPath: string,
  prevStat: SwarmMembersStat,
  forceRead = false
): Promise<SwarmMembersReadResult> {
  let st
  try {
    st = await stat(membersPath)
  } catch (error) {
    return { kind: isMissingFsError(error) ? 'missing' : 'error' }
  }
  if (!st.isFile()) {
    return { kind: 'missing' }
  }
  const sameStat = st.mtimeMs === prevStat.mtimeMs && st.size === prevStat.size
  if (!forceRead && sameStat && prevStat.confirmed !== false) {
    return { kind: 'unchanged' }
  }
  if (st.size > MAX_MEMBERS_BYTES) {
    return { kind: 'invalid' }
  }
  let text: string
  try {
    text = await readFile(membersPath, 'utf8')
  } catch {
    return { kind: 'error' }
  }
  const digest = createHash('sha256').update(text).digest('hex')
  const stamp = { mtimeMs: st.mtimeMs, size: st.size, digest }
  // The read after a snapshot settles it: a same-size rewrite inside one coarse mtime tick (Linux
  // stamps files from a 4 ms clock) keeps the stat, so only the contents show it.
  if (!forceRead && sameStat && digest === prevStat.digest) {
    return { kind: 'confirmed', stat: { ...stamp, confirmed: true } }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { kind: 'invalid' }
  }
  const parsed = membersFileSchema.safeParse(raw)
  if (!parsed.success || !parsed.data.members) {
    return { kind: 'invalid' }
  }
  const members: SwarmMemberSnapshot[] = []
  for (const [name, member] of Object.entries(parsed.data.members)) {
    if (member.role === 'coordinator' || name === 'coordinator') {
      continue
    }
    const id = member.conversation_id?.trim()
    if (!id) {
      continue
    }
    const phase = (member.phase ?? '').toUpperCase()
    const desired = (member.desired_state ?? '').toUpperCase()
    const wakeMode = (member.wake_mode ?? '').toLowerCase()
    const state: NativeChatSubagentState =
      member.killed === true ||
      phase === 'KILLED' ||
      desired === 'KILLED' ||
      phase === 'STOPPED' ||
      desired === 'STOPPED'
        ? 'stopped'
        : wakeMode === 'mentions' ||
            wakeMode === 'anything' ||
            wakeMode === 'all' ||
            wakeMode === 'any'
          ? 'idle'
          : 'working'
    const model = member.applied_model || member.model || member.desired_model
    members.push({ id, label: model ? `${name} (${model})` : name, state })
  }
  return { kind: 'snapshot', stat: { ...stamp, confirmed: false }, members }
}
