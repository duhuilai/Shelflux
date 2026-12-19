import { createHash } from 'crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import {
  chmod as chmodAsync,
  copyFile,
  lstat as lstatAsync,
  mkdir,
  readdir as readdirAsync,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  utimes
} from 'fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import { homedir } from 'os'
import { randomUUID } from 'crypto'
import { BrowserWindow } from 'electron'
import type { FileEntry } from '../../src/types'
import { isShelfluxArtifact } from './transfer/staging'

function emitDirChanged(side: 'local' | 'remote', dir: string) {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('sftp-dir-changed', { side, dir })
  }
}

// 并发传输时各文件按"已完成字节"为基准上报，进度可能回跳；
// 按 taskId 维护单调下限，running 进度只增不减，终态时清理。
const progressFloor = new Map<string, number>()

function emitProgress(
  taskId: string,
  transferred: number,
  total: number,
  speed: number,
  status: 'running' | 'done' | 'error' | 'cancelled',
  message?: string
) {
  if (status === 'running') {
    const prev = progressFloor.get(taskId) ?? 0
    if (transferred < prev) transferred = prev
    else progressFloor.set(taskId, transferred)
  } else {
    progressFloor.delete(taskId)
  }
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(`transfer-progress-${taskId}`, {
      taskId,
      transferred,
      total,
      speed,
      status,
      message
    })
  }
}

function toEntry(name: string, fullPath: string, st: import('fs').Stats): FileEntry {
  const isDir = st.isDirectory()
  const isLink = st.isSymbolicLink()
  return {
    name,
    path: fullPath,
    kind: isLink ? 'symlink' : isDir ? 'dir' : 'file',
    size: isDir ? 0 : Number(st.size),
    modified: Math.floor(st.mtimeMs / 1000),
    permissions: Number(st.mode) & 0o7777,
    uid: st.uid,
    gid: st.gid,
    isSymlink: isLink
  }
}

export function localList(path: string): FileEntry[] {
  const target = path || homedir()
  const entries = readdirSync(target, { withFileTypes: true })
  const result: FileEntry[] = []
  for (const de of entries) {
    // 传输暂存/备份是内部文件：不展示，避免被手动复制、改名或删除
    if (isShelfluxArtifact(de.name)) continue
    const full = join(target, de.name)
    try {
      // lstat (not stat) so symlinks are reported as links instead of their targets
      const st = lstatSync(full)
      result.push(toEntry(de.name, full, st))
    } catch {
      result.push({
        name: de.name,
        path: full,
        kind: de.isDirectory() ? 'dir' : 'file',
        size: 0,
        isSymlink: de.isSymbolicLink()
      })
    }
  }
  return result
}

export function localHome(): string {
  return homedir()
}

export function localMkdir(path: string): void {
  mkdirSync(path, { recursive: true })
  emitDirChanged('local', dirname(path) || path)
}

export function localCreateFile(path: string): void {
  mkdirSync(dirname(path), { recursive: true })
  if (!existsSync(path)) writeFileSync(path, '')
  emitDirChanged('local', dirname(path))
}

export function localWriteFile(path: string, data: number[]): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, Buffer.from(data))
  emitDirChanged('local', dirname(path))
}

/**
 * One-shot recursive delete. Do NOT walk the tree first —
 * collecting millions of paths blocks Electron main and freezes the UI.
 */
export async function localRemove(path: string, taskId?: string): Promise<void> {
  if (!existsSync(path)) return
  const parent = dirname(path)
  const name = basename(path)
  if (taskId) emitProgress(taskId, 0, 1, 0, 'running', path)
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Fallback to sync rm
    rmSync(path, { recursive: true, force: true })
  }
  if (taskId) emitProgress(taskId, 1, 1, 0, 'done', name)
  emitDirChanged('local', parent)
}

export function localRename(from: string, to: string): void {
  renameSync(from, to)
  emitDirChanged('local', dirname(from))
  if (dirname(to) !== dirname(from)) emitDirChanged('local', dirname(to))
}

async function lstatOrNull(path: string): Promise<import('fs').Stats | null> {
  try {
    return await lstatAsync(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw err
  }
}

function comparablePath(path: string): string {
  const normalized = path.replace(/[\\/]+$/, '') || path
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** 解析真实路径；目标尚不存在时，回溯到最近的已存在父目录再拼回缺失段。 */
async function canonicalPath(path: string): Promise<string> {
  const abs = resolve(path)
  try {
    return await realpath(abs)
  } catch {
    const parent = dirname(abs)
    if (parent === abs) return abs
    return join(await canonicalPath(parent), basename(abs))
  }
}

function samePath(a: string, b: string): boolean {
  return comparablePath(resolve(a)) === comparablePath(resolve(b))
}

function isSameOrWithin(candidate: string, root: string): boolean {
  const rel = relative(comparablePath(root), comparablePath(candidate))
  if (!rel) return true
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function artifactPath(target: string, tag: 'stage' | 'bak'): string {
  const suffix = randomUUID().replace(/-/g, '').slice(0, 12)
  return join(dirname(target), `.${basename(target)}.shelflux-${tag}-${suffix}`)
}

async function removeQuietly(path: string | null): Promise<void> {
  if (!path) return
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 2, retryDelay: 30 })
  } catch {
    /* 清理暂存失败不影响已经提交的结果 */
  }
}

