import { extname } from '@/lib/path'

export type PreviewKind = 'image' | 'text' | 'other'

const IMAGE_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tiff', 'tif',
  'heic', 'heif', 'svg', 'ico', 'icns'
])

const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'json', 'log', 'csv', 'tsv', 'xml', 'html', 'htm',
  'yml', 'yaml', 'toml', 'ini', 'conf', 'cfg', 'env', 'properties', 'lock',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'java',
  'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'sh', 'bash', 'zsh', 'fish',
  'sql', 'diff', 'patch', 'css', 'scss', 'less', 'gitignore', 'editorconfig'
])

/** QuickLook 类型分派：图片 / 文本 / 其他（纯函数，供单测） */
export function previewKind(name: string): PreviewKind {
  const ext = (extname(name) || '').replace(/^\./, '').toLowerCase()
  if (!ext) return 'other'
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (TEXT_EXTS.has(ext)) return 'text'
  return 'other'
}

export const THUMB_REMOTE_MAX_BYTES = 5 * 1024 * 1024

/** 缩略图候选：图片扩展名；远端还要求 size ≤ 5MB（size 未知按 -1 处理则不拉取） */
export function isThumbCandidate(name: string, size?: number, remote = false): boolean {
  if (previewKind(name) !== 'image') return false
  if (remote) return typeof size === 'number' && size >= 0 && size <= THUMB_REMOTE_MAX_BYTES
  return true
}

export interface QuickLookEntryLite {
  path: string
  kind: string
}

/**
 * 同目录上/下一个文件（跳过目录，按列表顺序；纯函数，供单测）。
 * delta = -1 上一个 / +1 下一个；越界返回 null。
 */
export function neighborFile<T extends QuickLookEntryLite>(
  entries: T[],
  currentPath: string,
  delta: -1 | 1
): T | null {
  const files = entries.filter((e) => e.kind !== 'dir')
  const i = files.findIndex((e) => e.path === currentPath)
  if (i < 0) return null
  const j = i + delta
  if (j < 0 || j >= files.length) return null
  return files[j]
}
