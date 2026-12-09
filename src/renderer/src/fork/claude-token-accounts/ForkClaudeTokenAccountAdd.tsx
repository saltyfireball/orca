// BAD-906 (FORK.md): Settings > Accounts > Claude, "Add token account": a Claude account that signs in
// from a long-lived subscription token or an API key a command prints. Only the command is saved.
// Opening the section also asks the host to run each token account's command once, so the rows can
// say whether it answered.
import React, { useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import {
  CLAUDE_TOKEN_KINDS,
  CLAUDE_TOKEN_KIND_LABEL,
  type ClaudeTokenKind
} from '../../../../shared/fork/claude-token-accounts'
import type { AccountsPaneSectionModel } from '@/components/settings/accounts/accounts-pane-types'

export function ForkClaudeTokenAccountAdd({
  model
}: {
  model: Pick<
    AccountsPaneSectionModel,
    'accountOwner' | 'claudeAccounts' | 'claudeAction' | 'runClaudeAccountAction'
  >
}): React.JSX.Element {
  const t = useTranslate()
  const { accountOwner, claudeAccounts, claudeAction, runClaudeAccountAction } = model
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<ClaudeTokenKind>('oauth-token')
  const [command, setCommand] = useState('')
  const hasTokenAccounts = claudeAccounts.accounts.some((account) => account.tokenAuth)
  const busy = claudeAction !== 'idle'

  useEffect(() => {
    if (!hasTokenAccounts) {
      return
    }
    void runClaudeAccountAction('check-token', () =>
      callRuntimeRpc<ClaudeRateLimitAccountsState>(
        accountOwner,
        'fork.claudeTokenAccount.check',
        {}
      )
    )
    // Once per host the section is shown for; a row's own status then follows launches and Check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasTokenAccounts, accountOwner])

  const add = (): void => {
    void runClaudeAccountAction('adding', async () => {
      const next = await callRuntimeRpc<ClaudeRateLimitAccountsState>(
        accountOwner,
        'fork.claudeTokenAccount.add',
        { name: name.trim(), kind, command: command.trim() }
      )
      setOpen(false)
      setName('')
      setCommand('')
      return next
    })
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        <Button
          variant="outline"
          size="xs"
          onClick={() => setOpen((value) => !value)}
          disabled={busy}
          className="gap-1.5"
        >
          <KeyRound className="size-3" />
          {t('fork.claudeToken.add', 'Add token account')}
        </Button>
        {hasTokenAccounts ? (
          <Button
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() =>
              void runClaudeAccountAction('check-token', () =>
                callRuntimeRpc<ClaudeRateLimitAccountsState>(
                  accountOwner,
                  'fork.claudeTokenAccount.check',
                  {}
                )
              )
            }
            className="text-muted-foreground hover:text-foreground"
          >
            {t('fork.claudeToken.check', 'Check commands')}
          </Button>
        ) : null}
      </div>
      {open ? (
        <div className="space-y-2 rounded-md border border-border/70 p-3">
          <p className="text-xs text-muted-foreground">
            {t(
              'fork.claudeToken.explain',
              'Signs in from a token or key a command prints at every launch, so a browser login on another computer cannot sign it out. Only the command is saved, never the value.'
            )}
          </p>
          <div className="space-y-1">
            <Label htmlFor="fork-claude-token-name">{t('fork.claudeToken.name', 'Name')}</Label>
            <Input
              id="fork-claude-token-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('fork.claudeToken.namePlaceholder', 'Work')}
            />
          </div>
          <div className="flex items-center gap-1.5">
            {CLAUDE_TOKEN_KINDS.map((option) => (
              <Button
                key={option}
                size="xs"
                variant={kind === option ? 'default' : 'outline'}
                onClick={() => setKind(option)}
              >
                {CLAUDE_TOKEN_KIND_LABEL[option]}
              </Button>
            ))}
          </div>
          <div className="space-y-1">
            <Label htmlFor="fork-claude-token-command">
              {t('fork.claudeToken.command', 'Command that prints it')}
            </Label>
            <Input
              id="fork-claude-token-command"
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder={t(
                'fork.claudeToken.commandPlaceholder',
                'secret get CLAUDE_OAUTH_TOKEN'
              )}
              spellCheck={false}
            />
          </div>
          <Button size="xs" onClick={add} disabled={busy || !name.trim() || !command.trim()}>
            {t('fork.claudeToken.save', 'Add account')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
