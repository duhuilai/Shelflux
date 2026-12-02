import { joinPath, normalizePath, parentPath } from './path'

/**
 * 拖拽移动到文件夹的纯函数计划器。
 *
 * 把「用户拖了哪些项、要放进哪个目录」翻译成可直接执行的 rename 列表，
 * 并把所有非法/无意义的目标拦在 UI 之外：
 * - 拖到自身或自身子目录（否则会得到 /a/b/b 或产生环）
 * - 拖到原来的父目录（no-op，白白闪烁）
 * - 父子项同时被选中（只移动顶层项，避免父目录先被移走后子项路径失效）
 * - 空名称 / 非法目标目录
 */

export type MoveSkipReason = 'same-parent' | 'self' | 'inside-self' | 'nested' | 'invalid'

export interface MoveSource {
  path: string
  name: string
  kind?: string
}

export interface MoveOp {
  from: string
  to: string
  name: string
  kind: string
}

export interface MoveSkip {
  path: string
  name: string
  reason: MoveSkipReason
}

export interface MovePlan {
  moves: MoveOp[]
  skipped: MoveSkip[]
}

/** 比较键：统一分隔符、去掉尾部斜杠；Windows 盘符路径按大小写不敏感处理 */
export function pathKey(p: string): string {
  const n = normalizePath(p)
  return /^[A-Za-z]:/.test(n) ? n.toLowerCase() : n
}

/**
 * child 是否等于 parent 或位于 parent 之内。
 * 按路径段判断：`/srv/assets2` 不是 `/srv/assets` 的子项。
 */
export function isSameOrInside(child: string, parent: string): boolean {
  const c = pathKey(child)
  const p = pathKey(parent)
  if (!p) return false
  if (c === p) return true
  if (p === '/') return c.startsWith('/')
  return c.startsWith(`${p}/`)
}

export function planMove(items: MoveSource[], targetDir: string): MovePlan {
  const moves: MoveOp[] = []
  const skipped: MoveSkip[] = []
  const dir = (targetDir || '').trim()
  const listed = items.filter((i) => i && i.path)

  if (!dir) {
    for (const it of listed) skipped.push({ path: it.path, name: it.name, reason: 'invalid' })
    return { moves, skipped }
  }

  // 1) 去重（同一路径只处理一次，重复项不报错）
  const seen = new Set<string>()
  const unique: MoveSource[] = []
  for (const it of listed) {
    const k = pathKey(it.path)
    if (seen.has(k)) continue
    seen.add(k)
    unique.push(it)
  }

  // 2) 被选中项之间的父子嵌套：只保留顶层项
  const nested = new Set<string>()
  for (const child of unique) {
    for (const other of unique) {
      if (other === child) continue
      if (isSameOrInside(child.path, other.path) && !isSameOrInside(other.path, child.path)) {
        nested.add(pathKey(child.path))
        break
      }
    }
  }

  for (const it of unique) {
    const name = (it.name || '').trim()
    if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
      skipped.push({ path: it.path, name: it.name, reason: 'invalid' })
      continue
    }
    if (nested.has(pathKey(it.path))) {
      skipped.push({ path: it.path, name: it.name, reason: 'nested' })
      continue
    }
    // 目标就是它自己 / 在它自己的子目录里
    if (isSameOrInside(dir, it.path)) {
      skipped.push({
        path: it.path,
        name: it.name,
        reason: pathKey(dir) === pathKey(it.path) ? 'self' : 'inside-self'
      })
      continue
    }
    if (pathKey(parentPath(it.path)) === pathKey(dir)) {
      skipped.push({ path: it.path, name: it.name, reason: 'same-parent' })
      continue
    }
    const to = joinPath(dir, name)
    if (pathKey(to) === pathKey(it.path)) {
      skipped.push({ path: it.path, name: it.name, reason: 'same-parent' })
      continue
    }
    moves.push({ from: it.path, to, name, kind: it.kind || 'file' })
  }

  return { moves, skipped }
}

/** 面向用户的跳过原因（错误文案 = 发生了什么 + 怎么办） */
export function moveSkipMessage(reason: MoveSkipReason, name: string): string {
  switch (reason) {
    case 'self':
      return `「${name}」不能移动到它自己里面`
    case 'inside-self':
      return `「${name}」不能移动到自己的子目录里`
    case 'same-parent':
      return `「${name}」已经在这个文件夹中`
    case 'nested':
      return `「${name}」会随上层文件夹一起移动，无需单独拖拽`
    default:
      return `「${name}」的目标位置无效，请换一个文件夹`
  }
}
