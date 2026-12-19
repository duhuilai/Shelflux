/**
 * 远端暂存与提交：
 * - 上传先写同目录隐藏临时文件，全部确认后再原子改名，失败不会破坏旧目标
 * - 用 OpenSSH posix-rename 扩展做“原子替换”；服务器不支持时退化为
 *   “先删除旧目标再改名”，并保证临时文件本身已校验完整
 */

import type { SFTPWrapper } from 'ssh2'

const PART_SUFFIX = '.shelflux-part'

function joinRemote(dir: string, name: string): string {
  if (!dir || dir === '/') return `/${name}`.replace(/\/+/g, '/')
  return `${dir.replace(/\/+$/, '')}/${name}`
}

export function remotePartPathFor(target: string): string {
  const idx = target.lastIndexOf('/')
  const dir = idx <= 0 ? '/' : target.slice(0, idx)
  const base = idx < 0 ? target : target.slice(idx + 1)
  return joinRemote(dir === '/' ? '' : dir, `.${base}${PART_SUFFIX}`)
}

/** 不支持 posix-rename 时的旧目标备份路径（与目标同目录） */
export function remoteBackupPathFor(target: string): string {
  const idx = target.lastIndexOf('/')
  const dir = idx <= 0 ? '/' : target.slice(0, idx)
  const base = idx < 0 ? target : target.slice(idx + 1)
  return joinRemote(dir === '/' ? '' : dir, `.${base}.shelflux-bak`)
}

export function isRemotePartPath(path: string): boolean {
  return path.endsWith(PART_SUFFIX)
}

export function readRemoteRange(
  sftp: SFTPWrapper,
  path: string,
  start: number,
  endInclusive: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (endInclusive < start) return resolve(Buffer.alloc(0))
    const chunks: Buffer[] = []
    const rs = sftp.createReadStream(path, { start, end: endInclusive })
    rs.on('data', (c: string | Buffer) => chunks.push(typeof c === 'string' ? Buffer.from(c) : c))
    rs.on('end', () => resolve(Buffer.concat(chunks)))
    rs.on('error', (err: Error) => reject(err))
  })
}

/** 读取 [max(0, position-len), position) 区间，用于续传前的一致性比对 */
export async function readRemoteTail(
  sftp: SFTPWrapper,
  path: string,
  position: number,
  len: number
): Promise<Buffer> {
  if (position <= 0 || len <= 0) return Buffer.alloc(0)
  const start = Math.max(0, position - len)
  return readRemoteRange(sftp, path, start, position - 1)
}

export function removeRemoteFile(sftp: SFTPWrapper, path: string): Promise<void> {
  return new Promise((resolve) => {
    sftp.unlink(path, () => resolve())
  })
}

function posixRename(sftp: SFTPWrapper, from: string, to: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      sftp.ext_openssh_rename(from, to, (err) => {
        if (err) reject(err)
        else resolve()
      })
    } catch (err) {
      reject(err)
    }
  })
}

function plainRename(sftp: SFTPWrapper, from: string, to: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.rename(from, to, (err) => (err ? reject(err) : resolve()))
  })
}

export async function remoteFileSize(sftp: SFTPWrapper, path: string): Promise<number | null> {
  return new Promise((resolve) => {
    sftp.stat(path, (err, st) => {
      if (err || !st) resolve(null)
      else resolve(Number(st.size || 0))
    })
  })
}

/** lstat 可识别失效的符号链接；普通 stat 会把它们误判成“不存在”。 */
export async function remoteEntryExists(sftp: SFTPWrapper, path: string): Promise<boolean> {
  return new Promise((resolve) => {
    sftp.lstat(path, (err, st) => resolve(!err && !!st))
  })
}

/**
 * 提交远端临时文件。调用前必须已确认临时文件大小 == 本地大小。
 * 返回 'atomic' 表示走了 posix-rename（旧目标在改名瞬间被替换）。
 */
export async function commitRemotePart(
  sftp: SFTPWrapper,
  part: string,
  target: string,
  options: { overwrite?: boolean } = {}
): Promise<'atomic' | 'replace'> {
  const overwrite = options.overwrite !== false
  const partExists = await remoteEntryExists(sftp, part)
  if (!partExists) throw new Error('上传收尾失败：远端临时文件不存在，可能已被清理')

  if (!overwrite) {
    if (await remoteEntryExists(sftp, target)) {
      throw new Error(`远端目标文件已存在，未覆盖：${target}`)
    }
    // 禁止覆盖时绝不使用会替换目标的 OpenSSH posix-rename。
    // 提交前再次检查后使用普通 rename，目标已出现则拒绝。
    await plainRename(sftp, part, target)
    return 'replace'
  }

  try {
    await posixRename(sftp, part, target)
    return 'atomic'
  } catch {
    /* 服务器不支持扩展，或目标存在导致失败 */
  }
  const destExists = await remoteEntryExists(sftp, target)
  if (!destExists) {
    await plainRename(sftp, part, target)
    return 'replace'
  }

  // 普通 rename 不能覆盖时，先把旧目标改名备份，再提交新文件；失败则回滚。
  // 这比“先 unlink 旧目标再 rename”安全：提交失败时旧版本仍可恢复。
  let backup = remoteBackupPathFor(target)
  if ((await remoteFileSize(sftp, backup)) !== null) {
    backup = `${backup}-${Date.now().toString(36)}`
  }
  try {
    await plainRename(sftp, target, backup)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`上传收尾失败：无法备份旧目标（${msg}），已保留完整暂存文件`)
  }
  try {
    await plainRename(sftp, part, target)
  } catch (err) {
    try {
      await plainRename(sftp, backup, target)
    } catch {
      /* 回滚失败时保留 backup，用户仍可手工恢复 */
    }
    throw err
  }
  await removeRemoteFile(sftp, backup)
  return 'replace'
}
