import type { Bookmark } from '@/types'

/** 书签上移/下移一位（纯函数，越界原样返回） */
export function moveBookmark(list: Bookmark[], id: string, dir: -1 | 1): Bookmark[] {
  const i = list.findIndex((b) => b.id === id)
  if (i < 0) return list
  const j = i + dir
  if (j < 0 || j >= list.length) return list
  const next = [...list]
  const [item] = next.splice(i, 1)
  next.splice(j, 0, item)
  return next
}

/** 重命名书签；空名忽略，名称截断到 80 字符 */
export function renameBookmark(list: Bookmark[], id: string, name: string): Bookmark[] {
  const n = (name || '').trim()
  if (!n) return list
  return list.map((b) => (b.id === id ? { ...b, name: n.slice(0, 80) } : b))
}