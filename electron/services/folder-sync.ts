/**
 * 文件夹同步（批次 5 · §2.2）。
 * - planSync：纯函数，本地/远端两棵树 → 预览条目（add/update/delete/skip），mtime ±2s 容差；
 * - walkLocal/walkRemote：目录树采集（远端 BFS + 并发 worker，模式同 remote-search）；
 * - runSync：逐条执行器，依赖注入（生产接线用既有 sftpUpload/sftpDownload/sftpRemove 链路，
 *   单测注入 mock）。取消用本模块 sticky 标志 + 每文件独立 taskId，
 *   规避传输链路终态 clearCancelled(taskId) 对循环后续条目的误放行。
 * 安全：relPath 一律校验（拒绝 .. / 绝对路径 / 空段）；删除仅在 mirror 且用户二次确认后执行。
 */
import type { Server, SyncEvent, SyncOptions, SyncPreviewEntry } from '../../src/types'
import { posix as posixPath, win32 as win32Path, type PlatformPath } from 'path'
import { remoteMtimeSeconds } from './remote-mtime'
import { isLocalAbsolutePath, isRemotePosixAbsolutePath } from '../../src/lib/local-path'

function localPathApi(platform: NodeJS.Platform = process.platform): PlatformPath {
  return platform === 'win32' ? win32Path : posixPath
}

/** 目录树节点（相对根的 slash 路径） */
export interface SyncNode {
  relPath: string
  size: number
  /** epoch 秒 */
  mtime: number
  kind: 'file' | 'dir' | 'symlink'
}

/** mtime 比较容差（秒）：±2s 内视为一致，规避跨系统时间戳偏差 */
export const MTIME_TOLERANCE_S = 2

/** relPath 安全校验：非空、非绝对、无 . / .. / 空段 / NUL、长度受限 */
export function isSafeRelPath(p: unknown): p is string {
  if (typeof p !== 'string' || !p || p.length > 1024 || p.includes('\0')) return false
  if (p.startsWith('/') || p.includes('\\')) return false
  return p.split('/').every((s) => s && s !== '.' && s !== '..')
}

/** 远端 root + relPath → POSIX 绝对路径（relPath 必须安全；root 归一化去尾斜杠） */
export function joinSafe(root: string, rel: string): string {
  if (!isSafeRelPath(rel)) throw new Error(`非法相对路径: ${rel}`)
  if (!isRemotePosixAbsolutePath(root)) throw new Error(`非法远端根目录: ${root}`)
  const base = root.replace(/\/+$/, '') || '/'
  if (base === '/') return `/${rel}`
  return `${base}/${rel}`
}

/** 本地 root + relPath → 当前平台绝对路径（Windows 使用反斜杠，POSIX 使用斜杠）。 */
export function joinSafeLocal(
  root: string,
  rel: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (!isSafeRelPath(rel)) throw new Error(`非法相对路径: ${rel}`)
  const api = localPathApi(platform)
  if (!isLocalAbsolutePath(root) || !api.isAbsolute(root)) throw new Error(`非法本地根目录: ${root}`)
  const base = api.resolve(root)
  const out = api.resolve(base, ...rel.split('/'))
  const prefix = base.endsWith(api.sep) ? base : base + api.sep
  if (out !== base && !out.startsWith(prefix)) {
    throw new Error(`非法相对路径: ${rel}`)
  }
  return out
}

/** 取本地绝对路径的父目录（按指定平台解析，便于自动化测试 Windows 行为）。 */
export function parentLocalPath(
  pathValue: string,
  platform: NodeJS.Platform = process.platform
): string {
  return localPathApi(platform).dirname(pathValue)
}

const sideName = (local: boolean) => (local ? '本地' : '远端')

/**
 * 纯函数比较：direction=localToRemote 时本地为源、远端为目标（反之同理）。
 * - 源有目标无 → add（新文件）
 * - 两侧都有：大小不同 → update；源 mtime 比目标新（超容差）→ update（X较新）；
 *   目标更新 → skip（单向同步不覆盖较新的目标端）；一致 → 不列出
 * - 目标独有：mirror → delete；keep → skip（保留）
 * - 任一侧符号链接 → skip（符号链接），永不跟随/删除
 */
