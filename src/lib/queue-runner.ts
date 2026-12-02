/**
 * 传输队列调度器（渲染端）。
 *
 * 历史问题：整批传输被 `for (…; i += concurrency) await Promise.all(batch)` 包住，
 * 只有进入批次的任务才会写进队列。选择 50 项、并发 3 时，队列里只看得到 3 条，
 * 其余 47 条既不可见也无法取消，用户无法判断整批还剩多少。
 *
 * 现在改成「先全量入队，再按并发拉取」：队列即真相，调度器只负责决定下一条
 * 什么时候启动。取消/移除排队项 → 永远不启动；暂停排队项 → 原位等待，期间
 * 其它 worker 继续消费后面的任务。
 */

export type QueueItemState =
  | 'queued'
  | 'paused'
  | 'running'
  | 'done'
  | 'error'
  | 'cancelled'

export interface RunQueueOptions {
  /** 1–10；超出范围会夹紧，非数字按 3 */
  concurrency: number
  /** 当前条目状态；null = 已被用户从队列移除 */
  stateOf: (id: string) => QueueItemState | null
  /** 启动条目；抛错只影响该条，不中断整批 */
  start: (id: string) => Promise<void>
  /** 暂停等待的轮询间隔，默认 150ms（测试可注入更小值） */
  pollMs?: number
  /** 睡眠实现，测试可注入零延迟版本 */
  sleep?: (ms: number) => Promise<void>
  /** 每条结束后的回调（含失败），供诊断与测试断言 */
  onSettled?: (id: string, error?: unknown) => void
}

export const QUEUE_MIN_CONCURRENCY = 1
export const QUEUE_MAX_CONCURRENCY = 10

export function clampConcurrency(n: number): number {
  // 非数字（未配置）回落 3；显式填 0/负数按 1 处理，避免"设了个 0 却跑了 3 个"
  const v = Number.isFinite(n) ? Math.floor(n) : 3
  return Math.max(QUEUE_MIN_CONCURRENCY, Math.min(QUEUE_MAX_CONCURRENCY, v))
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * 按 FIFO 顺序启动 ids，最多同时运行 concurrency 条。
 * - 已被移除（stateOf === null）或已取消的条目直接跳过；
 * - paused 的条目让出位置等待恢复，恢复后仍在原顺序上；
 * - start 失败只记录，不阻断后续条目。
 */
export async function runTransferQueue(ids: string[], opts: RunQueueOptions): Promise<void> {
  if (!ids.length) return
  const concurrency = clampConcurrency(opts.concurrency)
  const sleep = opts.sleep || defaultSleep
  const pollMs = Math.max(10, opts.pollMs ?? 150)
  /** 未启动的条目，保持入队顺序；暂停项留在原位，恢复后仍按原顺序优先 */
  const pending = [...ids]

  const worker = async () => {
    for (;;) {
      // 从队首找第一条可启动的：已取消/已移除的顺手丢掉，
      // 暂停的跳过但不丢——这样暂停一条不会把整批卡住。
      let pick = -1
      for (let i = 0; i < pending.length; i++) {
        const st = opts.stateOf(pending[i])
        if (st === null || st === 'cancelled') {
          const [gone] = pending.splice(i, 1)
          opts.onSettled?.(gone)
          i--
          continue
        }
        if (st === 'paused') continue
        pick = i
        break
      }
      if (pick < 0) {
        if (!pending.length) return
        // 剩下的全是暂停项：等其中一条恢复（暂停只在渲染端等待，
        // 主进程还没收到任务，连接上不会有任何请求）
        await sleep(pollMs)
        continue
      }
      const [id] = pending.splice(pick, 1)
      try {
        await opts.start(id)
        opts.onSettled?.(id)
      } catch (err) {
        opts.onSettled?.(id, err)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker))
}
