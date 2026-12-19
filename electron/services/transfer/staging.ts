/**
 * 传输暂存与原子提交（本机侧）：
 * - 下载先写同目录隐藏临时文件，校验通过后再替换目标
 * - 临时文件旁保存来源身份（远端大小/修改时间），来源变化时重新开始而不是拼接
 * - 断点续传前后各比对一段尾部字节，避免“大小碰巧一致”的静默损坏
 */

import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { basename, dirname } from 'path'

export interface PartMeta {
  v: 1
  direction: 'download' | 'upload'
  /** 来源身份：下载=远端文件，上传=本地源文件 */
  sourceSize: number
  sourceMtimeMs: number
  remotePath?: string
  createdAt: number
}

const PART_SUFFIX = '.shelflux-part'
const BACKUP_SUFFIX = '.shelflux-bak'

/** 与目标同目录的隐藏临时文件；同一目标永远对应同一路径，便于重启后续传 */
export function partPathFor(target: string): string {
  return `${dirname(target)}/.${basename(target)}${PART_SUFFIX}`
}

export function metaPathFor(part: string): string {
  return `${part}.json`
}

/**
 * 本应用自己产生的内部文件（暂存、暂存元数据、覆盖时的旧版本备份）。
 * 它们不属于用户数据：目录遍历不能同步出去，文件列表也不应展示，
 * 否则用户可能把半截文件当正式文件复制/删除，或把备份同步回另一端。
 */
export function isShelfluxArtifact(name: string): boolean {
  const base = name.replace(/\/+$/, '')
  if (base.endsWith(PART_SUFFIX) || base.endsWith(`${PART_SUFFIX}.json`)) return true
  // 备份名：.<name>.shelflux-bak，重名时追加 -<时间戳36进制>
  const at = base.lastIndexOf(BACKUP_SUFFIX)
  if (at < 0) return false
  return /^(-[0-9a-z]+)?$/.test(base.slice(at + BACKUP_SUFFIX.length))
}

/** @deprecated 使用 isShelfluxArtifact；保留旧名避免外部引用断裂 */
export function isShelfluxPart(name: string): boolean {
  return isShelfluxArtifact(name)
}

export function readPartMeta(part: string): PartMeta | null {
  try {
    const raw = readFileSync(metaPathFor(part), 'utf8')
    const parsed = JSON.parse(raw) as PartMeta
    if (!parsed || parsed.v !== 1) return null
    if (!Number.isFinite(parsed.sourceSize) || !Number.isFinite(parsed.sourceMtimeMs)) return null
    return parsed
  } catch {
    return null
  }
}

export function writePartMeta(part: string, meta: PartMeta): void {
  try {
    const file = metaPathFor(part)
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(meta), { mode: 0o600 })
    renameSync(tmp, file)
  } catch {
    // 元数据只是优化：失败时退化为“从头下载”，结果仍然正确
  }
}

export function discardPart(part: string): void {
  for (const f of [part, metaPathFor(part)]) {
    try {
      rmSync(f, { force: true })
    } catch {
      /* ignore */
    }
  }
}

export function partSize(part: string): number {
  try {
    return statSync(part).size
  } catch {
    return 0
  }
}

/** 比较本地已落盘临时文件在 [pos-len, pos) 区间与远端尾部是否一致 */
export async function localTailMatches(
  part: string,
  expectedTail: Buffer,
  position: number
): Promise<boolean> {
  const len = expectedTail.length
  if (len === 0) return true
  const start = position - len
  if (start < 0) return false
  let fd: number | null = null
  try {
    fd = openSync(part, 'r')
    const buf = Buffer.alloc(len)
    const n = readSync(fd, buf, 0, len, start)
    return n === len && buf.equals(expectedTail)
  } catch {
    return false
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
 * 原子提交：临时文件 → 目标。
 * Windows 上 rename 不能覆盖已存在文件，因此先备份旧目标；任一步失败都回滚，
 * 保证“覆盖过程中旧文件要么完整、要么仍是旧版本”，不会出现空文件窗口。
 */
export function commitLocalPart(part: string, target: string, overwrite = true): void {
  mkdirSync(dirname(target), { recursive: true })
  if (!overwrite) {
    // 禁止覆盖时不能先检查再 rename：检查和改名之间会留下竞态窗口。
    // 同目录硬链接由文件系统原子拒绝 EEXIST；文件系统不支持硬链接时，
    // 退回到带 COPYFILE_EXCL 的排他复制，仍不会碰已有目标。
    try {
      linkSync(part, target)
      try { unlinkSync(part) } catch { /* 临时文件清理失败不影响已提交目标 */ }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'EEXIST') throw new Error(`目标文件已存在，未覆盖：${target}`)
      try {
        copyFileSync(part, target, fsConstants.COPYFILE_EXCL)
        try { unlinkSync(part) } catch { /* ignore */ }
      } catch (copyErr) {
        if ((copyErr as NodeJS.ErrnoException)?.code === 'EEXIST') {
          throw new Error(`目标文件已存在，未覆盖：${target}`)
        }
        throw copyErr
      }
    } finally {
      try { unlinkSync(metaPathFor(part)) } catch { /* ignore */ }
    }
    return
  }
  // POSIX 上 rename 覆盖已存在文件是原子的：直接替换，任何时刻目标都存在
  // 一个完整版本。Windows 的 rename 不能可靠覆盖，才走“备份→替换→清理”。
  if (process.platform !== 'win32') {
    try {
      renameSync(part, target)
    } finally {
      try {
        unlinkSync(metaPathFor(part))
      } catch {
        /* ignore */
      }
    }
    return
  }
  const backup = `${target}.shelflux-bak`
  let backedUp = false
  try {
    if (existsSync(target)) {
      try {
        unlinkSync(backup)
      } catch {
        /* 无旧备份 */
      }
      renameSync(target, backup)
      backedUp = true
    }
    renameSync(part, target)
    if (backedUp) {
      try {
        unlinkSync(backup)
      } catch {
        /* ignore */
      }
    }
  } catch (err) {
    if (backedUp) {
      try {
        renameSync(backup, target)
      } catch {
        /* 回滚失败时保留 backup，用户仍可手工恢复 */
      }
    }
    throw err
  } finally {
    try {
      unlinkSync(metaPathFor(part))
    } catch {
      /* ignore */
    }
  }
}

/** 目标路径是否已有同名暂存文件（用于 UI 提示） */
export function hasPendingPart(target: string): boolean {
  const part = partPathFor(target)
  return existsSync(part) && partSize(part) > 0
}
