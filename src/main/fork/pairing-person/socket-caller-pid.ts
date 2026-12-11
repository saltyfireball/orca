// BAD-1731: the process id the orca CLI sends with each call over the local socket, beside its
// auth token (`callerProcessId`, untrusted wire input); null when it sent none or not a process id.
// Read by forkPairingAgentCaller.
export function forkSocketCallerPid(request: object): number | null {
  const value = 'callerProcessId' in request ? request.callerProcessId : undefined
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 1 ? value : null
}
