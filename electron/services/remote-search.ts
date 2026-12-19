import type { Server, FileEntry } from '../../src/types'
import { normalizeRemoteMtime } from './remote-mtime'

export interface RemoteSearchHit {
  name: string
  path: string
  kind: 'file' | 'dir'
  size: number
  modified?: number
}

/**
 * 文件名模式 → 正则（纯函数，供单测）。
 * - 含 * / ? 时按 glob 全名匹配：`*.log` → /^.*\.log$/i
 * - 不含通配符时按子串匹配（大小写不敏感）
 * 非法字符一律转义，不会产生非法正则。
 */
export function globToRe(pattern: string): RegExp {
  const trimmed = pattern.trim()
  const hasGlob = /[*?]/.test(trimmed)
  let src = ''
  for (const ch of trimmed) {
    if (!hasGlob) {
      src += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      continue
    }
    if (ch === '*') src += '.*'
    else if (ch === '?') src += '.'
    else src += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  if (!hasGlob) return new RegExp(`.*${src}.*`, 'i')
  return new RegExp(`^${src}$`, 'i')
}

interface DirItem {
  filename: string
  attrs?: { mode?: number; size?: number; mtime?: number }
}

type ListDir = (path: string) => Promise<DirItem[]>

function joinRemotePath(dir: string, name: string): string {
  if (!dir || dir === '/') return `/${name}`.replace(/\/+/g, '/')
  return `${dir.replace(/\/+$/, '')}/${name}`
}

const S_IFMT = 0o170000
const S_IFDIR = 0o040000

/**
 * BFS 遍历远端目录树（深度上限 + 并发上限 + 取消）。
 * depth：进入的层级数（1 = 仅 root 一层；0/负数 = 不限）。
 * onBatch：每凑满一批命中回调一次（流式上报 UI）。
 * 返回统计：scanned 目录数、hits 总数；抛错由调用方处理；取消时提前结束。
 */
export async function walkSearch(
  listDir: ListDir,
  root: string,
  re: RegExp,
  depth: number,
  isAborted: () => boolean,
  onBatch: (items: RemoteSearchHit[]) => void,
  concurrency = 4
): Promise<{ hits: number; scanned: number }> {
  interface Node {
    path: string
    level: number
  }
  const maxDepth = depth > 0 ? depth : Infinity
  let hits = 0
  let scanned = 0
  let batch: RemoteSearchHit[] = []
  const flush = () => {
    if (!batch.length) return
    const b = batch
    batch = []
    onBatch(b)
  }
  const queue: Node[] = [{ path: root || '/', level: 1 }]
  let head = 0
  let firstErr: unknown = null

  const step = async (): Promise<void> => {
    for (;;) {
      if (firstErr || isAborted()) return
      const node = head < queue.length ? queue[head++] : undefined
      if (!node) return
      scanned++
      let children: DirItem[]
      try {
        children = await listDir(node.path)
      } catch (err) {
        // 单个目录不可读（权限）不影响整体搜索
        if (/permission|denied|access/i.test(String((err as Error)?.message || err))) {
          continue
        }
        firstErr = firstErr ?? err
        return
      }
      if (isAborted()) return
      for (const c of children) {
        if (c.filename === '.' || c.filename === '..') continue
        const full = joinRemotePath(node.path, c.filename)
        const mode = c.attrs?.mode ?? 0
        const isDir = (mode & S_IFMT) === S_IFDIR
        const kind: 'file' | 'dir' = isDir ? 'dir' : 'file'
        if (re.test(c.filename)) {
          hits++
          batch.push({
            name: c.filename,
            path: full,
            kind,
            size: isDir ? 0 : Number(c.attrs?.size || 0),
            modified: normalizeRemoteMtime(c.attrs?.mtime)
          })
          if (batch.length >= 50) flush()
        }
        if (isDir && node.level < maxDepth) queue.push({ path: full, level: node.level + 1 })
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(concurrency, 10)) }, () => step())
  )
  flush()
  if (firstErr) throw firstErr
  return { hits, scanned }
}

/** 用真实 SFTP 连接构造 listDir，执行远端搜索 */
export async function remoteSearch(
  server: Server,
  root: string,
  pattern: string,
  depth: number,
  isAborted: () => boolean,
  onBatch: (items: RemoteSearchHit[]) => void
): Promise<{ hits: number; scanned: number }> {
  const { getSftp } = await import('./ssh-pool')
  const sftp = await getSftp(server)
  const re = globToRe(pattern)
  const listDir = (p: string): Promise<DirItem[]> =>
    new Promise((resolve, reject) => {
      sftp.readdir(p, (err, list) => (err ? reject(err) : resolve(list as DirItem[])))
    })
  return walkSearch(listDir, root, re, depth, isAborted, onBatch)
}

/** 搜索结果行 → 面板 FileEntry 形态（渲染层跳转/下载直接可用） */
export function hitToEntry(h: RemoteSearchHit): FileEntry {
  return {
    name: h.name,
    path: h.path,
    kind: h.kind,
    size: h.size,
    modified: h.modified,
    isSymlink: false
  }
}
