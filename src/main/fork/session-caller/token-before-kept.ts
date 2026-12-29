// BAD-2142 (FORK.md "A chat is named only from its own process"): a job a chat left running before this
// host began to keep spawn tokens holds one it cannot know. Such a job began before then and has the
// token in its own environment; a token made up since is in no process that old.
// Keep electron out of this file: orcad loads it.
import { readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { spawnTokenFromEnvironBlock } from '../../runtime/agent-session/ownership/agent-session-spawn-token-readback'
import { forkTokensKeptSince } from './given-spawn-tokens'

/** `ps` puts the environment after the command, with spaces between. Null when it shows none. */
async function darwinHolds(pid: number, token: string): Promise<boolean | null> {
  const result = await runProcess({
    program: '/bin/ps',
    args: ['eww', '-o', 'command=', '-p', String(pid)],
    timeoutMs: 3_000,
    maxOutputBytes: 4 * 1024 * 1024
  }).catch(() => null)
  const words = result?.code === 0 ? result.stdout.trim().split(/\s+/) : []
  return words.some((word) => word.startsWith('PATH='))
    ? words.includes(`${ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV}=${token}`)
    : null
}

/** Whether process `pid` was started with `token`; null when its environment cannot be read. */
async function startedWith(pid: number, token: string): Promise<boolean | null> {
  if (process.platform === 'darwin') {
    return darwinHolds(pid, token)
  }
  const block = await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => null)
  return block === null ? null : spawnTokenFromEnvironBlock(block) === token
}

/** Whether a process of `path` began before tokens were kept and may hold `token` from then. */
export async function forkTokenFromBeforeKept(
  path: readonly number[],
  token: string
): Promise<boolean> {
  const since = await forkTokensKeptSince()
  if (since === null) {
    return false
  }
  for (const pid of path) {
    const started = await readProcessStartTimeMs(pid)
    // An environment that cannot be read (macOS hides its own shells') is no proof against the job.
    if (started !== null && started < since && (await startedWith(pid, token)) !== false) {
      return true
    }
  }
  return false
}
