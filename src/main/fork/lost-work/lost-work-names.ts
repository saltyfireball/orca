// SLRM-2096: file name parts for what the lost work actions save.
import type { LostWorkItem } from '../../../shared/fork/lost-work'
import type { LostWorkRepo } from './lost-work-scan'

export function fileStamp(now: number): string {
  return new Date(now).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
}

export function safeName(value: string): string {
  return (
    value
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^[-.]+/, '')
      .slice(0, 80) || 'item'
  )
}

export function baseName(repo: LostWorkRepo, item: LostWorkItem): string {
  const what = item.stash ? `stash-${item.head?.slice(0, 10)}` : (item.branch ?? 'detached')
  return `${safeName(repo.name)}-${safeName(what)}`
}
