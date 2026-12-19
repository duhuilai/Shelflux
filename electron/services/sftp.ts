import type { OpenMode, SFTPWrapper, Stats, FileEntry as SftpDirEntry } from 'ssh2'
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
  utimesSync
} from 'fs'
import { basename, dirname } from 'path'
import { getSftp, isCancelled, clearCancelled, invalidateSftp } from './ssh-pool'
import { log } from './logger'
import { emitProgress, emitDirChanged } from './local-fs'
import { waitWhilePaused, releaseTask, globalBucket } from './transfer-gate'
import { checkLocalSpace, checkRemoteSpace } from './disk-space'
import { TransferProgress } from './transfer/progress'
import { configureFileConcurrency, fileSlots, targetLocks } from './transfer/limits'
import {
  commitLocalPart,
  discardPart,
  isShelfluxArtifact,
  localTailMatches,
  partPathFor,
  partSize,
  readPartMeta,
  writePartMeta
} from './transfer/staging'
import {
  commitRemotePart,
  readRemoteRange,
  readRemoteTail,
  remoteBackupPathFor,
  remoteFileSize,
  remotePartPathFor,
  removeRemoteFile
} from './transfer/remote-stage'
import type { FileEntry, Server } from '../../src/types'

function joinRemote(dir: string, name: string): string {
  if (!dir || dir === '/') return `/${name}`.replace(/\/+/g, '/')
  return `${dir.replace(/\/+$/, '')}/${name}`
}

function toFileEntry(name: string, path: string, attrs: Stats, isLink: boolean): FileEntry {
  const isDir = attrs.isDirectory()
  return {
    name,
    path,
    kind: isLink ? 'symlink' : isDir ? 'dir' : 'file',
    size: isDir ? 0 : Number(attrs.size || 0),
    // ssh2 的 SFTP attrs.mtime 已经是 Unix 秒（协议字段为 u32），不能再除 1000
    modified: attrs.mtime ? Math.floor(Number(attrs.mtime)) : undefined,
    permissions: attrs.mode !== undefined ? Number(attrs.mode) & 0o7777 : undefined,
    uid: attrs.uid !== undefined ? Number(attrs.uid) : undefined,
    gid: attrs.gid !== undefined ? Number(attrs.gid) : undefined,
    isSymlink: isLink
  }
}

function sftpListDir(sftp: SFTPWrapper, path: string): Promise<SftpDirEntry[]> {
  return new Promise((resolve, reject) => {
    sftp.readdir(path, (err, list) => {
      if (err) reject(err)
      else resolve(list as SftpDirEntry[])
    })
  })
}

function sftpStat(sftp: SFTPWrapper, path: string): Promise<Stats | null> {
  return new Promise((resolve) => {
    sftp.stat(path, (err, stats) => {
      if (err) resolve(null)
      else resolve(stats as unknown as Stats)
    })
  })
}

function sftpLstat(sftp: SFTPWrapper, path: string): Promise<Stats | null> {
  return new Promise((resolve) => {
    sftp.lstat(path, (err, stats) => {
      if (err) resolve(null)
      else resolve(stats as unknown as Stats)
    })
  })
}

function sftpExists(sftp: SFTPWrapper, path: string): Promise<boolean> {
  return sftpStat(sftp, path).then((s) => !!s)
}

export async function sftpList(server: Server, path: string): Promise<FileEntry[]> {
  const target = path || '/'
  try {
    return await withChannelRetry(server, 'sftpList', async () => {
      const sftp = await getSftp(server)
      const list = await sftpListDir(sftp, target)
      return await nativeSftpListFrom(sftp, target, list)
    })
  } catch (err) {
    if (shouldFallbackToCli(err)) {
      // 仅 macOS 且明确是 SFTP 子系统/通道不可用时，才用系统 ssh 兜底
      void (await import('./logger')).log('sftpList native failed, try CLI', target, err)
      const { cliList } = await import('./sftp-cli')
      return cliList(server, target)
    }
    throw normalizeSftpError(err, server)
  }
}

async function nativeSftpListFrom(
  sftp: SFTPWrapper,
  target: string,
  list: Awaited<ReturnType<typeof sftpListDir>>
): Promise<FileEntry[]> {
  const result: FileEntry[] = []
  for (const item of list) {
    const filename = (item as { filename: string }).filename
    if (filename === '.' || filename === '..') continue
    // 暂存/备份文件是内部实现细节，不当作可操作条目展示
    if (isShelfluxArtifact(filename)) continue
    const full = joinRemote(target, filename)
    const attrs = item as unknown as {
      filename: string
      attrs: {
        mode?: number
        uid?: number
        gid?: number
        size?: number
        mtime?: number
        isDirectory?: () => boolean
        isFile?: () => boolean
        isSymbolicLink?: () => boolean
      }
    }
    const a = attrs.attrs
    const mode = a?.mode ?? 0
    const isLink = a?.isSymbolicLink ? a.isSymbolicLink() : (mode & 0o170000) === 0o120000
    const isDirFlag = a?.isDirectory ? a.isDirectory() : (mode & 0o170000) === 0o040000
    const isFileFlag = a?.isFile ? a.isFile() : (mode & 0o170000) === 0o100000
    let kind: FileEntry['kind']
    let size = Number(a?.size || 0)
    let mtime: number | Date | undefined = a?.mtime
    let finalMode = mode & 0o7777
    let uid = a?.uid
    let gid = a?.gid
    if (isLink) {
      kind = 'symlink'
      const lst = await sftpLstat(sftp, full)
      if (lst) {
        size = Number(lst.size || 0)
        mtime = lst.mtime
        finalMode = (lst.mode ?? mode) & 0o7777
        uid = lst.uid
        gid = lst.gid
      }
    } else if (isDirFlag && !isFileFlag) {
      kind = 'dir'
    } else if (isFileFlag && !isDirFlag) {
      kind = 'file'
    } else {
      const st = await sftpStat(sftp, full)
      if (!st) kind = 'file'
      else if (st.isDirectory()) {
        kind = 'dir'
        size = 0
      } else {
        kind = 'file'
        size = Number(st.size || 0)
      }
      if (st) {
        mtime = st.mtime
        finalMode = (st.mode ?? mode) & 0o7777
        uid = st.uid
        gid = st.gid
      }
    }
    let modified: number | undefined
    if (typeof mtime === 'number') modified = mtime
    else if (mtime && typeof (mtime as Date).getTime === 'function')
      modified = Math.floor((mtime as Date).getTime() / 1000)
    result.push({
      name: filename,
      path: full,
      kind,
      size: kind === 'dir' ? 0 : size,
      modified,
      permissions: finalMode,
      uid: uid !== undefined ? Number(uid) : undefined,
      gid: gid !== undefined ? Number(gid) : undefined,
      isSymlink: isLink
    })
  }
  return result
}

export async function sftpListLegacy(_server: Server, _path: string): Promise<FileEntry[]> {
  return []
}

export async function sftpStatCmd(server: Server, path: string): Promise<FileEntry | null> {
  return withChannelRetry(server, 'sftpStat', async () => {
    const sftp = await getSftp(server)
    const st = await sftpStat(sftp, path)
    if (!st) return null
    const isLink = st.isSymbolicLink?.() ?? false
    return toFileEntry(basename(path.replace(/\/+$/, '')) || '/', path, st, isLink)
  })
}

