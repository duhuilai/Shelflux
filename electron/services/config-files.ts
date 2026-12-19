import { randomBytes } from 'crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync
} from 'fs'

export const MAX_CONFIG_IMPORT_BYTES = 30 * 1024 * 1024

function isSymlinkError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as NodeJS.ErrnoException).code === 'ELOOP'
}

/** 读取导入配置：拒绝符号链接、目录、设备文件以及超过上限的文件。 */
export function readImportFileStrict(
  filePath: string,
  maxBytes = MAX_CONFIG_IMPORT_BYTES
): string {
  const before = lstatSync(filePath)
  if (before.isSymbolicLink()) throw new Error('拒绝导入符号链接文件，请选择普通 JSON 文件')
  if (!before.isFile()) throw new Error('只能导入普通 JSON 文件')
  if (before.size > maxBytes) throw new Error('导入文件过大（上限 30 MB）')

  let fd: number | null = null
  try {
    const noFollow = (constants as typeof constants & { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0
    fd = openSync(filePath, constants.O_RDONLY | noFollow)
    const opened = fstatSync(fd)
    if (!opened.isFile()) throw new Error('只能导入普通 JSON 文件')
    if (opened.size > maxBytes) throw new Error('导入文件过大（上限 30 MB）')
    const raw = readFileSync(fd)
    if (raw.length > maxBytes) throw new Error('导入文件过大（上限 30 MB）')
    return raw.toString('utf8')
  } catch (err) {
    if (isSymlinkError(err)) throw new Error('拒绝导入符号链接文件，请选择普通 JSON 文件')
    throw err
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

export interface AtomicReplaceOps {
  lstatSync: typeof lstatSync
  renameSync: typeof renameSync
  unlinkSync: typeof unlinkSync
  existsSync: typeof existsSync
}

const defaultReplaceOps: AtomicReplaceOps = {
  lstatSync,
  renameSync,
  unlinkSync,
  existsSync
}

/**
 * 覆盖导出目标：先将旧文件改为备份，再替换；任一步失败都恢复旧文件。
 * 备份文件位于同目录，确保 rename 不会跨卷。
 */
export function replaceFileAtomic(
  tmp: string,
  target: string,
  ops: AtomicReplaceOps = defaultReplaceOps
): void {
  if (!tmp || !target || tmp === target) throw new Error('无效导出目标')
  const backup = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.bak`
  let movedOld = false

  if (ops.existsSync(target)) {
    const st = ops.lstatSync(target)
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error('导出目标不是普通文件，已拒绝覆盖')
    }
    ops.renameSync(target, backup)
    movedOld = true
  }

  try {
    ops.renameSync(tmp, target)
  } catch (err) {
    if (movedOld) {
      try {
        ops.renameSync(backup, target)
      } catch {
        throw new Error(`导出替换失败，且未能恢复旧文件；原文件备份保留在 ${backup}`)
      }
    }
    throw err
  }

  if (movedOld) {
    try {
      ops.unlinkSync(backup)
    } catch {
      /* 新文件已就位，旧备份清理失败不阻断导出 */
    }
  }
}