export function planSync(
  localNodes: SyncNode[],
  remoteNodes: SyncNode[],
  opts: Pick<SyncOptions, 'direction' | 'deleteMode'>
): SyncPreviewEntry[] {
  const toRemote = opts.direction === 'localToRemote'
  const src = new Map<string, SyncNode>()
  const dst = new Map<string, SyncNode>()
  for (const n of localNodes) src.set(n.relPath, n)
  for (const n of remoteNodes) dst.set(n.relPath, n)
  // 源/目标视角映射回本地/远端角色
  const entries: SyncPreviewEntry[] = []
  const s = toRemote ? src : dst // 源侧（要复制出去的）
  const d = toRemote ? dst : src // 目标侧（被写入的）
  const srcIsLocal = toRemote

  for (const n of [...s.values()].sort((a, b) => a.relPath.localeCompare(b.relPath))) {
    if (n.kind === 'dir') continue // 目录只隐式创建，不逐条比较
    const dn = d.get(n.relPath)
    if (n.kind === 'symlink' || dn?.kind === 'symlink') {
      entries.push({ path: n.relPath, action: 'skip', size: 0, reason: '符号链接' })
      continue
    }
    if (!dn) {
      entries.push({ path: n.relPath, action: 'add', size: n.size, reason: '新文件' })
      continue
    }
    if (dn.size !== n.size) {
      entries.push({ path: n.relPath, action: 'update', size: n.size, reason: '大小不同' })
      continue
    }
    const diff = n.mtime - dn.mtime
    if (diff > MTIME_TOLERANCE_S) {
      entries.push({
        path: n.relPath,
        action: 'update',
        size: n.size,
        reason: `${sideName(srcIsLocal)}较新`
      })
    } else if (diff < -MTIME_TOLERANCE_S) {
      entries.push({
        path: n.relPath,
        action: 'skip',
        size: 0,
        reason: `${sideName(!srcIsLocal)}较新`
      })
    }
    // |diff| <= 容差且大小一致 → 不列出（已一致）
  }

  // 目标独有文件
  for (const dn of [...d.values()].sort((a, b) => a.relPath.localeCompare(b.relPath))) {
    if (dn.kind === 'dir') continue
    if (s.has(dn.relPath)) continue
    if (dn.kind === 'symlink') {
      entries.push({ path: dn.relPath, action: 'skip', size: 0, reason: '符号链接' })
      continue
    }
    if (opts.deleteMode === 'mirror') {
      entries.push({
        path: dn.relPath,
        action: 'delete',
        size: dn.size,
        reason: `仅${sideName(!srcIsLocal)}存在`
      })
    } else {
      entries.push({
        path: dn.relPath,
        action: 'skip',
        size: 0,
        reason: `仅${sideName(!srcIsLocal)}存在（保留）`
      })
    }
  }
  return entries
}

/* ------------------------- 本地树 ------------------------- */

const S_IFMT = 0o170000
const S_IFDIR = 0o040000
const S_IFLNK = 0o120000

/**
 * 本地目录树采集（同步 fs API，readdir+lstat：符号链接记录但不跟随）。
 * 单个不可读目录跳过（不影响整体）；abort 时提前返回。
 */
export function walkLocal(
  root: string,
  isAborted: () => boolean = () => false,
  onScanned: (dirs: number) => void = () => {},
  platform: NodeJS.Platform = process.platform
): SyncNode[] {
  const { readdirSync, lstatSync } = require('fs') as typeof import('fs')
  const api = localPathApi(platform)
  const nodes: SyncNode[] = []
  let scanned = 0
  const walk = (p: string, rel: string) => {
    if (isAborted()) return
    let names: string[]
    try {
      names = readdirSync(p)
    } catch {
      return
    }
    scanned++
    onScanned(scanned)
    for (const name of names) {
      if (isAborted()) return
      const childRel = rel ? `${rel}/${name}` : name
      const child = api.join(p, name)
      let st
      try {
        st = lstatSync(child)
      } catch {
        continue
      }
      const mode = st.mode ?? 0
      if ((mode & S_IFMT) === S_IFLNK) {
        nodes.push({ relPath: childRel, size: Number(st.size || 0), mtime: Math.floor(st.mtimeMs / 1000), kind: 'symlink' })
        continue
      }
      if (st.isDirectory()) {
        nodes.push({ relPath: childRel, size: 0, mtime: Math.floor(st.mtimeMs / 1000), kind: 'dir' })
        walk(child, childRel)
      } else if (st.isFile()) {
        nodes.push({ relPath: childRel, size: Number(st.size || 0), mtime: Math.floor(st.mtimeMs / 1000), kind: 'file' })
      }
      // 其他特殊文件（fifo/socket/device）不参与同步
    }
  }
  if (!api.isAbsolute(root)) return nodes
  walk(api.resolve(root), '')
  return nodes
}

