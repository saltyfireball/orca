// Fork BAD-747: the steps an agent asks the owner to do, as one numbered checklist above the ask. The
// current step (the first not done) is open and prominent, later ones are dimmed but open on a click.
// Each has its title, a host badge, its command in a wrapping monospace block with Copy, a Done check,
// and "Did not work" with the error pasted, which tells the bot at once. "Open in terminal" types the
// command into a terminal on its computer and never runs it; Run (BAD-925) types it, presses Enter and
// shows whether it finished and its exit status (on a paired server, the server opens it: BAD-1068, BAD-1069).
import { useState } from 'react'
import { Check, ChevronRight, Play, SquareTerminal, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  botItemCurrentStepIndex,
  botItemStepsDoneCount,
  isBotItemManualStep,
  type BotItemStep,
  type BotItemStepState,
  type BotItemStepsView
} from '../../../../../shared/bots/bot-item-steps'
import type {
  BotStepLaunch,
  BotStepTerminal
} from '../../../fork/bot-owner-steps/use-bot-step-terminal'
import {
  botStepRunStatusLabel,
  useBotStepRun
} from '../../../fork/bot-owner-steps/use-bot-step-run'
import { BotItemCommandBlock } from './BotItemCommandBlock'
import { FORK_SELECTABLE_CARD_PROPS } from '../../../fork/selectable-card-text/selectable-card-text'

export type BotItemStepMark = (
  step: BotItemStep,
  state: BotItemStepState,
  error?: string
) => Promise<unknown>

function whyNoTerminal(why: Extract<BotStepTerminal, { canOpen: false }>['why'], t: Translate) {
  switch (why) {
    case 'multiline':
      return t(
        'fork.botItems.steps.terminalMultiline',
        'This command has several lines: copy it and paste it yourself.'
      )
    case 'unsafe':
      return t(
        'fork.botItems.steps.terminalUnsafe',
        'This command has a hidden or control character, so Orca will not type it: copy it instead.'
      )
    case 'unknown-host':
      return t(
        'fork.botItems.steps.terminalUnknownHost',
        "Orca doesn't know this computer: copy the command and run it there."
      )
    case 'none':
    case 'off':
      return t(
        'fork.botItems.steps.terminalOff',
        'Open in terminal is not available for this step.'
      )
  }
}

