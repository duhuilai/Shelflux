import { extname } from '@/lib/path'
import type { FileEntry } from '@/types'

export type EntrySortKey = 'name' | 'size' | 'modified' | 'type'

/**
 * 面板可见列表（过滤隐藏点文件/搜索 + 目录优先排序）。
 * PanelCol 渲染与 QuickLook 同目录切换共用同一份逻辑，保证顺序一致。
 */
export function visibleEntries(
  entries: FileEntry[],
  search: string,
  hideDotFiles: boolean,
  sortKey: EntrySortKey,
  sortAsc: boolean
): FileEntry[] {
  const q = (search || '').trim().toLowerCase()
  let arr = entries
  if (hideDotFiles) arr = arr.filter((e) => !e.name.startsWith('.'))
  if (q) arr = arr.filter((e) => e.name.toLowerCase().includes(q))
  const dir = sortAsc ? 1 : -1
  return [...arr].sort((a, b) => {
    if (a.kind === 'dir' && b.kind !== 'dir') return -1
    if (a.kind !== 'dir' && b.kind === 'dir') return 1
    if (sortKey === 'name') return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) * dir
    if (sortKey === 'size') return ((a.size || 0) - (b.size || 0)) * dir
    if (sortKey === 'modified') return ((a.modified || 0) - (b.modified || 0)) * dir
    return extname(a.name).localeCompare(extname(b.name)) * dir
  })
}
