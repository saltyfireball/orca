// BAD-2308 (FORK.md "Free space is read in the volume's own unit"): a volume counts its blocks in
// frsize; bsize is only the preferred read size, and a network or shared folder may report 1 MB there.
type VolumeStats = { bavail: number; blocks: number; bsize: number; frsize?: number }

export function volumeSpace(stats: VolumeStats): { freeBytes: number; totalBytes: number } {
  const unit = stats.frsize && stats.frsize > 0 ? stats.frsize : stats.bsize
  return { freeBytes: stats.bavail * unit, totalBytes: stats.blocks * unit }
}
