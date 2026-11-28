// BAD-906 (FORK.md): a token account row's kind and whether its command answered.
import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  CLAUDE_TOKEN_KIND_LABEL,
  type ClaudeTokenAuthSummary
} from '../../../../shared/fork/claude-token-accounts'

export function ForkClaudeTokenAccountStatus({
  auth
}: {
  auth: ClaudeTokenAuthSummary
}): React.JSX.Element {
  const t = useTranslate()
  const state = auth.status
  const status =
    state?.state === 'ok'
      ? t('fork.claudeToken.answered', 'command answered')
      : state?.state === 'failed'
        ? t('fork.claudeToken.failed', 'command failed: {{value0}}', { value0: state.message })
        : t('fork.claudeToken.unchecked', 'command not checked yet')
  return (
    <span
      className={`truncate text-[11px] ${
        auth.status?.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'
      }`}
    >
      {CLAUDE_TOKEN_KIND_LABEL[auth.kind]}, {status}
    </span>
  )
}
