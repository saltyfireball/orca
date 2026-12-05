// Fleet view (BAD-1503, FORK.md): what `orca fleet now` and `orca fleet waiting` print without --json.
// Each row ends with the link that opens it (dispatch:, chat:, an item's orca://bot link).
import { ago } from '../workspaces/worktree-ps-format'
import type { FleetBotNow, FleetNowResult } from './fleet-now'
import type { FleetWaitingResult } from './fleet-waiting'

const STATUS_WORDS: Record<string, string> = {
  needs_you: 'Needs you',
  working: 'In progress',
  waiting: 'Waiting',
  planned: 'Planned'
}

function age(since: number | null, now: number): string | null {
  return since ? (ago(since, now)?.replace(/ ago$/, '') ?? null) : null
}

function botNowText(bot: FleetBotNow, now: number): string {
  const lines = [`${bot.name} (${bot.machine})${bot.purpose ? `: ${bot.purpose}` : ''}`]
  for (const item of bot.items) {
    lines.push(
      `  item #${item.number} [${STATUS_WORDS[item.status] ?? item.status}] ${item.title}${item.waits ? ` -- waits on: ${item.waits}` : ''}  ${item.link}`
    )
  }
  for (const worker of bot.workers) {
    lines.push(
      `  worker ${worker.task} [${worker.state}, ${worker.machine}${worker.since ? `, ${age(worker.since, now)}` : ''}${worker.card ? `, ${worker.card}` : ''}]${worker.pr ? ` ${worker.pr}` : ''}  ${worker.link}`
    )
  }
  for (const chat of bot.chats) {
    lines.push(
      `  chat ${chat.title ? JSON.stringify(chat.title) : '(untitled)'} [${chat.state ?? 'no agent'}, active ${ago(chat.active, now) ?? 'now'}${chat.card ? `, ${chat.card}` : ''}]  ${chat.link}`
    )
  }
  if (bot.last) {
    lines.push(`  last asked: ${bot.last.asked ?? '-'}`, `  last said:  ${bot.last.said ?? '-'}`)
  }
  if (lines.length === 1) {
    lines.push('  nothing open')
  }
  return [...lines, ...(bot.errors ?? []).map((error) => `  could not read ${error}`)].join('\n')
}

export function formatFleetNow(result: FleetNowResult, now = Date.now()): string {
  return [
    ...(result.bots.length ? result.bots.map((bot) => botNowText(bot, now)) : ['No bots.']),
    ...result.unreachable.map((server) => `${server} did not answer; its bots are not listed.`)
  ].join('\n\n')
}

export function formatFleetWaiting(result: FleetWaitingResult, now = Date.now()): string {
  const gate = (gates: readonly string[]) =>
    gates.length ? ` HARD GATE (${gates.join(', ')}): the owner's own words only.` : ''
  const blocks: string[] = []
  for (const item of result.items) {
    const questions = item.questions.map(
      (q) =>
        `    ${q.question}${q.options.length ? ` [${q.options.map((o) => (o === q.recommended ? `${o} (recommended)` : o)).join(' | ')}]` : ''}`
    )
    blocks.push(
      [
        `${item.bot} item #${item.number} (${item.machine}): ${item.title}${gate(item.hardGates)}  ${item.link}`,
        ...(item.ask ? [`    ${item.ask}`] : []),
        ...questions,
        `    answer: orca fleet answer --item ${item.number} --bot ${item.bot}${item.questionId ? ` --question ${item.questionId}` : ''} --text '...' --relayed-by <you>`
      ].join('\n')
    )
  }
  for (const question of result.questions) {
    blocks.push(
      [
        `${question.type} ${question.id} (${question.machine}, ${ago(question.at, now) ?? 'now'}) from ${question.from}, ${question.why === 'person-run' ? 'Run with no agent coordinating it' : 'coordinator chat gone'}:${gate(question.hardGates)}`,
        `    ${question.subject ? `${question.subject}: ` : ''}${question.text ?? ''}`,
        `    answer: orca fleet answer --message ${question.id}${question.on ? ` --on ${question.on}` : ''} --text '...' --relayed-by <you>`
      ].join('\n')
    )
  }
  for (const request of result.requests) {
    blocks.push(
      [
        `asked for the owner ${request.id} (${request.machine}, ${ago(request.at, now) ?? 'now'}): ${request.from} -> ${request.to}, no answer yet${gate(request.hardGates)}`,
        `    ${request.subject ? `${request.subject}: ` : ''}${request.text}`
      ].join('\n')
    )
  }
  const ended = result.ended.map(
    (host) =>
      `${host.machine}: ${host.count} ${host.count === 1 ? 'ask' : 'asks'} from ended Runs, --include-ended to list`
  )
  return [
    ...(blocks.length ? blocks : ['Nothing waits on the owner.']),
    ...(ended.length ? [ended.join('\n')] : []),
    ...result.errors.map((error) => `Could not read ${error}`),
    ...result.unreachable.map((server) => `${server} did not answer; its bots are not listed.`)
  ].join('\n\n')
}
