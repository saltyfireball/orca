// BAD-2181, BAD-2265 (FORK.md "Completion contract"): the checks a branch's rules require, and which
// of them have not reported on a pull request. GitHub lists only checks that reported, so a missing one
// shows nowhere but in the rules: classic protection (`refUpdateRule`) and rulesets (`rules`).
import type { ProviderCheckSummary } from '#shared/github/pull-requests/pull-request-types'

/** Read on the base branch's `ref`. */
export const FORK_REQUIRED_CHECK_REF_FIELDS = 'refUpdateRule { requiredStatusCheckContexts }'
/** Read on each rule's `parameters`. */
export const FORK_REQUIRED_CHECK_RULE_FIELDS =
  '... on RequiredStatusChecksParameters { requiredStatusChecks { context } }'

/** GitHub says every required check passed (or an admin's rule lets it through). */
const REQUIREMENTS_MET = new Set(['CLEAN', 'UNSTABLE', 'HAS_HOOKS'])

export const forkRequirementsMet = (mergeStateStatus: string | null | undefined): boolean =>
  REQUIREMENTS_MET.has((mergeStateStatus ?? '').toUpperCase())

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** The names a base branch's `ref` requires, as the two field sets above return them. */
export function forkRequiredCheckNames(ref: unknown): string[] {
  const classic = list(field(field(ref, 'refUpdateRule'), 'requiredStatusCheckContexts'))
  const ruled = list(field(field(ref, 'rules'), 'nodes'))
    .flatMap((rule) => list(field(field(rule, 'parameters'), 'requiredStatusChecks')))
    .map((check) => field(check, 'context'))
  return [
    ...new Set([...classic, ...ruled].filter((name): name is string => typeof name === 'string'))
  ]
}

/** The branch a stack lands on (BAD-2287): its rules, not the pull request's below, decide. */
export function forkStackBase(stack: unknown): string | undefined {
  const base = field(stack, 'baseRefName')
  return typeof base === 'string' && base ? base : undefined
}

/** A login that may not read a pull request's stack still gets the checks of the same answer. */
export function forkOnlyStackRefused(payload: unknown): boolean {
  const errors = list(field(payload, 'errors'))
  return errors.length > 0 && errors.every((error) => list(field(error, 'path'))[2] === 'stack')
}

/** Required checks with no row in the pull request's rollup; none once GitHub says they are met. */
export function forkUnreportedChecks(
  required: readonly string[],
  rollup: readonly unknown[],
  mergeStateStatus: string | null | undefined
): string[] {
  if (forkRequirementsMet(mergeStateStatus)) {
    return []
  }
  const reported = new Set(rollup.map((row) => field(row, 'name') ?? field(row, 'context')))
  return required.filter((name) => !reported.has(name))
}

/** The rollup with a waiting row for each required check that has not reported. */
export function forkRollupWithUnreported(
  rollup: unknown[],
  required: readonly string[] | undefined,
  mergeStateStatus: string | null | undefined
): unknown[] {
  const missing = forkUnreportedChecks(required ?? [], rollup, mergeStateStatus)
  return missing.length === 0
    ? rollup
    : [
        ...rollup,
        ...missing.map((context) => ({ __typename: 'StatusContext', context, state: 'EXPECTED' }))
      ]
}

/** What an open pull request's base branch requires, asked only while GitHub has not said it is met. */
export async function forkRequiredChecksOf(
  item: { state: string; mergeStateStatus?: string | null },
  readMetadata: () => Promise<{ forkRequiredChecks?: string[] }>
): Promise<string[] | undefined> {
  if (item.state !== 'open' || forkRequirementsMet(item.mergeStateStatus)) {
    return undefined
  }
  return (await readMetadata().catch(() => undefined))?.forkRequiredChecks
}

/** A summary of the reported checks, with `unreported` required ones counted as waiting. */
export function forkSummaryWithUnreported(
  summary: ProviderCheckSummary,
  unreported: number
): ProviderCheckSummary {
  return unreported === 0
    ? summary
    : {
        ...summary,
        state: summary.state === 'failure' ? 'failure' : 'pending',
        total: summary.total + unreported,
        pending: summary.pending + unreported
      }
}