/* ------------------------- 远端树 ------------------------- */

interface DirItem {
  filename: string
  attrs?: { mode?: number; size?: number; mtime?: number }
}

type ListDir = (path: string) => Promise<DirItem[]>

function joinRemotePath(dir: string, name: string): string {
  if (!dir || dir === '/') return `/${name}`
  return `${dir.replace(/\/+$/, '')}/${name}`
}

/**
 * 远端目录树采集：BFS + 并发 worker（模式同 remote-search.walkSearch）。
 * 类型判定用 readdir attrs 的 mode 位；符号链接记录但不进入；未知类型按文件处理。
 */
export async function walkRemote(
  listDir: ListDir,
  root: string,
  isAborted: () => boolean = () => false,
  onScanned: (dirs: number) => void = () => {},
  concurrency = 4
): Promise<SyncNode[]> {
  interface Node {
    dir: string
    rel: string
  }
  const nodes: SyncNode[] = []
  let scanned = 0
  const queue: Node[] = [{ dir: root || '/', rel: '' }]
  let head = 0
  let firstErr: unknown = null

  const step = async (): Promise<void> => {
    for (;;) {
      if (firstErr || isAborted()) return
      const node = head < queue.length ? queue[head++] : undefined
      if (!node) return
      scanned++
      onScanned(scanned)
      let children: DirItem[]
      try {
        children = await listDir(node.dir)
      } catch (err) {
        // 单目录不可读（权限）：跳过而非中止
        if (/permission|denied|access/i.test(String((err as Error)?.message || err))) {
          continue
        }
        firstErr = firstErr ?? err
        return
      }
      if (isAborted()) return
      for (const c of children) {
        if (c.filename === '.' || c.filename === '..') continue
        const rel = node.rel ? `${node.rel}/${c.filename}` : c.filename
        const abs = joinRemotePath(node.dir, c.filename)
        const mode = c.attrs?.mode ?? 0
        const mtime = remoteMtimeSeconds(c.attrs?.mtime)
        const size = Number(c.attrs?.size || 0)
        const type = mode & S_IFMT
        if (type === S_IFLNK) {
          nodes.push({ relPath: rel, size, mtime, kind: 'symlink' })
        } else if (type === S_IFDIR) {
          nodes.push({ relPath: rel, size: 0, mtime, kind: 'dir' })
          queue.push({ dir: abs, rel })
        } else {
          // 常规文件或类型未知：按文件处理（特殊文件由复制阶段自然报错并收集）
          nodes.push({ relPath: rel, size, mtime, kind: 'file' })
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, 10)) }, () => step()))
  if (firstErr) throw firstErr
  return nodes
}

/** 用真实 SFTP 连接采集远端树 */
export async function remoteTree(
  server: Server,
  root: string,
  isAborted: () => boolean,
  onScanned: (dirs: number) => void
): Promise<SyncNode[]> {
  const { getSftp } = await import('./ssh-pool')
  const sftp = await getSftp(server)
  const listDir = (p: string): Promise<DirItem[]> =>
    new Promise((resolve, reject) => {
      sftp.readdir(p, (err, list) => (err ? reject(err) : resolve(list as DirItem[])))
    })
  return walkRemote(listDir, root, isAborted, onScanned)
}

/** 采集两侧并比较（比较阶段的取消由调用方 isAborted 控制） */
export async function compareSync(
  server: Server,
  opts: SyncOptions,
  isAborted: () => boolean,
  onScanned: (dirs: number) => void
): Promise<SyncPreviewEntry[]> {
  const local = walkLocal(opts.localDir, isAborted, onScanned)
  if (isAborted()) throw new Error('SYNC_CANCELLED')
  const remote = await remoteTree(server, opts.remoteDir, isAborted, onScanned)
  if (isAborted()) throw new Error('SYNC_CANCELLED')
  return planSync(local, remote, opts)
}

/* ------------------------- 执行 ------------------------- */