export async function sftpExistsCmd(server: Server, path: string): Promise<boolean> {
  return withChannelRetry(server, 'sftpExists', async () => {
    const sftp = await getSftp(server)
    return sftpExists(sftp, path)
  })
}

export async function sftpMkdir(server: Server, path: string): Promise<void> {
  const sftp = await getSftp(server)
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  const absolute = normalized.startsWith('/')
  let cur = ''
  const segs = normalized.split('/')
  for (const seg of segs) {
    if (!seg) {
      if (absolute && !cur) cur = '/'
      continue
    }
    if (!cur) cur = absolute ? `/${seg}` : seg
    else cur = cur === '/' ? `/${seg}` : `${cur}/${seg}`
    const exists = await sftpExists(sftp, cur)
    if (!exists) {
      await new Promise<void>((resolve, reject) => {
        sftp.mkdir(cur, (err) => (err ? reject(err) : resolve()))
      })
    }
  }
  const meta = await sftpStat(sftp, normalized)
  if (!meta || !meta.isDirectory()) {
    throw new Error(`无法创建目录: ${path}`)
  }
  emitDirChanged('remote', dirname(normalized) || '/')
}

export async function sftpCreateFile(server: Server, path: string): Promise<void> {
  const sftp = await getSftp(server)
  await new Promise<void>((resolve, reject) => {
    sftp.writeFile(path, '', (err) => (err ? reject(err) : resolve()))
  })
  emitDirChanged('remote', dirname(path) || '/')
}

