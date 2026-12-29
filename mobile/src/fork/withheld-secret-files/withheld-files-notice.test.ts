// BAD-2204: the phone keeps the host's list of files that may hold secrets, and its one-tap Create PR
// stops on it once before it commits.
import { expect, it } from 'vitest'
import {
  gitGenerateCommitMessageRun,
  gitGeneratePullRequestFieldsRun
} from '../../source-control/git/mobile-git-mutation-operations'
import { forkWithheldFilesNotice, forkWithheldFilesStop } from './withheld-files-notice'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reply fields the reader looks at.
const reply = (result: object) => ({ id: '1', ok: true, result }) as never

it('reads the list from both replies and stops once', () => {
  const message = gitGenerateCommitMessageRun.interpret(
    reply({ success: true, message: 'Add settings', withheldSecretFiles: ['.env'] })
  )
  expect(message).toEqual({
    success: true,
    message: 'Add settings',
    withheldSecretFiles: ['.env']
  })
  expect(forkWithheldFilesStop('w1', message)).toContain('.env')
  expect(forkWithheldFilesStop('w1', message)).toBeNull()

  const fields = { base: 'main', title: 't', body: 'b', draft: false }
  const review = gitGeneratePullRequestFieldsRun.interpret(
    reply({ success: true, fields, withheldSecretFiles: ['.env'] })
  )
  expect(forkWithheldFilesNotice('w1', review)).toContain('.env')
})

it('takes an older host that sends no list, and a malformed one, as nothing left out', () => {
  for (const withheldSecretFiles of [undefined, 'x']) {
    const message = gitGenerateCommitMessageRun.interpret(
      reply({ success: true, message: 'm', withheldSecretFiles })
    )
    expect(message).toEqual({ success: true, message: 'm' })
    expect(forkWithheldFilesStop('w2', message)).toBeNull()
  }
})
