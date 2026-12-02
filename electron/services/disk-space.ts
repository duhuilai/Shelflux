import { statfsSync } from 'fs'
import { shellQuote } from './shell-quote'
import { log } from './logger'
import type { Server } from '../../src/types'

/** df -k 输出解析：返回该行的可用字节数；解析失败返回 null（纯函数，供单测） */
export function parseDfK(stdout: string): number | null {
  const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean)
  // 取最后一行数据（跳过 "Filesystem ... Available" 表头）
  for (let i = lines.length - 1; i >= 0; i--) {
    const cols = lines[i].split(/\s+/)
    if (cols.length < 4) continue
    const free = Number(cols[3]) // Available 列，单位 1K-block
    if (!Number.isFinite(free) || free < 0) continue
    if (/^1K-blocks|Available$/i.test(cols[3])) continue
    return free * 1024
  }
  return null
}

/** 本地目录可用字节；失败返回 null（不阻断传输） */
export function localFreeBytes(dir: string): number | null {
  try {
    const s = statfsSync(dir)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

export function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = bytes
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

/** 空间不足错误文案；足够或无法判定时返回 null */
export function spaceInsufficientMessage(needBytes: number, freeBytes: number | null): string | null {
  if (freeBytes === null || !Number.isFinite(needBytes) || needBytes <= 0) return null
  // 预留 1MB 余量，避免"刚好写满"在最后一刻失败
  if (freeBytes >= needBytes + 1024 * 1024) return null
  return `空间不足：需要 ${formatBytesHuman(needBytes)}，剩余 ${formatBytesHuman(Math.max(0, freeBytes))}`
}

/** 下载预检：本地磁盘剩余空间。判不出来（statfs 失败）只警告不阻断 */
export function checkLocalSpace(dir: string, needBytes: number): void {
  const free = localFreeBytes(dir)
  const msg = spaceInsufficientMessage(needBytes, free)
  if (msg) throw new Error(msg)
}

/**
 * 上传预检：远端 `df -k <dir>`。
 * df 不可用（sftp-only 账号拒绝 exec、命令缺失、输出异常）→ 记录警告后放行，不阻断传输。
 */
export async function checkRemoteSpace(server: Server, dir: string, needBytes: number): Promise<void> {
  let out: string
  try {
    const { sshExec } = await import('./ssh-pool')
    const r = await sshExec(server, `df -k ${shellQuote(dir)}`, 15000)
    if (r.code !== 0) {
      log('remote df failed, skip precheck', dir, r.stderr || `exit ${r.code}`)
      return
    }
    out = r.stdout
  } catch (err) {
    log('remote df unavailable, skip precheck', dir, err instanceof Error ? err.message : String(err))
    return
  }
  const free = parseDfK(out)
  const msg = spaceInsufficientMessage(needBytes, free)
  if (msg) throw new Error(msg)
}
