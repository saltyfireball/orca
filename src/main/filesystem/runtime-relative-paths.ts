import { posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'

export function joinWorktreeRelativePath(rootPath: string, relativePath: string): string {
  const normalizedRelativePath = isWindowsAbsolutePathLike(rootPath)
    ? relativePath.replace(/\\/g, '/')
    : relativePath
  if (isWindowsAbsolutePathLike(rootPath)) {
    return win32.join(rootPath.replace(/\//g, '\\'), ...normalizedRelativePath.split('/'))
  }
  return posix.join(rootPath, ...normalizedRelativePath.split('/'))
}

export function normalizeRuntimeRelativePath(relativePath: string, rootPath?: string): string {
  const path =
    rootPath !== undefined && !isWindowsAbsolutePathLike(rootPath)
      ? relativePath
      : relativePath.replace(/\\/g, '/')
  const normalized = path.replace(/\/+$/, '')
  if (normalized === '') {
    return ''
  }
  if (!isSafeRuntimeRelativePath(normalized)) {
    throw new Error('invalid_relative_path')
  }
  return normalized
}

// Characters HFS+ ignores in a name, so a `.git` holding one opens the same folder there.
const HFS_IGNORED = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g

/** Fork (BAD-2250): the path of a delete or rename, which is never the workspace folder or its `.git`. */
export function normalizeRemovableRuntimePath(relativePath: string, rootPath?: string): string {
  const normalized = normalizeRuntimeRelativePath(relativePath, rootPath)
  let first = normalized.split('/')[0].replace(HFS_IGNORED, '').toLowerCase()
  if (rootPath === undefined || isWindowsAbsolutePathLike(rootPath)) {
    // Windows drops a stream name and trailing dots and spaces, and knows `.git` by its short name.
    first = first.replace(/:.*$/, '').replace(/[. ]+$/, '')
    first = first === 'git~1' ? '.git' : first
  }
  if (first === '' || first === '.git') {
    throw new Error('invalid_relative_path')
  }
  return normalized
}

function isSafeRuntimeRelativePath(relativePath: string): boolean {
  if (relativePath.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(relativePath)) {
    return false
  }
  const parts = relativePath.split('/')
  return parts.every((part) => part !== '' && part !== '.' && part !== '..')
}
