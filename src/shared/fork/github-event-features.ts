// BAD-2300 (FORK.md "Blackfish Cloud connector"). `triggers.github2` covers eight GitHub kinds of
// rule, of which Blackfish Cloud can send five. It lists a feature of its own for each of the others
// it sends. Orca Cloud sends all eight and lists none of these.
export const FORK_GITHUB_EVENT_FEATURES = {
  pr_conflicted: 'triggers.pr_conflicted',
  deploy_finished: 'triggers.deploy_finished',
  security_alert: 'triggers.security_alert'
} as const

type EventRule = { source: string; event: string }

/** The kinds a Blackfish Cloud listing these features does not send. */
export function forkUnsentGitHubEvents(features: ReadonlySet<string>): string[] {
  return Object.entries(FORK_GITHUB_EVENT_FEATURES).flatMap(([event, feature]) =>
    features.has(feature) ? [] : [event]
  )
}

/** The rules on a GitHub event in `unsent`, which nothing would start. */
export function forkUnsentRules<Rule extends EventRule>(
  unsent: readonly string[] | undefined,
  rules: readonly Rule[]
): Rule[] {
  return unsent?.length
    ? rules.filter((rule) => rule.source === 'github' && unsent.includes(rule.event))
    : []
}

export const forkUnsentRefusal = (event: string): string =>
  `This computer's Orca Cloud doesn't send github.${event} yet: wait on another event, or try again after it updates.`