/** Delete path recursively without pre-collecting the full tree into memory */
async function removeRemoteRecursive(
  sftp: SFTPWrapper,
  path: string,
  taskId: string | undefined,
  counter: { n: number; lastEmit: number }
): Promise<void> {
  if (taskId && isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')
  const st = await sftpStat(sftp, path)
  if (!st) return
  if (st.isDirectory()) {
    const children = await sftpListDir(sftp, path)
    for (const c of children) {
      if (c.filename === '.' || c.filename === '..') continue
      await removeRemoteRecursive(sftp, joinRemote(path, c.filename), taskId, counter)
    }
    await new Promise<void>((resolve, reject) => {
      sftp.rmdir(path, (err) => (err ? reject(err) : resolve()))
    })
  } else {
    await new Promise<void>((resolve, reject) => {
      sftp.unlink(path, (err) => (err ? reject(err) : resolve()))
    })
  }
  counter.n++
  const now = Date.now()
  if (taskId && now - counter.lastEmit >= 150) {
    counter.lastEmit = now
    emitProgress(taskId, counter.n, 0, 0, 'running', path)
  }
}

export async function sftpRemove(
  server: Server,
  path: string,
  taskId?: string,
  reportDone = true
): Promise<void> {
  const sftp = await getSftp(server)
  if (taskId) emitProgress(taskId, 0, 0, 0, 'running', path)
  const counter = { n: 0, lastEmit: 0 }
  try {
    await removeRemoteRecursive(sftp, path, taskId, counter)
    if (taskId && reportDone) emitProgress(taskId, counter.n, counter.n, 0, 'done')
    clearCancelled(taskId || '')
    emitDirChanged('remote', dirname(path) || '/')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const cancelled = msg.includes('TRANSFER_CANCELLED') || isCancelled(taskId || '')
    if (taskId) emitProgress(taskId, counter.n, 0, 0, cancelled ? 'cancelled' : 'error', msg)
    clearCancelled(taskId || '')
    throw err
  }
}

export async function sftpRename(server: Server, from: string, to: string): Promise<void> {
  const sftp = await getSftp(server)
  await new Promise<void>((resolve, reject) => {
    sftp.rename(from, to, (err) => (err ? reject(err) : resolve()))
  })
  emitDirChanged('remote', dirname(from) || '/')
  if (dirname(to) !== dirname(from)) emitDirChanged('remote', dirname(to) || '/')
}

/**
 * 远端移动到另一个目录（面板内拖拽到文件夹）。
 * 优先 rename（原子、最快）；服务端拒绝跨目录 rename（Failure/不支持）时，
 * 降级为「复制到暂存 → 原子提交 → 删除源」，复制失败不会动源文件。
 * 目标同名时不静默覆盖：文件需 overwrite=true 才替换，目录一律拒绝合并。
 */
export async function sftpMove(
  server: Server,
  from: string,
  to: string,
  taskId?: string,
  overwrite = false
): Promise<'rename' | 'copy'> {
  if (from === to) return 'rename'
  const sftp = await getSftp(server)
  const done = () => {
    emitDirChanged('remote', dirname(from) || '/')
    if (dirname(to) !== dirname(from)) emitDirChanged('remote', dirname(to) || '/')
  }
  const renameP = (a: string, b: string) =>
    new Promise<void>((resolve, reject) => {
      sftp.rename(a, b, (err) => (err ? reject(err) : resolve()))
    })
  const unlinkP = (p: string) =>
    new Promise<void>((resolve, reject) => {
      sftp.unlink(p, (err) => (err ? reject(err) : resolve()))
    })

  if (!(await sftpLstat(sftp, from))) throw new Error('源文件已不存在，移动未执行')
  let dst = await sftpLstat(sftp, to)
  if (dst) {
    if (!overwrite) throw new Error('目标位置已存在同名项，请选择重命名或跳过')
    if (dst.isDirectory()) {
      throw new Error(`目标位置已有同名文件夹「${basename(to)}」，为避免覆盖其中内容，本次未移动`)
    }
  }

  // 1) 直接 rename：同目录改名原子且最快；支持覆盖的服务器会直接成功。
  let firstErr: unknown
  try {
    await renameP(from, to)
    done()
    return 'rename'
  } catch (err) {
    firstErr = err
  }

  // 2) 目标同名文件存在且允许覆盖：先改名备份旧目标，再提交；任一步失败都回滚。
  //    不能先 unlink 旧目标再 rename——rename 失败会让旧版本直接丢失。
  let rollbackFailed = false
  let backupPath = ''
  if (dst) {
    backupPath = remoteBackupPathFor(to)
    if ((await sftpLstat(sftp, backupPath)) !== null) {
      backupPath = `${backupPath}-${Date.now().toString(36)}`
    }
    try {
      await renameP(to, backupPath)
    } catch (backupErr) {
      const reason = errorMessage(backupErr)
      throw new Error(`移动失败：无法备份目标同名文件（${reason}），源文件未被改动`)
    }
    dst = null
    try {
      await renameP(from, to)
      await removeRemoteFile(sftp, backupPath)
      done()
      return 'rename'
    } catch (retryErr) {
      try {
        await renameP(backupPath, to)
      } catch {
        rollbackFailed = true
      }
      firstErr = retryErr
    }
  }
  if (rollbackFailed) {
    throw new Error(
      `移动失败，且旧目标恢复失败。原目标文件暂存于「${backupPath}」，请手动改名恢复后再重试。`
    )
  }

  // 3) 服务器不支持跨目录 rename：降级为「安全复制 → 删除源」。
  const msg = errorMessage(firstErr)
  const code = (firstErr as { code?: number })?.code
  const unsupported =
    code === 4 || code === 8 || /unsupported|not supported|not implemented|failure/i.test(msg)
  if (!unsupported) throw firstErr

  // 回退前再确认一次：源还在、目标没有意外出现（允许覆盖的文件由 commitRemotePart 负责备份替换）
  if (!(await sftpLstat(sftp, from))) throw new Error('源文件已不存在，移动未执行')
  const occupied = await sftpLstat(sftp, to)
  if (occupied) {
    if (!overwrite || occupied.isDirectory()) throw new Error('目标路径已被占用，移动未执行')
  }
  try {
    // 复制阶段不提前发 done：移动只有在源删除成功后才算完成
    await sftpCopy(server, from, to, taskId, false, overwrite)
  } catch (copyErr) {
    const reason = errorMessage(copyErr)
    throw new Error(`当前服务器不支持直接移动，复制回退也失败：${reason}。源文件仍保留在原位置。`)
  }
  try {
    if (taskId) emitProgress(taskId, 0, 0, 0, 'running', '已复制，正在删除源…')
    await sftpRemove(server, from, taskId, false)
  } catch (rmErr) {
    const reason = errorMessage(rmErr)
    throw new Error(`已复制到目标位置，但删除源失败：${reason}。请手动删除源，避免重复占用空间。`)
  }
  if (taskId) emitProgress(taskId, 1, 1, 0, 'done', '移动完成')
  done()
  return 'copy'
}

export async function sftpChmod(server: Server, path: string, mode: number): Promise<void> {
  const sftp = await getSftp(server)
  await new Promise<void>((resolve, reject) => {
    sftp.chmod(path, mode, (err) => (err ? reject(err) : resolve()))
  })
  emitDirChanged('remote', dirname(path) || '/')
}

export async function sftpSymlink(server: Server, target: string, linkPath: string): Promise<void> {
  const sftp = await getSftp(server)
  await new Promise<void>((resolve, reject) => {
    sftp.symlink(target, linkPath, (err) => (err ? reject(err) : resolve()))
  })
  emitDirChanged('remote', dirname(linkPath) || '/')
}

export async function sftpReadlink(server: Server, path: string): Promise<string> {
  const sftp = await getSftp(server)
  return new Promise((resolve, reject) => {
    sftp.readlink(path, (err, target) => (err ? reject(err) : resolve(target)))
  })
}

async function copyRemoteRecursive(
  sftp: SFTPWrapper,
  server: Server,
  from: string,
  to: string,
  taskId: string | undefined,
  counter: { n: number; lastEmit: number },
  skipped: { links: number },
  overwrite: boolean,
  nested = false
): Promise<void> {
  if (taskId && isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')
  if (from === to) throw new Error('源和目标相同，无需复制')
  // 用 lstat：复制符号链接会跟随到目标，链接成环时还会无限递归
  const st = await sftpLstat(sftp, from)
  if (!st) throw new Error('源不存在')
  if (st.isSymbolicLink?.()) {
    // 顶层显式复制链接直接报错；目录内嵌套链接跳过并计数，避免整个目录失败
    if (!nested) throw new Error('不支持复制符号链接')
    skipped.links++
    log('remote copy skip symlink', from)
    return
  }
  if (st.isDirectory()) {
    await sftpMkdir(server, to)
    const children = await sftpListDir(sftp, from)
    for (const c of children) {
      if (c.filename === '.' || c.filename === '..') continue
      if (isShelfluxArtifact(c.filename)) continue
      await copyRemoteRecursive(
        sftp,
        server,
        joinRemote(from, c.filename),
        joinRemote(to, c.filename),
        taskId,
        counter,
        skipped,
        overwrite,
        true
      )
    }
  } else {
    // 写同目录暂存再原子提交：中断不会留下半截目标，也不会把已有版本清空
    const expected = Number(st.size || 0)
    const part = remotePartPathFor(to)
    await new Promise<void>((resolve, reject) => {
      const rs = sftp.createReadStream(from)
      const ws = sftp.createWriteStream(part)
      let settled = false
      const done = (err?: Error) => {
        if (settled) return
        settled = true
        rs.destroy()
        ws.destroy()
        if (err) reject(err)
        else resolve()
      }
      rs.on('data', () => {
        if (taskId && isCancelled(taskId)) {
          done(new Error('TRANSFER_CANCELLED'))
        }
      })
      rs.pipe(ws)
      ws.on('close', () => done())
      ws.on('error', (err: Error) => done(err))
      rs.on('error', (err: Error) => done(err))
    })
    const got = await remoteFileSize(sftp, part)
    if (got !== expected) {
      await removeRemoteFile(sftp, part)
      throw new Error(`复制校验失败：暂存 ${got ?? '未知'} 字节，源 ${expected} 字节`)
    }
    await commitRemotePart(sftp, part, to, { overwrite })
  }
  counter.n++
  const now = Date.now()
  if (taskId && now - counter.lastEmit >= 150) {
    counter.lastEmit = now
    emitProgress(taskId, counter.n, 0, 0, 'running', to)
  }
}

export async function sftpCopy(
  server: Server,
  from: string,
  to: string,
  taskId?: string,
  reportDone = true,
  overwrite = true
): Promise<void> {
  const counter = { n: 0, lastEmit: 0 }
  const skipped = { links: 0 }
  if (taskId) emitProgress(taskId, 0, 0, 0, 'running', from)
  try {
    await withChannelRetry(server, 'sftpCopy', async () => {
      const sftp = await getSftp(server)
      await copyRemoteRecursive(sftp, server, from, to, taskId, counter, skipped, overwrite)
    })
    if (skipped.links) log('remote copy skipped symlinks', to, skipped.links)
    if (taskId && reportDone)
      emitProgress(
        taskId,
        counter.n,
        counter.n,
        0,
        'done',
        skipped.links ? `已跳过 ${skipped.links} 个符号链接` : undefined
      )
    clearCancelled(taskId || '')
    emitDirChanged('remote', dirname(to) || '/')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const cancelled = msg.includes('TRANSFER_CANCELLED') || isCancelled(taskId || '')
    if (taskId) emitProgress(taskId, counter.n, 0, 0, cancelled ? 'cancelled' : 'error', msg)
    clearCancelled(taskId || '')
    throw err
  }
}

/* ------------------- 瞬时错误自动重试（传输偶发失败的主因） ------------------- */

const TRANSFER_TRANSIENT_RE =
  /ECONNRESET|ETIMEDOUT|EPIPE|ECLOSED|Broken pipe|Connection lost|Timed out while waiting for handshake|No response from server|Channel closed|Server disconnect|EOF during negotiation|write EOF|reply was never sent|Channel not open|SFTP channel closed|Bad message|上传收尾超时|下载停滞|上传停滞|写入确认超时|上传校验失败|写入不完整/i

export function isTransientTransferError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return TRANSFER_TRANSIENT_RE.test(msg)
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** SFTP 通道已损坏（连接还在但通道不可用）：重建连接后重试一次 */
const CHANNEL_LOST_RE =
  /reply was never sent|Channel closed|Channel not open|SFTP channel closed|No response from server|ECLOSED|Bad message|上传收尾超时|写入确认超时|上传校验失败|写入不完整/i

function isChannelLostError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return !msg.includes('TRANSFER_CANCELLED') && CHANNEL_LOST_RE.test(msg)
}

/** 错误文案统一提取，避免各处对 Error / 字符串分叉处理 */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function isHostKeyError(err: unknown): boolean {
  return /Host denied|verification failed/i.test(errorMessage(err))
}

export function hostKeyErrorMessage(server: Server): string {
  return `服务器 ${server.host} 的主机密钥已变更，为防中间人攻击已拒绝连接。请在「设置 → 安全」删除该主机记录后重新连接信任。`
}

export function normalizeSftpError(err: unknown, server: Server): unknown {
  return isHostKeyError(err) ? new Error(hostKeyErrorMessage(server)) : err
}

/**
 * CLI 兜底只适用于「SFTP 子系统/通道在当前网络上不可用」这一类能力错误。
 * 主机密钥不匹配、认证失败、权限错误、取消、网络不可达、算法不兼容
 * 都不能回退到系统 ssh：否则会绕开安全提示，或把同一失败再经历一次超时。
 */
const CLI_FALLBACK_ALLOWED_RE =
  /subsystem|channel open failure|channel closed|channel not open|administratively prohibited|sftp.*(not available|unavailable|unsupported)|failed to start.*sftp|open failure/i

const CLI_FALLBACK_DENIED_RE =
  /Host denied|verification failed|host key|All configured authentication methods failed|Authentication failed|Permission denied|TRANSFER_CANCELLED|cancel|Unsupported algorithm|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|ENOENT|No route|Network is unreachable|getaddrinfo/i

export function shouldFallbackToCli(err: unknown): boolean {
  if (process.platform !== 'darwin') return false
  const msg = errorMessage(err)
  if (!msg || CLI_FALLBACK_DENIED_RE.test(msg)) return false
  return CLI_FALLBACK_ALLOWED_RE.test(msg)
}

async function withChannelRetry<T>(
  server: Server,
  label: string,
  op: () => Promise<T>
): Promise<T> {
  try {
    return await op()
  } catch (err) {
    if (!isChannelLostError(err)) throw err
    log(label + ' channel lost — reconnect & retry', server.host, err instanceof Error ? err.message : String(err))
    invalidateSftp(server)
    await sleep(300)
    return await op()
  }
}

/**
 * 以“单个文件”为粒度重试：连接被重置/超时等瞬时错误时，
 * 丢弃池中的半死连接、退避后重连并从断点继续，而不是整个任务直接失败。
 */
async function withStreamRetry(
  server: Server,
  taskId: string,
  op: (sftp: SFTPWrapper) => Promise<void>
): Promise<void> {
  const maxAttempts = 3
  let lastErr: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')
    try {
      const sftp = await getSftp(server)
      await op(sftp)
      return
    } catch (err) {
      lastErr = err
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('TRANSFER_CANCELLED') || !isTransientTransferError(err)) throw err
      if (attempt < maxAttempts) {
        log('transfer transient error, retrying', taskId, `attempt ${attempt}/${maxAttempts}`, msg)
        invalidateSftp(server)
        await sleep(400 * attempt)
      }
    }
  }
  throw lastErr
}

