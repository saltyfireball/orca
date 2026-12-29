// BAD-2186: a computer request that brings an app to the front, read before its params are parsed.
export function forkTakesForeground(request: { method: string; params?: unknown }): boolean {
  const { method, params } = request
  if (!method.startsWith('computer.') || typeof params !== 'object' || params === null) {
    return false
  }
  return (
    ('restoreWindow' in params && params.restoreWindow === true) ||
    ('activate' in params && params.activate === true)
  )
}