/** 执行器外部依赖（生产经 syncRunDeps 接线；单测注入 mock） */
export interface SyncRunDeps {
  uploadFile(localAbs: string, remoteAbs: string, fileTaskId: string): Promise<void>
  downloadFile(remoteAbs: string, localAbs: string, fileTaskId: string): Promise<void>
  removeRemoteFile(remoteAbs: string): Promise<void>
  removeLocalFile(localAbs: string): Promise<void>
  ensureRemoteDir(dirAbs: string): Promise<void>
  ensureLocalDir(dirAbs: string): Promise<void>
  isAborted(): boolean
  emit(ev: SyncEvent): void
}

export interface SyncRunResult {
  done: number
  failed: number
  cancelled: boolean
}

/**
 * 逐条执行预览条目（仅 add/update/delete 会被执行；skip 忽略）。
 * - 顺序：先复制（路径升序，父目录先建），后删除（路径降序）；
 * - 取消：每个条目边界检查 deps.isAborted()，剩余条目标记 cancelled；
 * - 失败：单条失败不中断整体，记入 failed；
 * - 删除双保险：deleteMode=mirror 且 confirmDeletes=true 才执行删除。
 */
export async function runSync(
  entries: SyncPreviewEntry[],
  opts: SyncOptions,
  deps: SyncRunDeps,
  confirmDeletes: boolean,
  taskId: string,
  platform: NodeJS.Platform = process.platform
): Promise<SyncRunResult> {
  const toRemote = opts.direction === 'localToRemote'
  const localApi = localPathApi(platform)
  const localRoot = localApi.resolve(opts.localDir)
  const remoteRoot = opts.remoteDir.replace(/\/+$/, '') || '/'
  const actionable = entries.filter((e) => e.action === 'add' || e.action === 'update')
  const deletes = entries.filter((e) => e.action === 'delete')
  const deletesAllowed = opts.deleteMode === 'mirror' && confirmDeletes
  const copyList = [...actionable].sort((a, b) => a.path.localeCompare(b.path))
  const delList = [...deletes].sort((a, b) => b.path.localeCompare(a.path))
  const queue = deletesAllowed ? [...copyList, ...delList] : copyList
  const total = queue.length
  const bytes = queue.reduce((a, e) => a + (Number.isFinite(e.size) ? Math.max(0, e.size) : 0), 0)

  let done = 0
  let failed = 0
  let transferred = 0
  let seq = 0
  const started = Date.now()

  const progress = () => {
    const ms = Math.max(1, Date.now() - started)
    deps.emit({
      kind: 'progress',
      completed: done,
      failed,
      total,
      transferred,
      bytes,
      speed: Math.round((transferred * 1000) / ms)
    })
  }

  const cancelRemaining = (list: SyncPreviewEntry[], start: number) => {
    for (let i = start; i < list.length; i++) {
      deps.emit({ kind: 'item', path: list[i].path, status: 'cancelled' })
    }
  }

  /** 执行一批条目；返回中止后是否应跳过后续阶段。 */
  const runItems = async (list: SyncPreviewEntry[]): Promise<void> => {
    for (let i = 0; i < list.length; i++) {
      const e = list[i]
      if (deps.isAborted()) {
        cancelRemaining(list, i)
        return
      }
      let absLocal = ''
      let absRemote = ''
      try {
        absLocal = joinSafeLocal(localRoot, e.path, platform)
        absRemote = joinSafe(remoteRoot, e.path)
      } catch (err) {
        failed++
        deps.emit({
          kind: 'item',
          path: e.path,
          status: 'failed',
          error: err instanceof Error ? err.message : String(err)
        })
        progress()
        continue
      }
      deps.emit({ kind: 'item', path: e.path, status: 'running' })
      const fileTaskId = `${taskId}-f${++seq}`
      try {
        if (e.action === 'delete') {
          if (toRemote) await deps.removeRemoteFile(absRemote)
          else await deps.removeLocalFile(absLocal)
        } else if (toRemote) {
          const dir = posixPath.dirname(absRemote)
          await deps.ensureRemoteDir(dir)
          await deps.uploadFile(absLocal, absRemote, fileTaskId)
        } else {
          const dir = localApi.dirname(absLocal)
          await deps.ensureLocalDir(dir)
          await deps.downloadFile(absRemote, absLocal, fileTaskId)
        }
        done++
        transferred += Number.isFinite(e.size) ? Math.max(0, e.size) : 0
        deps.emit({ kind: 'item', path: e.path, status: 'done' })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (deps.isAborted()) {
          // 传输在途被取消：该条目按取消计，不算失败
          deps.emit({ kind: 'item', path: e.path, status: 'cancelled' })
        } else {
          failed++
          deps.emit({ kind: 'item', path: e.path, status: 'failed', error: msg })
        }
      }
      progress()
    }
  }

  // 复制与删除严格分阶段：复制出现任何失败或任务被取消时，绝不进入镜像删除。
  await runItems(copyList)
  if (deletesAllowed) {
    if (failed > 0 || deps.isAborted()) cancelRemaining(delList, 0)
    else await runItems(delList)
  }

  const cancelled = deps.isAborted()
  deps.emit({ kind: 'done', cancelled: cancelled || undefined })
  return { done, failed, cancelled }
}