function StepFailure({
  onSend,
  onCancel
}: {
  onSend: (error: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [error, setError] = useState('')
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <Textarea
        variant="code"
        autoFocus
        rows={3}
        spellCheck={false}
        value={error}
        placeholder={t('fork.botItems.steps.errorPlaceholder', 'Paste the error you got')}
        aria-label={t('fork.botItems.steps.errorLabel', 'The error you got')}
        className="max-h-40 resize-none [overflow-wrap:anywhere]"
        onChange={(event) => setError(event.target.value)}
      />
      <div className="flex justify-end gap-1.5">
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
          {t('fork.botItems.steps.cancel', 'Cancel')}
        </Button>
        <Button type="button" size="xs" disabled={!error.trim()} onClick={() => onSend(error)}>
          {t('fork.botItems.steps.sendError', 'Tell the bot')}
        </Button>
      </div>
    </div>
  )
}

function StepRow({
  step,
  current,
  terminal,
  onMark,
  runKey
}: {
  step: BotItemStep
  current: boolean
  terminal: BotStepTerminal | null
  onMark: BotItemStepMark
  runKey: string
}): React.JSX.Element {
  const t = useTranslate()
  const [opened, setOpened] = useState(false)
  const [failing, setFailing] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = useBotStepRun(runKey)
  // BAD-944: Open in terminal says it opened, or why it did not; never nothing.
  const [openNote, setOpenNote] = useState<string | null>(null)
  const [openFailed, setOpenFailed] = useState(false)
  const done = step.state === 'done'
  const expanded = (current || opened) && !done
  const mark = (state: BotItemStepState, error?: string): void => {
    setBusy(true)
    void onMark(step, state, error)
      .then((ok) => {
        if (ok !== false) {
          setFailing(false)
        }
      })
      .finally(() => setBusy(false))
  }
  const number = step.index + 1
  return (
    <li
      data-bot-item-step={number}
      data-current={current ? '' : undefined}
      className={cn(
        'rounded-md border px-2 py-1.5',
        current ? 'border-border bg-background' : 'border-transparent',
        !current && !done && 'opacity-60 focus-within:opacity-100 hover:opacity-100'
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <button
          type="button"
          role="checkbox"
          aria-checked={done}
          aria-label={t('fork.botItems.steps.done', 'Done: step {{n}}', {
            n: number
          })}
          disabled={busy}
          className={cn(
            'mt-px flex size-4 shrink-0 items-center justify-center rounded border outline-none focus-visible:ring-2 focus-visible:ring-ring',
            done
              ? 'border-status-success bg-status-success text-background'
              : 'border-muted-foreground/60 hover:border-foreground'
          )}
          onClick={() => mark(done ? 'open' : 'done')}
        >
          {done ? <Check className="size-3" /> : null}
        </button>
        <button
          type="button"
          aria-expanded={expanded}
          disabled={current || done}
          className="flex min-w-0 flex-1 items-baseline gap-1.5 text-left text-[13px] leading-[18px] disabled:cursor-default"
          onClick={() => setOpened(!opened)}
        >
          {/* The number never leaves its title: the title and badges wrap together in the box beside it. */}
          <span className="shrink-0 text-muted-foreground">{number}.</span>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span className={cn(done && 'text-muted-foreground line-through')}>{step.title}</span>
            {step.host && step.command ? (
              <span className="ml-1.5 inline-block rounded bg-muted px-1.5 align-baseline text-2xs leading-4 text-muted-foreground">
                {t('fork.botItems.steps.host', 'on {{host}}', { host: step.host })}
              </span>
            ) : null}
            {isBotItemManualStep(step) ? (
              <span className="ml-1.5 text-2xs text-muted-foreground">
                {t('fork.botItems.steps.manual', 'do this yourself')}
              </span>
            ) : null}
            {step.state === 'failed' ? (
              <span className="ml-1.5 inline-flex items-center gap-0.5 text-2xs text-destructive">
                <TriangleAlert className="size-3" />
                {t('fork.botItems.steps.failed', 'Did not work')}
              </span>
            ) : null}
          </span>
        </button>
        {!current && !done ? (
          <ChevronRight
            aria-hidden
            className={cn('mt-0.5 size-3.5 shrink-0 text-muted-foreground', opened && 'rotate-90')}
          />
        ) : null}
      </div>
      {expanded ? (
        <div className="mt-1.5 flex flex-col gap-1.5 pl-6">
          {step.note ? (
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{step.note}</p>
          ) : null}
          {step.command ? <BotItemCommandBlock command={step.command} /> : null}
          {step.text ? <BotItemCommandBlock command={step.text} kind="text" /> : null}
          {step.state === 'failed' && step.error ? (
            <pre className="m-0 max-h-24 overflow-auto scrollbar-sleek whitespace-pre-wrap rounded bg-destructive/10 px-2 py-1 font-mono text-[11px] text-destructive [overflow-wrap:anywhere]">
              {step.error}
            </pre>
          ) : null}
          {failing ? (
            <StepFailure
              onSend={(error) => mark('failed', error)}
              onCancel={() => setFailing(false)}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              {terminal && step.command ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!terminal.canOpen}
                  title={terminal.canOpen ? undefined : whyNoTerminal(terminal.why, t)}
                  onClick={
                    terminal.canOpen
                      ? () => {
                          const show = (result: BotStepLaunch): void => {
                            setOpenFailed('error' in result)
                            setOpenNote(
                              'error' in result
                                ? result.error
                                : t(
                                    'fork.botItems.steps.openedTerminal',
                                    'Opened a terminal with the command typed in.'
                                  )
                            )
                          }
                          const result = terminal.open()
                          if (!(result instanceof Promise)) {
                            show(result)
                            return
                          }
                          // BAD-1069: a paired server opens it and types once its shell is ready.
                          setOpenFailed(false)
                          setOpenNote(
                            t(
                              'fork.botItems.steps.openingHostTerminal',
                              'Opening the terminal on that computer...'
                            )
                          )
                          void result.then(show)
                        }
                      : undefined
                  }
                >
                  <SquareTerminal className="size-3" />
                  {t('fork.botItems.steps.openTerminal', 'Open in terminal')}
                </Button>
              ) : null}
              {terminal && step.command && !step.text ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={
                    !terminal.canOpen ||
                    !terminal.run ||
                    run.status?.state === 'running' ||
                    run.status?.state === 'starting'
                  }
                  title={
                    terminal.canOpen
                      ? t(
                          'fork.botItems.steps.runTitle',
                          'Opens a terminal, types the command and presses Enter.'
                        )
                      : whyNoTerminal(terminal.why, t)
                  }
                  onClick={
                    terminal.canOpen && terminal.run ? () => run.start(terminal.run!) : undefined
                  }
                >
                  <Play className="size-3" />
                  {t('fork.botItems.steps.run', 'Run')}
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => setFailing(true)}
              >
                {t('fork.botItems.steps.didNotWork', 'Did not work')}
              </Button>
            </div>
          )}
          {run.status ? (
            <p role="status" data-bot-item-step-run className="text-2xs text-muted-foreground">
              {t('fork.botItems.steps.runStatus', 'Run: {{status}}', {
                status: botStepRunStatusLabel(run.status)
              })}
            </p>
          ) : null}
          {run.error || openNote ? (
            <p
              role={run.error || openFailed ? 'alert' : 'status'}
              data-bot-item-step-launch
              className={cn(
                'text-2xs',
                run.error || openFailed ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {run.error ?? openNote}
            </p>
          ) : null}
          {terminal && step.command && !terminal.canOpen ? (
            <p role="note" data-bot-item-step-why className="text-2xs text-muted-foreground">
              {whyNoTerminal(terminal.why, t)}
            </p>
          ) : null}
          {terminal?.canOpen ? (
            <p className="text-2xs text-muted-foreground">
              {t(
                'fork.botItems.steps.terminalHint',
                'Opens a terminal with the command typed in. Press Enter to run it.'
              )}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

export function BotItemSteps({
  view,
  onMark,
  terminalFor,
  runScope = ''
}: {
  view: BotItemStepsView
  onMark: BotItemStepMark
  /** Names the item, so a step's Run status outlives this panel (BAD-1068). */
  runScope?: string
  /** Desktop only: the phone has no Open in terminal. */
  terminalFor?: (step: BotItemStep) => BotStepTerminal
}): React.JSX.Element {
  const t = useTranslate()
  const current = botItemCurrentStepIndex(view)
  return (
    <section
      aria-label={t('fork.botItems.steps.title', 'Steps for you')}
      data-bot-item-steps
      // BAD-1900: a step's title and text select and copy; selecting one opens or ticks nothing.
      {...FORK_SELECTABLE_CARD_PROPS}
    >
      <h3 className="mb-1.5 flex items-baseline justify-between text-xs text-muted-foreground">
        <span>{t('fork.botItems.steps.title', 'Steps for you')}</span>
        <span aria-live="polite">
          {t('fork.botItems.steps.progress', '{{done}} of {{total}} done', {
            done: botItemStepsDoneCount(view),
            total: view.steps.length
          })}
        </span>
      </h3>
      <ol className="m-0 flex list-none flex-col gap-1 p-0">
        {view.steps.map((step) => (
          <StepRow
            key={`${view.eventId}:${step.index}`}
            step={step}
            current={step.index === current}
            terminal={terminalFor && step.command ? terminalFor(step) : null}
            onMark={onMark}
            runKey={`${runScope}:${view.eventId}:${step.index}:${step.host ?? ''}`}
          />
        ))}
      </ol>
    </section>
  )
}