/** 下载续传起点：以本地已落盘字节为准，且不得超过远端大小 */
export function computeDownloadStart(localSize: number, remoteSize: number): number {
  if (remoteSize <= 0) return 0
  if (localSize <= 0) return 0
  return localSize < remoteSize ? localSize : 0
}

/** 上传续传起点：以远端已有字节为准，且不得超过本地源大小 */
export function computeUploadStart(localSize: number, remoteSize: number): number {
  if (remoteSize <= 0) return 0
  return remoteSize < localSize ? remoteSize : 0
}

/** 等待写流 drain（背压）；write 返回 false 时调用 */
function onceDrain(ws: import('stream').Writable): Promise<void> {
  return new Promise((resolve) => ws.once('drain', () => resolve()))
}

/** 给可能永不回调的 SFTP 操作加超时（超时 reject，由调用方决定是否容忍） */
function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(msg)), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

/** 传输停滞看门狗：持续 IDLE_MS 无数据则中止（避免任务永远停在「进行中」） */
function startIdleWatchdog(isSettled: () => boolean, fail: (e: Error) => void, label: string): {
  touch: () => void
  stop: () => void
} {
  const IDLE_MS = 60_000
  let last = Date.now()
  const timer = setInterval(() => {
    if (isSettled()) return
    if (Date.now() - last > IDLE_MS) {
      fail(new Error(`${label}停滞超过 60 秒无进展，已中止（可续传）`))
    }
  }, 5_000)
  return {
    touch: () => {
      last = Date.now()
    },
    stop: () => clearInterval(timer)
  }
}

/** 续传/复用前的一致性校验窗口：比对尾部 64KB，避免“大小对得上但内容不同”被拼接 */
const RESUME_CHECK_BYTES = 64 * 1024

/**
 * SFTP 的 mtime 是 Unix 秒；个别实现/测试桩会给出毫秒。
 * 统一归一为秒，避免“秒/毫秒”混用把时间比较粒度放大 1000 倍。
 */
function mtimeSeconds(value: unknown): number {
  const n = Number(value || 0)
  if (!Number.isFinite(n) || n <= 0) return 0
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n)
}

interface FileTransferCtx {
  taskId: string
  key: string
  progress: TransferProgress
  overwrite: boolean
  preserveMtime: boolean
}

/**
 * 下载单文件（暂存 + 原子提交版）：
 * - 先写同目录 `.<name>.shelflux-part`，永不直接写最终目标
 * - 只有远端大小/mtime 与暂存元数据一致、且尾部字节吻合时才续传
 * - 完成后 rename 覆盖目标；取消/断网留下可续传的临时文件，旧目标保持完整
 */
async function downloadFile(
  sftp: SFTPWrapper,
  remote: string,
  local: string,
  ctx: FileTransferCtx
): Promise<void> {
  return targetLocks.run(`download:${local}`, async () => {
    const release = await fileSlots.acquire()
    try {
      await downloadFileInner(sftp, remote, local, ctx)
    } finally {
      release()
    }
  })
}