/** 拷贝单个节点到同目录暂存路径；符号链接只复制链接本身，不跟随目标。 */
async function copyNodeToStage(source: string, stage: string): Promise<void> {
  const st = await lstatAsync(source)
  if (st.isSymbolicLink()) {
    const target = await readlink(source)
    await symlink(target, stage)
    return
  }
  if (st.isDirectory()) {
    await mkdir(stage, { recursive: true })
    const names = await readdirAsync(source)
    for (const name of names) {
      if (isShelfluxArtifact(name)) continue
      await copyNodeToStage(join(source, name), join(stage, name))
    }
  } else if (st.isFile()) {
    await copyFile(source, stage)
  } else {
    throw new Error(`不支持复制特殊文件：${basename(source)}`)
  }
  try {
    await chmodAsync(stage, st.mode & 0o7777)
  } catch {
    /* 权限保留失败不阻断复制（Windows/只读介质上常见） */
  }
  try {
    await utimes(stage, st.atime, st.mtime)
  } catch {
    /* 时间戳保留失败不阻断复制 */
  }
}

async function commitStage(stage: string, target: string, overwrite: boolean): Promise<void> {
  const existing = await lstatOrNull(target)
  if (existing) {
    if (!overwrite) throw new Error(`目标位置已存在同名项：${target}`)
    if (existing.isDirectory()) {
      throw new Error(`目标位置已有同名文件夹「${basename(target)}」，为避免覆盖其中内容，本次未复制`)
    }
  }

  let backup: string | null = null
  if (existing) {
    backup = artifactPath(target, 'bak')
    await rename(target, backup)
  }
  try {
    await rename(stage, target)
  } catch (err) {
    if (backup) {
      try {
        await rename(backup, target)
        backup = null
      } catch (restoreErr) {
        throw new Error(
          `复制提交失败，且旧目标恢复失败：${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}。旧目标暂存于「${backup}」，请手动恢复。`
        )
      }
    }
    throw err
  }
  await removeQuietly(backup)
}

async function copyTreeAtomic(from: string, to: string, overwrite: boolean): Promise<void> {
  const source = resolve(from)
  const target = resolve(to)
  const [sourceReal, targetReal] = await Promise.all([canonicalPath(source), canonicalPath(target)])
  if (isSameOrWithin(targetReal, sourceReal)) {
    throw new Error('不能复制到自身或自身的子目录')
  }
  await lstatAsync(source)
  const existing = await lstatOrNull(target)
  if (existing) {
    if (!overwrite) throw new Error(`目标位置已存在同名项：${target}`)
    if (existing.isDirectory()) {
      throw new Error(`目标位置已有同名文件夹「${basename(target)}」，为避免覆盖其中内容，本次未复制`)
    }
  }
  await mkdir(dirname(target), { recursive: true })
  const stage = artifactPath(target, 'stage')
  try {
    await copyNodeToStage(source, stage)
    await commitStage(stage, target, overwrite)
  } catch (err) {
    await removeQuietly(stage)
    throw err
  }
}

/**
 * 移动到另一个目录（SFTP 面板内拖拽到文件夹）。
 * - 同盘 rename 原子完成；
 * - 目标已存在且用户确认覆盖时：只覆盖文件，同名目录一律拒绝（不合并、不删除）；
 * - 跨磁盘（EXDEV）降级为「复制 → 删除源」，复制失败时源保持原样。
 */
