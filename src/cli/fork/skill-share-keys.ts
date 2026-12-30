// `orca skills share` of a skill that holds a key (FORK.md, BAD-2264): the host refuses with the files
// and lines; a person at a terminal is shown them and may go on, an agent is not asked.
import { pairingAgentMarker } from '#shared/fork/pairing-person'
import { SKILL_SHARE_HOLDS_KEY_CODE } from '#shared/fork/skill-share-keys'
import { pluginDevWatchConfirmFor } from '../plugins/dev-watch/plugin-dev-watch-approval'
import { RuntimeClientError } from '../runtime/connection/types'

type Choice = { includeEnvFiles?: true; keysSeen?: string }

function keyLines(error: unknown): string | undefined {
  if (!(error instanceof RuntimeClientError) || error.code !== SKILL_SHARE_HOLDS_KEY_CODE) {
    return undefined
  }
  const { data } = error
  return typeof data === 'object' && data && 'lines' in data && typeof data.lines === 'string'
    ? data.lines
    : undefined
}

export async function shareSkillsWithPerson<T>(
  options: { json: boolean; includeEnvFiles: boolean },
  share: (choice: Choice) => Promise<T>
): Promise<T> {
  const agent = pairingAgentMarker(process.env) !== undefined
  if (options.includeEnvFiles && agent) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Only a person can share .env files: --include-env-files is refused from an agent. Nothing was uploaded.'
    )
  }
  const confirm = agent ? undefined : pluginDevWatchConfirmFor(options.json)
  const choice: Choice = options.includeEnvFiles ? { includeEnvFiles: true } : {}
  for (;;) {
    try {
      return await share(choice)
    } catch (error) {
      const lines = keyLines(error)
      // The same lines refused again is no question to repeat.
      if (!confirm || lines === undefined || lines === choice.keysSeen) {
        throw error
      }
      const yes = await confirm(
        `It looks like it holds a key or password in ${lines}.\nAnyone with the link could read it. Share it anyway? [y/N] `
      )
      if (!yes) {
        throw new RuntimeClientError(
          SKILL_SHARE_HOLDS_KEY_CODE,
          'Not shared. Nothing was uploaded.'
        )
      }
      choice.keysSeen = lines
    }
  }
}
