import type { Server, TransferItem } from '@/types'

/** 队列文件中的最小持久化形态：凭据不落盘，只存 serverId，恢复时由渲染端回填 */
export interface PersistedTransfer {
  id: string
  name: string
  direction: 'upload' | 'download' | 'delete' | 'copy'
  transferred: number
  total: number
  status: 'running' | 'paused' | 'queued' | 'error'
  canResume: boolean
  sourcePath: string
  destPath: string
  serverId: string
  preserveMtime: boolean
  /** 失败原因（仅 error 条目；用于重启后仍能看到原因） */
  message?: string
}

const DIRECTIONS = new Set(['upload', 'download', 'delete', 'copy'])
const STATUSES = new Set(['running', 'paused', 'queued', 'error'])

/** 需要持久化的未完成任务：running/paused/queued 全部，加上可续传的 error */
export function unfinishedTransfers(items: TransferItem[]): PersistedTransfer[] {
  const out: PersistedTransfer[] = []
  for (const t of items) {
    const keep =
      t.status === 'running' || t.status === 'paused' || t.status === 'queued' || (t.status === 'error' && t.canResume === true)
    if (!keep) continue
    if (!DIRECTIONS.has(t.direction)) continue
    out.push({
      id: t.id,
      name: t.name,
      direction: t.direction as PersistedTransfer['direction'],
      transferred: Number.isFinite(t.transferred) && t.transferred > 0 ? Math.floor(t.transferred) : 0,
      total: Number.isFinite(t.total) && t.total > 0 ? Math.floor(t.total) : 0,
      status: t.status as PersistedTransfer['status'],
      canResume: t.direction !== 'delete',
      sourcePath: t.sourcePath || '',
      destPath: t.destPath || '',
      serverId: t.server?.id || '',
      preserveMtime: t.preserveMtime !== false,
      message: t.status === 'error' && t.message ? String(t.message).slice(0, 300) : undefined
    })
  }
  return out
}

function asStr(v: unknown, max = 1024): string {
  return typeof v === 'string' ? v.slice(0, max) : ''
}

/**
 * 把队列文件内容合并为可展示的 TransferItem：
 * - running/queued 退出后进程已死，一律转成 paused（可"全部恢复"续传）
 * - error 仅保留 canResume 项
 * - 服务器按 serverId 从渲染端存储回填；回填失败 → error 行（不可续传），不静默丢弃
 * - 与现有队列 id 重复的条目跳过（幂等）
 */
export function mergeRestoredQueue(
  existingIds: Set<string>,
  persisted: unknown,
  serverById: (id: string) => Server | undefined
): TransferItem[] {
  if (!Array.isArray(persisted)) return []
  const out: TransferItem[] = []
  // 同一路径的重复恢复项（旧版本多次重试留下的）只保留进度最远的一条
  const seen = new Map<string, number>()
  for (const raw of persisted) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as Record<string, unknown>
    const id = asStr(p.id, 64)
    const name = asStr(p.name, 512)
    const direction = asStr(p.direction, 16)
    if (!id || !name || existingIds.has(id) || !DIRECTIONS.has(direction)) continue
    const status = STATUSES.has(asStr(p.status, 16)) ? (p.status as string) : 'paused'
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)
    const serverId = asStr(p.serverId, 64)
    const server = direction === 'delete' ? undefined : serverById(serverId)
    if (direction !== 'delete' && !server && serverId) {
      out.push({
        id,
        name,
        direction: direction as TransferItem['direction'],
        transferred: num(p.transferred),
        total: num(p.total),
        speed: 0,
        status: 'error',
        canResume: false,
        message: '找不到原服务器，无法续传',
        sourcePath: asStr(p.sourcePath),
        destPath: asStr(p.destPath)
      })
      continue
    }
    const isError = status === 'error'
    const sig = `${direction}\u0000${asStr(p.sourcePath)}\u0000${asStr(p.destPath)}\u0000${serverId}`
    const dupIdx = seen.get(sig)
    if (dupIdx !== undefined) {
      if (num(p.transferred) <= out[dupIdx].transferred) continue
      out.splice(dupIdx, 1)
    }
    seen.set(sig, out.length)
    out.push({
      id,
      name,
      direction: direction as TransferItem['direction'],
      transferred: num(p.transferred),
      total: num(p.total),
      speed: 0,
      status: isError ? 'error' : 'paused',
      canResume: isError ? p.canResume === true : direction !== 'delete',
      message: isError ? asStr(p.message, 300) || '上次退出前失败' : undefined,
      sourcePath: asStr(p.sourcePath) || undefined,
      destPath: asStr(p.destPath) || undefined,
      server,
      preserveMtime: p.preserveMtime !== false
    })
  }
  return out
}

/**
 * 从队列 UI 移除条目时是否需要先通知主进程取消（审查 #59）。
 * - paused/queued：主进程可能仍有挂起的流/闸门表项（真暂停是块边界 await，
 *   只能被 transfer_resume 或 cancel_transfer 唤醒）。条目从 UI 消失后
 *   用户再无句柄 → 必须先 cancelTransfer 再 remove，否则永久挂起。
 * - running：UI 不提供移除入口。
 * - done/error：主进程任务已结束，只删 store 即可。
 */
export function removalNeedsCancel(status: string): boolean {
  return status === 'paused' || status === 'queued'
}

/**
 * clearRestored（恢复横幅「清空」）是否需要通知主进程（审查 #88，与 #59 同病因）。
 * 纯重启幽灵条目（只存在于 restoredIdsRef）主进程并无任务，可跳过 cancel；
 * 本会话内真暂停/排队的条目必须先 cancelTransfer，否则闸门永久挂起。
 */
export function clearShouldNotifyMain(status: string, isRestoredGhost: boolean): boolean {
  return !isRestoredGhost && removalNeedsCancel(status)
}