export async function localMove(
  from: string,
  to: string,
  overwrite = false
): Promise<'rename' | 'copy'> {
  const source = resolve(from)
  const target = resolve(to)
  const srcDir = dirname(source)
  const destDir = dirname(target)
  const finish = () => {
    emitDirChanged('local', srcDir)
    if (destDir !== srcDir) emitDirChanged('local', destDir)
  }

  const [sourceReal, targetReal] = await Promise.all([canonicalPath(source), canonicalPath(target)])
  if (isSameOrWithin(targetReal, sourceReal)) {
    if (samePath(source, target)) return 'rename'
    throw new Error('不能将文件夹移动到自身或自身的子目录')
  }

  const sourceStat = await lstatOrNull(source)
  if (!sourceStat) throw new Error(`源不存在：${source}`)
  const dstStat = await lstatOrNull(target)
  if (dstStat) {
    if (!overwrite) throw new Error('目标位置已存在同名项，请选择重命名或跳过')
    if (dstStat.isDirectory()) {
      throw new Error(`目标位置已有同名文件夹「${basename(target)}」，为避免覆盖其中内容，本次未移动`)
    }
  }
  await mkdir(destDir, { recursive: true })

  let backup: string | null = null
  try {
    if (dstStat) {
      backup = artifactPath(target, 'bak')
      await rename(target, backup)
    }
    try {
      await rename(source, target)
    } catch (renameErr) {
      if (backup) {
        try {
          await rename(backup, target)
          backup = null
        } catch (restoreErr) {
          throw new Error(
            `移动失败，且旧目标恢复失败：${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}。旧目标暂存于「${backup}」，请手动恢复。`
          )
        }
      }
      throw renameErr
    }
    await removeQuietly(backup)
    finish()
    return 'rename'
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'EXDEV') throw err
    // 跨磁盘：先完整复制到同目录暂存并原子提交，之后才删除源；任一步失败都保留源。
    await copyTreeAtomic(source, target, overwrite)
    try {
      await rm(source, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch (rmErr) {
      finish()
      throw new Error(
        `已复制到目标位置，但删除源失败：${rmErr instanceof Error ? rmErr.message : String(rmErr)}。两份文件均保留，请手动删除源。`
      )
    }
    finish()
    return 'copy'
  }
}

export function localChmod(path: string, mode: number): void {
  chmodSync(path, mode)
  emitDirChanged('local', dirname(path))
}

/** 递归修改权限：不跟随符号链接（链接本身 chmod 可能失败，跳过即可） */
export async function localChmodRecursive(path: string, mode: number): Promise<void> {
  async function walk(p: string): Promise<void> {
    try {
      await chmodAsync(p, mode)
    } catch {
      /* 无权限的条目跳过，不中断整体 */
    }
    let st
    try {
      st = await lstatAsync(p)
    } catch {
      return
    }
    if (!st.isDirectory() || st.isSymbolicLink()) return
    let names: string[] = []
    try {
      names = await readdirAsync(p)
    } catch {
      return
    }
    for (const n of names) await walk(join(p, n))
  }
  await walk(path)
  emitDirChanged('local', dirname(path))
}

/** 计算目录递归大小（字节；不跟随符号链接，无权限条目跳过） */
export async function localDirSize(path: string): Promise<number> {
  let total = 0
  async function walk(p: string): Promise<void> {
    let st
    try {
      st = await lstatAsync(p)
    } catch {
      return
    }
    if (st.isSymbolicLink()) return
    if (st.isDirectory()) {
      let names: string[] = []
      try {
        names = await readdirAsync(p)
      } catch {
        return
      }
      for (const n of names) await walk(join(p, n))
      return
    }
    if (st.isFile()) total += st.size
  }
  await walk(path)
  return total
}

export async function localCopy(
  from: string,
  to: string,
  taskId?: string,
  overwrite = false
): Promise<void> {
  if (taskId) emitProgress(taskId, 0, 0, 0, 'running', from)
  try {
    await copyTreeAtomic(from, to, overwrite)
  } catch (err) {
    if (taskId) emitProgress(taskId, 0, 0, 0, 'error', err instanceof Error ? err.message : String(err))
    throw err
  }
  if (taskId) emitProgress(taskId, 1, 1, 0, 'done', to)
  emitDirChanged('local', dirname(to))
}

export function localExists(path: string): boolean {
  return existsSync(path)
}

export function localStat(path: string): FileEntry | null {
  try {
    const st = statSync(path)
    return toEntry(basename(path), path, st)
  } catch {
    return null
  }
}

export { emitProgress, emitDirChanged }

/**
 * 远端文件编辑缓存路径。
 * 关键：不同目录下的同名文件必须落到不同缓存，否则编辑器会互相覆盖（内容串号）。
 * 因此用 remote 全路径的 SHA-256 前缀 + 原始文件名，而不是把 '/' 替换成 '_'
 * （'/a_b/c' 与 '/a/b_c' 会被替换成同一个名字）。
 */
export function cachePathFor(serverAliasOrId: string, remotePath: string): string {
  const dir = join(homedir(), '.shelflux-cache', safeName(serverAliasOrId))
  const hash = createHash('sha256').update(remotePath).digest('hex').slice(0, 16)
  const base = remotePath.split('/').pop() || 'file'
  return join(dir, `${hash}-${safeName(base)}`)
}

/** 计算并确保缓存目录存在（下载前调用） */
export function ensureCacheDir(serverAliasOrId: string): string {
  const dir = join(homedir(), '.shelflux-cache', safeName(serverAliasOrId))
  mkdirSync(dir, { recursive: true })
  return dir
}

function safeName(s: string): string {
  const cleaned = s.replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_').slice(0, 80)
  // '.' / '..' 作为路径段会向上跳目录（缓存目录逃逸），一律归一为 'x'
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'x'
  return cleaned
}

export function relayDir(): string {
  const dir = join(homedir(), '.shelflux-relay', randomUUID())
  mkdirSync(dir, { recursive: true })
  return dir
}

export function dndTempDir(): string {
  const dir = join(homedir(), '.shelflux-dnd')
  mkdirSync(dir, { recursive: true })
  return dir
}
