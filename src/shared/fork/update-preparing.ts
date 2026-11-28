// BAD-938: after the last download-progress event (100%) the updater still unzips the archive
// and stages the install (on macOS, ShipIt) for minutes before it raises update-downloaded.
// The status stays 'downloading' at 100 until then, so 100 means "preparing", not "downloading".
export function isUpdatePreparing(status: { state: string; percent?: number }): boolean {
  return status.state === 'downloading' && (status.percent ?? 0) >= 100
}