/* ------------------------- 运行注册表（取消） ------------------------- */

interface ActiveRun {
  aborted: boolean
  fileTaskIds: Set<string>
}

const activeRuns = new Map<string, ActiveRun>()

export function beginSyncRun(taskId: string): {
  isAborted: () => boolean
  noteFileTask: (id: string) => void
  dropFileTask: (id: string) => void
} {
  const run: ActiveRun = { aborted: false, fileTaskIds: new Set() }
  activeRuns.set(taskId, run)
  return {
    isAborted: () => run.aborted,
    noteFileTask: (id: string) => run.fileTaskIds.add(id),
    dropFileTask: (id: string) => run.fileTaskIds.delete(id)
  }
}

export function endSyncRun(taskId: string): void {
  activeRuns.delete(taskId)
}

/** 取消：sticky 标志 + 唤醒在途文件传输（其传输链路的 clearCancelled 不影响本标志） */
export function cancelSyncRun(taskId: string): boolean {
  const run = activeRuns.get(taskId)
  if (!run) return false
  run.aborted = true
  return true
}

export function activeFileTaskIds(taskId: string): string[] {
  return [...(activeRuns.get(taskId)?.fileTaskIds ?? [])]
}

/* ------------------------- 生产接线（主进程内） ------------------------- */

/**
 * 组装 runSync 的真实依赖：复用既有上传/下载链（继承暂停闸门、全局限速、断流重试），
 * 每文件 overwrite=true + preserveMtime=true，单文件并发 1（批量并发由条目循环天然串行）。
 */
export function syncRunDeps(
  server: Server,
  taskId: string,
  emit: (ev: SyncEvent) => void
): { deps: SyncRunDeps; finish: () => void } {
  const ctl = beginSyncRun(taskId)
  const { mkdirSync } = require('fs') as typeof import('fs')
  const deps: SyncRunDeps = {
    uploadFile: async (localAbs, remoteAbs, fileTaskId) => {
      ctl.noteFileTask(fileTaskId)
      const { sftpUpload } = await import('./sftp')
      await sftpUpload(server, localAbs, remoteAbs, fileTaskId, 0, true, 1, true)
      ctl.dropFileTask(fileTaskId)
    },
    downloadFile: async (remoteAbs, localAbs, fileTaskId) => {
      ctl.noteFileTask(fileTaskId)
      const { sftpDownload } = await import('./sftp')
      await sftpDownload(server, remoteAbs, localAbs, fileTaskId, 0, 1, true, true)
      ctl.dropFileTask(fileTaskId)
    },
    removeRemoteFile: async (remoteAbs) => {
      const { sftpRemove } = await import('./sftp')
      // 不传 taskId：删除是单文件 unlink 级操作，取消由条目边界 + sticky 标志控制
      await sftpRemove(server, remoteAbs)
    },
    removeLocalFile: async (localAbs) => {
      const { rm } = await import('fs/promises')
      await rm(localAbs, { force: true })
    },
    ensureRemoteDir: async (dirAbs) => {
      const { sftpMkdir } = await import('./sftp')
      await sftpMkdir(server, dirAbs)
    },
    ensureLocalDir: async (dirAbs) => {
      mkdirSync(dirAbs, { recursive: true })
    },
    isAborted: () => ctl.isAborted(),
    emit
  }
  return { deps, finish: () => endSyncRun(taskId) }
}
