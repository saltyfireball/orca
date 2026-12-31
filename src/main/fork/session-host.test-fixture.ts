import { unknownField } from '../../shared/fork/unknown-field'

const nothing = () => () => undefined
const usageLimitContinue = { onDispositionChange: () => () => {} }

/** An agent-session host over `store`; anything else asked of it answers nothing. */
export const standInSessionHost = (store: object): unknown =>
  new Proxy(
    { deps: { store }, usageLimitContinue },
    // An async function returns this host, so it must not look like a promise.
    { get: (host, key) => (key === 'then' ? undefined : (unknownField(host, key) ?? nothing)) }
  )
