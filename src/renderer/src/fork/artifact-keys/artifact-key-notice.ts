// The Publish button's warning about keys in the page (FORK.md, BAD-2194): the lines and what each
// looks like, never the value. A person may still share it.
import { translate } from '@/i18n/i18n'
import { artifactSecretLines, findArtifactSecrets } from '#shared/fork/artifact-secrets'

/** One sentence when `content` looks like it holds a key, none otherwise. */
export function artifactKeyNotice(content: string): string[] {
  const secrets = findArtifactSecrets(content)
  return secrets.length === 0
    ? []
    : [
        translate(
          'fork.artifactKeys.found',
          'This file looks like it holds a key or password: {{lines}}. Anyone with the link could read it.',
          { lines: artifactSecretLines(secrets) }
        )
      ]
}
