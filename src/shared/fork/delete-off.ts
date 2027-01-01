// BAD-2342, BAD-2344 (FORK.md): why Delete is off for a bot or group, in the same words on desktop and phone.
type DeleteOffTranslate = (key: string, fallback: string, values: { server: string }) => string

export function forkDeleteOffText(t: DeleteOffTranslate, server: string): string {
  return t('fork.goneServer.deleteOff', 'Delete is off: {{server}} is not connected.', { server })
}
