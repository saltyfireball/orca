// `orca artifacts share` and `update` of a file that holds a key (FORK.md, BAD-2194): an agent is
// refused; a person at a terminal is asked. Lines and kinds only: the value is never printed.
import { artifactSecretLines, findArtifactSecrets } from '#shared/fork/artifact-secrets'
import { pairingAgentMarker } from '#shared/fork/pairing-person'
import { pluginDevWatchConfirmFor } from '../plugins/dev-watch/plugin-dev-watch-approval'
import { RuntimeClientError } from '../runtime/connection/types'

export const ARTIFACT_HOLDS_KEY_CODE = 'artifact_holds_key'

export async function assertArtifactHoldsNoKey(content: string, json: boolean): Promise<void> {
  const secrets = findArtifactSecrets(content)
  if (secrets.length === 0) {
    return
  }
  const lines = artifactSecretLines(secrets)
  const confirm = pairingAgentMarker(process.env) ? undefined : pluginDevWatchConfirmFor(json)
  if (!confirm) {
    throw new RuntimeClientError(
      ARTIFACT_HOLDS_KEY_CODE,
      `Not shared: the file looks like it holds a key or password on ${lines}. Nothing was uploaded.`,
      {
        secrets,
        nextSteps: [
          'Take the value out of the file, or put a placeholder such as <token> in its place, and run the command again.',
          'Only a person can share the file as it is: from a terminal, or with Share as artifact in the app.'
        ]
      }
    )
  }
  const yes = await confirm(
    `The file looks like it holds a key or password on ${lines}.\nAnyone with the link could read it. Share it anyway? [y/N] `
  )
  if (!yes) {
    throw new RuntimeClientError(ARTIFACT_HOLDS_KEY_CODE, 'Not shared. Nothing was uploaded.')
  }
}