async function downloadFileInner(
  sftp: SFTPWrapper,
  remote: string,
  local: string,
  ctx: FileTransferCtx
): Promise<void> {
  const { taskId, key, progress, preserveMtime } = ctx
  // overwrite=false 时目标已存在就直接拒绝，且不触碰现有文件；
  // 提交前会再检查一次，覆盖传输期间目标被别处创建的竞态。
  if (!ctx.overwrite && existsSync(local)) {
    throw new Error(`目标文件已存在，未覆盖：${local}`)
  }
  const rst = await sftpStat(sftp, remote)
  if (!rst || rst.isDirectory()) throw new Error('远端文件不存在或已是目录')
  const remoteSize = Number(rst.size || 0)
  const remoteMtime = mtimeSeconds(rst.mtime)
  mkdirSync(dirname(local), { recursive: true })
  const part = partPathFor(local)
  let offset = 0
  let note = ''

  // overwrite 只表示“允许替换最终目标”。暂存能否复用必须由来源身份与
  // 尾部字节决定；若在这里因 overwrite 丢弃暂存，UI 的“续传”会变全量重传。
  if (existsSync(part)) {
    const ps = partSize(part)
    const meta = readPartMeta(part)
    const sameSource =
      !!meta &&
      meta.direction === 'download' &&
      meta.sourceSize === remoteSize &&
      Math.floor(meta.sourceMtimeMs / 1000) === remoteMtime
    if (ps > 0 && sameSource && ps <= remoteSize) {
      const want = Math.min(RESUME_CHECK_BYTES, ps)
      const tail = await readRemoteTail(sftp, remote, ps, want)
      if (tail.length === want && (await localTailMatches(part, tail, ps))) {
        offset = ps
      } else {
        note = '暂存文件与远端内容不一致，已重新下载'
      }
    } else if (ps > 0) {
      note = '远端文件已变化，已从头下载'
    }
  }
  if (offset === 0) discardPart(part)

  writePartMeta(part, {
    v: 1,
    direction: 'download',
    sourceSize: remoteSize,
    sourceMtimeMs: remoteMtime * 1000,
    remotePath: remote,
    createdAt: Date.now()
  })
  progress.begin(key, offset)
  if (note) {
    log('download resume discarded', remote, note)
    emitProgress(taskId, progress.value, remoteSize, 0, 'running', note)
  }

  if (offset === remoteSize && remoteSize > 0) {
    // 上次已完整落盘，只需校验尾部后提交
    if (preserveMtime && remoteMtime > 0) utimesSync(part, remoteMtime, remoteMtime)
    commitLocalPart(part, local, ctx.overwrite)
    progress.complete(key, remoteSize)
    return
  }

  await new Promise<void>((resolve, reject) => {
    const rs = sftp.createReadStream(remote, offset > 0 ? { start: offset } : undefined)
    const ws = createWriteStream(part, { flags: offset > 0 ? 'a' : 'w' })
    let settled = false
    let watchdog: { touch: () => void; stop: () => void } | null = null
    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      watchdog?.stop()
      rs.destroy()
      ws.destroy()
      reject(err instanceof Error ? err : new Error(String(err)))
    }
    watchdog = startIdleWatchdog(() => settled, fail, '下载')
    let chain: Promise<void> = Promise.resolve()
    const pumpChunk = async (buf: Buffer) => {
      if (settled) return
      if (isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')
      await waitWhilePaused(taskId, () => isCancelled(taskId))
      if (isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')
      await globalBucket.acquire(buf.length)
      if (settled) return
      if (isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')
      watchdog?.touch()
      progress.advance(key, buf.length)
      if (ws.write(buf) === false) await onceDrain(ws)
      if (settled) return
      if (isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')
      rs.resume()
    }
    rs.on('data', (chunk: string | Buffer) => {
      if (settled) return
      rs.pause()
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      chain = chain.then(() => pumpChunk(buf)).catch(fail)
    })
    rs.on('end', () => {
      chain = chain
        .then(() => {
          if (settled) return
          ws.end()
        })
        .catch(fail)
    })
    ws.on('finish', () => {
      if (settled) return
      settled = true
      watchdog?.stop()
      try {
        const actual = partSize(part)
        if (actual !== remoteSize) {
          throw new Error(`下载校验失败：已写入 ${actual} 字节，远端 ${remoteSize} 字节`)
        }
        if (preserveMtime && remoteMtime > 0) utimesSync(part, remoteMtime, remoteMtime)
        commitLocalPart(part, local, ctx.overwrite)
        progress.complete(key, remoteSize)
        resolve()
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
    ws.on('error', fail)
    rs.on('error', fail)
  })
}

/** SFTP 原生写入管线常量（重构：不再依赖 Node 写流的 finish/close 语义） */
const UPLOAD_CHUNK = 128 * 1024
const UPLOAD_WINDOW = 4
const WRITE_ACK_TIMEOUT = 30_000
const OPEN_TIMEOUT = 12_000
const CLOSE_TIMEOUT = 20_000

function sftpOpenHandle(sftp: SFTPWrapper, path: string, flags: OpenMode): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    sftp.open(path, flags, (err, handle) => (err ? reject(err) : resolve(handle)))
  })
}

function sftpWriteChunk(sftp: SFTPWrapper, handle: Buffer, buf: Buffer, position: number): Promise<number> {
  return new Promise((resolve, reject) => {
    sftp.write(handle, buf, 0, buf.length, position, (err?: Error | null) => {
      if (err) reject(err)
      else resolve(buf.length)
    })
  })
}

function sftpCloseHandle(sftp: SFTPWrapper, handle: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.close(handle, (err) => (err ? reject(err) : resolve()))
  })
}

export interface UploadTracker {
  progress: TransferProgress
  key: string
}

function readLocalRange(path: string, start: number, len: number): Buffer {
  const buf = Buffer.alloc(Math.max(0, len))
  if (len <= 0 || start < 0) return buf
  let fd: number | null = null
  try {
    fd = openSync(path, 'r')
    const n = readSync(fd, buf, 0, len, start)
    return n === len ? buf : buf.subarray(0, n)
  } catch {
    return Buffer.alloc(0)
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * 上传单文件（暂存 + 原子提交版）：
 * - 数据写入远端同目录 `.<name>.shelflux-part`，旧目标在成功前保持可用
 * - 续传前用首尾字节比对确认临时文件确实属于当前本地源，大小相同但内容不同不会误判成功
 * - 全部确认（close + stat 大小一致）后才 rename 覆盖最终路径
 * - 进度 = 服务器已确认的字节（固定窗口 + 每批写确认超时）
 */
export async function uploadFile(
  sftp: SFTPWrapper,
  local: string,
  remote: string,
  taskId: string,
  total: number,
  baseTransferred: number,
  speedRef: { last: number; bytes: number; speed: number },
  preserveMtime: boolean,
  overwrite: boolean,
  tracker?: UploadTracker
): Promise<void> {
  return targetLocks.run(`upload:${remote}`, async () => {
    const release = await fileSlots.acquire()
    try {
      await uploadFileInner(
        sftp,
        local,
        remote,
        taskId,
        total,
        baseTransferred,
        speedRef,
        preserveMtime,
        overwrite,
        tracker
      )
    } finally {
      release()
    }
  })
}

async function uploadFileInner(
  sftp: SFTPWrapper,
  local: string,
  remote: string,
  taskId: string,
  total: number,
  baseTransferred: number,
  speedRef: { last: number; bytes: number; speed: number },
  preserveMtime: boolean,
  overwrite: boolean,
  tracker?: UploadTracker
): Promise<void> {
  const localStat = statSync(local)
  const localSize = localStat.size
  const part = remotePartPathFor(remote)
  // overwrite=false：开始前发现远端已有同名项就拒绝，避免白传一轮；
  // 提交前还会复查，避免传输期间远端出现同名文件被覆盖。
  if (!overwrite) {
    const existing = await sftpLstat(sftp, remote)
    if (existing) {
      throw new Error(`远端目标文件已存在，未覆盖：${remote}`)
    }
  }
  let partBytes = (await remoteFileSize(sftp, part)) ?? 0
  let offset = 0

  // overwrite 只表示“允许替换最终目标”，不能据此丢弃暂存；复用前会用
  // 首尾字节确认暂存确实属于当前本地文件，来源变化时会自动从头上传。
  if (partBytes > 0 && partBytes <= localSize) {
    const check = Math.min(RESUME_CHECK_BYTES, partBytes)
    const remoteTail = await readRemoteTail(sftp, part, partBytes, check)
    const localTail = readLocalRange(local, partBytes - remoteTail.length, remoteTail.length)
    const remoteHead = await readRemoteRange(sftp, part, 0, check - 1)
    const localHead = readLocalRange(local, 0, check)
    if (remoteTail.length === localTail.length && remoteTail.equals(localTail) && remoteHead.equals(localHead)) {
      offset = partBytes
    } else {
      await removeRemoteFile(sftp, part)
      partBytes = 0
    }
  } else if (partBytes > 0) {
    // 临时文件比本地源还大：不可能是当前文件的有效前缀
    await removeRemoteFile(sftp, part)
    partBytes = 0
  }

  let handle: Buffer | null = null
  let fd: number | null = null
  let reported = offset
  const report = (force = false) => {
    if (tracker) {
      if (offset > reported) {
        tracker.progress.advance(tracker.key, offset - reported)
        reported = offset
      } else if (force) {
        tracker.progress.advance(tracker.key, 0)
      }
      return
    }
    const now = Date.now()
    if (!force && now - speedRef.last < 250) return
    const dt = Math.max(1, now - speedRef.last)
    speedRef.speed = ((offset - reported) * 1000) / dt
    reported = offset
    speedRef.last = now
    emitProgress(taskId, baseTransferred + offset, total, speedRef.speed, 'running')
  }
  // 每次尝试（含内部重试）都以本次权威 offset 重置账本，避免把上一轮
  // 已上报的字节再次累加，导致进度提前冲到 100%。
  tracker?.progress.begin(tracker.key, offset)
  report(true)

  try {
    try {
      handle = await withTimeout(
        sftpOpenHandle(sftp, part, offset > 0 ? 'r+' : 'w'),
        OPEN_TIMEOUT,
        '打开远端临时文件超时'
      )
    } catch (err) {
      if (offset > 0) {
        offset = 0
        reported = 0
        tracker?.progress.begin(tracker.key, 0)
        handle = await withTimeout(sftpOpenHandle(sftp, part, 'w'), OPEN_TIMEOUT, '打开远端临时文件超时')
      } else {
        throw err
      }
    }

    fd = openSync(local, 'r')
    let pos = offset
    while (pos < localSize) {
      if (isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')
      await waitWhilePaused(taskId, () => isCancelled(taskId))
      if (isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')

      const batch: { buf: Buffer; position: number }[] = []
      let batchBytes = 0
      for (let i = 0; i < UPLOAD_WINDOW && pos < localSize; i++) {
        const len = Math.min(UPLOAD_CHUNK, localSize - pos)
        const buf = Buffer.allocUnsafe(len)
        readSync(fd, buf, 0, len, pos)
        batch.push({ buf, position: pos })
        pos += len
        batchBytes += len
      }
      await globalBucket.acquire(batchBytes)
      if (isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')

      const written = await withTimeout(
        Promise.all(batch.map((b) => sftpWriteChunk(sftp, handle as Buffer, b.buf, b.position))),
        WRITE_ACK_TIMEOUT,
        '写入确认超时（30 秒）：服务器未确认数据块'
      )
      for (let i = 0; i < batch.length; i++) {
        if (written[i] !== batch[i].buf.length) {
          throw new Error(`写入不完整（第 ${batch[i].position} 字节起：${written[i]}/${batch[i].buf.length}）`)
        }
      }
      offset += batchBytes
      report()
    }

    report(true)
    await withTimeout(sftpCloseHandle(sftp, handle), CLOSE_TIMEOUT, '关闭远端临时文件超时')
    handle = null

    // 提交前校验临时文件大小，防止“收尾 ack 丢失”被误判成功
    const partFinal = await withTimeout(remoteFileSize(sftp, part), 8_000, 'stat timeout')
    if (partFinal !== localSize) {
      throw new Error(`上传校验失败：远端暂存 ${partFinal ?? '未知'} 字节，本地 ${localSize} 字节`)
    }

    if (preserveMtime) {
      try {
        await withTimeout(
          new Promise<void>((res) => {
            sftp.utimes(part, localStat.atime, localStat.mtime, () => res())
          }),
          3_000,
          'utimes timeout'
        )
      } catch {
        /* 时间戳失败不影响上传成功 */
      }
    }

    if (!overwrite) {
      const occupied = await sftpLstat(sftp, remote)
      if (occupied) {
        throw new Error(`远端目标文件在传输期间被创建，已拒绝覆盖：${remote}`)
      }
    }

    await withTimeout(
      commitRemotePart(sftp, part, remote, { overwrite }),
      15_000,
      '提交远端文件超时'
    )
    const fin = await withTimeout(remoteFileSize(sftp, remote), 8_000, 'stat timeout').catch(() => null)
    if (fin !== null && fin !== localSize) {
      throw new Error(`上传校验失败：远端 ${fin} 字节，本地 ${localSize} 字节`)
    }
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
    if (handle) {
      try {
        await withTimeout(sftpCloseHandle(sftp, handle), 5_000, 'close timeout').catch(() => {})
      } catch {
        /* ignore */
      }
    }
  }
}

function walkLocalTree(path: string): {
  files: { path: string; size: number; remoteRel: string }[]
  dirs: string[]
  total: number
} {
  const { readdirSync } = require('fs') as typeof import('fs')
  const files: { path: string; size: number; remoteRel: string }[] = []
  const dirs = new Set<string>()
  const st = lstatSync(path)
  if (!st.isDirectory()) {
    return { files: [{ path, size: st.size, remoteRel: '' }], dirs: [], total: st.size }
  }
  const walk = (p: string, rel: string) => {
    let names: string[]
    try {
      names = readdirSync(p)
    } catch {
      return
    }
    for (const name of names) {
      // 跳过自身暂存/备份文件，避免把未完成数据或旧版本当成用户文件同步出去
      if (isShelfluxArtifact(name)) continue
      const child = `${p}/${name}`
      const childRel = rel ? `${rel}/${name}` : name
      let s
      try {
        s = lstatSync(child)
      } catch {
        continue
      }
      // 符号链接不跟随：链接到祖先目录会造成无限递归
      if (s.isSymbolicLink()) continue
      if (s.isDirectory()) {
        dirs.add(childRel)
        walk(child, childRel)
      } else {
        files.push({ path: child, size: s.size, remoteRel: childRel })
      }
    }
  }
  walk(path, '')
  return { files, dirs: [...dirs], total: files.reduce((a, b) => a + b.size, 0) }
}

async function walkRemoteTree(
  sftp: SFTPWrapper,
  path: string
): Promise<{
  files: { path: string; size: number; localRel: string }[]
  dirs: string[]
  dirTimes: Record<string, number>
  total: number
}> {
  const files: { path: string; size: number; localRel: string }[] = []
  const dirs = new Set<string>()
  const dirTimes: Record<string, number> = {}
  const noteDirTime = (rel: string, mtime: unknown) => {
    const t = Number(mtime || 0)
    if (t > 0) dirTimes[rel] = t
  }
  const walk = async (p: string, rel: string): Promise<void> => {
    const children = await sftpListDir(sftp, p)
    for (const c of children) {
      if (c.filename === '.' || c.filename === '..') continue
      if (isShelfluxArtifact(c.filename)) continue
      const childRel = rel ? `${rel}/${c.filename}` : c.filename
      const childPath = joinRemote(p, c.filename)
      // Use readdir attrs first; only stat when type is unclear
      const a = (c as unknown as { attrs?: { mode?: number; size?: number; mtime?: number } }).attrs
      const mode = a?.mode ?? 0
      const type = mode & 0o170000
      const isDir = type === 0o040000
      const isFile = type === 0o100000
      const isLink = type === 0o120000
      if (isLink) {
        // 不跟随符号链接：链接到祖先目录会无限递归，也会把目录树复制到意外位置
        continue
      }
      if (isDir) {
        dirs.add(childRel)
        noteDirTime(childRel, a?.mtime)
        await walk(childPath, childRel)
      } else if (isFile) {
        files.push({ path: childPath, size: Number(a?.size || 0), localRel: childRel })
      } else {
        const st = await sftpLstat(sftp, childPath)
        if (!st) continue
        if (st.isSymbolicLink()) continue
        if (st.isDirectory()) {
          dirs.add(childRel)
          noteDirTime(childRel, st.mtime)
          await walk(childPath, childRel)
        } else {
          files.push({ path: childPath, size: Number(st.size || 0), localRel: childRel })
        }
      }
    }
  }
  await walk(path, '')
  return { files, dirs: [...dirs], dirTimes, total: files.reduce((a, b) => a + b.size, 0) }
}

/** Create remote dirs once, parents first; skip already-created paths */
async function ensureRemoteDirs(
  sftp: SFTPWrapper,
  root: string,
  relDirs: string[],
  created: Set<string>
): Promise<void> {
  const sorted = [...relDirs].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  const ensureOne = async (abs: string) => {
    if (created.has(abs)) return
    try {
      const st = await sftpStat(sftp, abs)
      if (st?.isDirectory()) {
        created.add(abs)
        return
      }
    } catch {
      /* create below */
    }
    await new Promise<void>((resolve, reject) => {
      sftp.mkdir(abs, (err) => {
        // ignore already-exists
        if (err && !/exists/i.test(String(err.message || err))) reject(err)
        else resolve()
      })
    })
    created.add(abs)
  }
  await ensureOne(root)
  for (const rel of sorted) {
    const abs = joinRemote(root, rel)
    await ensureOne(abs)
  }
}

/** Run async jobs with a concurrency limit (1–10) */
async function mapLimit<T>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>
): Promise<void> {
  const n = Math.max(1, Math.min(limit || 3, 10))
  let i = 0
  let firstErr: unknown = null
  const worker = async () => {
    for (;;) {
      if (firstErr) return
      const idx = i++
      if (idx >= items.length) return
      try {
        await fn(items[idx], idx)
      } catch (err) {
        if (!firstErr) firstErr = err
        return
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
  if (firstErr) throw firstErr
}

export async function sftpDownload(
  server: Server,
  remote: string,
  local: string,
  taskId: string,
  offset = 0,
  concurrency = 3,
  overwrite = false,
  preserveMtime = false
): Promise<void> {
  try {
    return await withChannelRetry(server, 'sftpDownload', () =>
      sftpDownloadNative(server, remote, local, taskId, offset, concurrency, overwrite, preserveMtime)
    )
  } catch (err) {
    const msg = errorMessage(err)
    if (shouldFallbackToCli(err)) {
      log('sftpDownload native failed, try CLI', remote, msg)
      const { cliDownload, cliDownloadDir, cliIsDir } = await import('./sftp-cli')
      const isDir = await cliIsDir(server, remote).catch(() => false)
      if (isDir) {
        await cliDownloadDir(server, remote, local, overwrite)
      } else {
        await cliDownload(server, remote, local, overwrite)
      }
      emitProgress(taskId, 1, 1, 0, 'done')
      emitDirChanged('local', dirname(local))
      return
    }
    throw normalizeSftpError(err, server)
  }
}

async function sftpDownloadNative(
  server: Server,
  remote: string,
  local: string,
  taskId: string,
  offset: number,
  concurrency: number,
  overwrite: boolean,
  preserveMtime: boolean
): Promise<void> {
  configureFileConcurrency(concurrency)
  const sftp = await getSftp(server)
  const st = await sftpStat(sftp, remote)
  if (!st) throw new Error('远端路径不存在')
  let doneTotal = 0

  try {
    if (st.isDirectory()) {
      emitProgress(taskId, 0, 0, 0, 'running', '正在扫描目录…')
      const { files, total, dirTimes } = await walkRemoteTree(sftp, remote)
      doneTotal = total
      mkdirSync(local, { recursive: true })
      const parentDirs = new Set<string>()
      for (const f of files) {
        if (f.localRel.includes('/')) {
          const parts = f.localRel.split('/')
          let acc = ''
          for (let k = 0; k < parts.length - 1; k++) {
            acc = acc ? `${acc}/${parts[k]}` : parts[k]
            parentDirs.add(acc)
          }
        }
      }
      for (const rel of [...parentDirs].sort((a, b) => a.split('/').length - b.split('/').length)) {
        mkdirSync(`${local}/${rel}`.replace(/\/+/g, '/'), { recursive: true })
      }
      checkLocalSpace(local, total)
      const tracker = new TransferProgress(total, (t, tot, sp) =>
        emitProgress(taskId, t, tot, sp, 'running')
      )
      emitProgress(taskId, 0, total, 0, 'running')
      const failures: { rel: string; msg: string }[] = []
      await mapLimit(files, concurrency, async (f) => {
        if (isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')
        const dest = f.localRel ? `${local}/${f.localRel}`.replace(/\/+/g, '/') : local
        const key = f.localRel || f.path
        try {
          await withStreamRetry(server, taskId, (fresh) =>
            downloadFile(fresh, f.path, dest, { taskId, key, progress: tracker, overwrite, preserveMtime })
          )
        } catch (err) {
          tracker.abort(key)
          const m = err instanceof Error ? err.message : String(err)
          if (m.includes('TRANSFER_CANCELLED') || isCancelled(taskId)) throw err
          failures.push({ rel: f.localRel || f.path, msg: m })
        }
      })
      if (failures.length) {
        const head = failures
          .slice(0, 3)
          .map((x) => `${x.rel}（${x.msg}）`)
          .join('；')
        throw new Error(`下载完成 ${files.length - failures.length}/${files.length}，失败：${head}`)
      }
      tracker.finish()
      if (preserveMtime) {
        // 文件写入会改变父目录 mtime，统一在全部文件完成后恢复目录时间
        const rootMtime = Number(st.mtime || 0)
        for (const [rel, t] of Object.entries(dirTimes)) {
          try {
            utimesSync(`${local}/${rel}`.replace(/\/+/g, '/'), t, t)
          } catch {
            /* 目录时间戳失败不影响传输 */
          }
        }
        if (rootMtime > 0) {
          try {
            utimesSync(local, rootMtime, rootMtime)
          } catch {
            /* ignore */
          }
        }
      }
    } else {
      doneTotal = st.size || 0
      checkLocalSpace(dirname(local) || '/', st.size || 0)
      const tracker = new TransferProgress(st.size || 0, (t, tot, sp) =>
        emitProgress(taskId, t, tot, sp, 'running')
      )
      await withStreamRetry(server, taskId, (fresh) =>
        downloadFile(fresh, remote, local, {
          taskId,
          key: remote,
          progress: tracker,
          overwrite,
          preserveMtime
        })
      ).catch((err) => {
        const m = err instanceof Error ? err.message : String(err)
        throw new Error(`下载失败（${remote}）：${m}`)
      })
      tracker.finish()
    }
    emitProgress(taskId, doneTotal, doneTotal, 0, 'done')
    emitDirChanged('local', dirname(local))
    clearCancelled(taskId)
    releaseTask(taskId)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const cancelled = msg.includes('TRANSFER_CANCELLED') || isCancelled(taskId)
    let offsetNow = offset
    const part = partPathFor(local)
    try {
      // 进度以可续传的暂存文件为准；最终目标此时仍是旧版本，不能拿它当进度
      if (existsSync(part)) offsetNow = partSize(part)
      else if (existsSync(local)) offsetNow = statSync(local).size
    } catch {
      /* ignore */
    }
    emitProgress(taskId, offsetNow, 0, 0, cancelled ? 'cancelled' : 'error', msg)
    log('sftpDownload failed', server.host, remote, msg)
    clearCancelled(taskId)
    releaseTask(taskId)
    throw err
  }
}

export async function sftpUpload(
  server: Server,
  local: string,
  remote: string,
  taskId: string,
  offset = 0,
  preserveMtime = true,
  concurrency = 3,
  overwrite = false
): Promise<void> {
  try {
    return await withChannelRetry(server, 'sftpUpload', () =>
      sftpUploadNative(server, local, remote, taskId, offset, preserveMtime, concurrency, overwrite)
    )
  } catch (err) {
    const msg = errorMessage(err)
    if (shouldFallbackToCli(err)) {
      log('sftpUpload native failed, try CLI', remote, msg)
      const { cliUpload, cliUploadDir } = await import('./sftp-cli')
      const { statSync: st } = await import('fs')
      const isDir = st(local).isDirectory()
      if (isDir) {
        await cliUploadDir(server, local, remote, overwrite)
      } else {
        await cliUpload(server, local, remote, overwrite)
      }
      emitProgress(taskId, 1, 1, 0, 'done')
      emitDirChanged('remote', dirname(remote) || '/')
      return
    }
    throw normalizeSftpError(err, server)
  }
}

export async function sftpUploadNative(
  server: Server,
  local: string,
  remote: string,
  taskId: string,
  offset: number,
  preserveMtime: boolean,
  concurrency: number,
  overwrite: boolean
): Promise<void> {
  configureFileConcurrency(concurrency)
  const sftp = await getSftp(server)
  if (!existsSync(local)) throw new Error('本地路径不存在')
  const st = statSync(local)
  const speedRef = { last: Date.now(), bytes: 0, speed: 0 }
  let doneTotal = 0

  try {
    if (st.isDirectory()) {
      emitProgress(taskId, 0, 0, 0, 'running', '正在扫描目录…')
      const { files, dirs, total } = walkLocalTree(local)
      doneTotal = total
      const created = new Set<string>()
      await ensureRemoteDirs(sftp, remote, dirs, created)
      await checkRemoteSpace(server, remote, total)
      emitProgress(taskId, 0, total, 0, 'running')
      const tracker = new TransferProgress(total, (t, tot, sp) =>
        emitProgress(taskId, t, tot, sp, 'running')
      )
      const failures: { rel: string; msg: string }[] = []
      await mapLimit(files, concurrency, async (f) => {
        if (isCancelled(taskId)) throw new Error('TRANSFER_CANCELLED')
        const dest = joinRemote(remote, f.remoteRel)
        const key = f.remoteRel || f.path
        try {
          await withStreamRetry(server, taskId, (fresh) =>
            uploadFile(fresh, f.path, dest, taskId, total, 0, speedRef, preserveMtime, overwrite, {
              progress: tracker,
              key
            })
          )
          tracker.complete(key, f.size)
        } catch (err) {
          tracker.abort(key)
          const m = err instanceof Error ? err.message : String(err)
          if (m.includes('TRANSFER_CANCELLED') || isCancelled(taskId)) throw err
          failures.push({ rel: f.remoteRel || f.path, msg: m })
        }
      })
      if (failures.length) {
        // 通道中断类失败：并发下服务器/网络易断，失效连接后串行补传一次
        const lost = failures.filter((f) => isChannelLostError(new Error(f.msg)))
        if (lost.length) {
          log('upload retry sequentially after channel loss', remote, `${lost.length}/${failures.length}`)
          invalidateSftp(server)
          await sleep(400)
          const still: { rel: string; msg: string }[] = []
          const lostSet = new Set(lost.map((f) => f.rel))
          for (const f of lost) {
            const item = files.find((x) => (x.remoteRel || x.path) === f.rel)
            if (!item) {
              still.push(f)
              continue
            }
            try {
              await withChannelRetry(server, 'sftpUpload-serial', async () => {
                const sftp2 = await getSftp(server)
                await uploadFile(
                  sftp2,
                  item.path,
                  joinRemote(remote, item.remoteRel),
                  taskId,
                  total,
                  0,
                  speedRef,
                  preserveMtime,
                  overwrite,
                  { progress: tracker, key: f.rel }
                )
              })
              tracker.complete(f.rel, item.size)
            } catch (err) {
              const m = err instanceof Error ? err.message : String(err)
              tracker.abort(f.rel)
              still.push({ rel: f.rel, msg: m })
            }
          }
          const rest = failures.filter((f) => !lostSet.has(f.rel))
          failures.length = 0
          failures.push(...rest, ...still)
        }
      }
      if (failures.length) {
        const head = failures
          .slice(0, 3)
          .map((x) => `${x.rel}（${x.msg}）`)
          .join('；')
        throw new Error(`上传完成 ${files.length - failures.length}/${files.length}，失败：${head}`)
      }
      tracker.finish()
    } else {
      doneTotal = st.size
      await checkRemoteSpace(server, dirname(remote) || '/', st.size)
      const tracker = new TransferProgress(st.size, (t, tot, sp) =>
        emitProgress(taskId, t, tot, sp, 'running')
      )
      await withStreamRetry(server, taskId, (fresh) =>
        uploadFile(fresh, local, remote, taskId, st.size, 0, speedRef, preserveMtime, overwrite, {
          progress: tracker,
          key: remote
        })
      ).catch(async (err) => {
        const m = err instanceof Error ? err.message : String(err)
        tracker.abort(remote)
        throw new Error(`上传失败（${remote}）：${m}`)
      })
      tracker.finish()
    }
    emitProgress(taskId, doneTotal, doneTotal, 0, 'done')
    emitDirChanged('remote', dirname(remote) || '/')
    clearCancelled(taskId)
    releaseTask(taskId)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const cancelled = msg.includes('TRANSFER_CANCELLED') || isCancelled(taskId)
    let offsetNow = offset
    try {
      const partNow = await remoteFileSize(sftp, remotePartPathFor(remote))
      if (partNow !== null) offsetNow = partNow
    } catch {
      /* ignore */
    }
    emitProgress(taskId, offsetNow, 0, 0, cancelled ? 'cancelled' : 'error', msg)
    log('sftpUpload failed', server.host, remote, msg)
    clearCancelled(taskId)
    releaseTask(taskId)
    throw err
  }
}
