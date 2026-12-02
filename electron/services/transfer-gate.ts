/**
 * 传输暂停门 + 全局限速令牌桶（主进程）。
 * 按 taskId 维护暂停状态；暂停是"闸门"而不是"中断"——字节流在块边界被扣住，
 * 已传输字节与续传权威偏移逻辑不受影响；withStreamRetry 重试后闸门状态保持。
 * 取消（cancel）与暂停（pause）语义分离：取消仍走 isCancelled → TRANSFER_CANCELLED 销毁路径，
 * 但取消时必须唤醒暂停等待者，否则暂停中的任务收不到取消。
 */

type Waiter = () => void

const pausedTasks = new Map<string, Set<Waiter>>()

export function pauseTask(taskId: string): void {
  if (!pausedTasks.has(taskId)) pausedTasks.set(taskId, new Set())
}

export function resumeTask(taskId: string): void {
  const waiters = pausedTasks.get(taskId)
  if (!waiters) return
  pausedTasks.delete(taskId)
  for (const w of [...waiters]) w()
}

export function isTaskPaused(taskId: string): boolean {
  return pausedTasks.has(taskId)
}

/** 任务终态（done/error/cancelled）后释放闸门状态，防止 Map 泄漏 */
export function releaseTask(taskId: string): void {
  resumeTask(taskId)
}

/**
 * 暂停则等待，直到恢复或 isAborted() 为真（如任务被取消）。
 * 返回后调用方必须再次自行检查 abort 条件。
 */
export async function waitWhilePaused(taskId: string, isAborted: () => boolean = () => false): Promise<void> {
  while (pausedTasks.has(taskId) && !isAborted()) {
    await new Promise<void>((resolve) => {
      let set = pausedTasks.get(taskId)
      if (!set) {
        set = new Set()
        pausedTasks.set(taskId, set)
      }
      set.add(resolve)
    })
  }
}

/* ------------------------- 全局限速令牌桶 ------------------------- */

export interface BucketClock {
  now(): number
  sleep(ms: number): Promise<void>
}

const realClock: BucketClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms))
}

/** 突发容量下限：保证任何常见块大小（≤64KB）最终能整体取到令牌 */
const MIN_CAPACITY = 64 * 1024

export class TokenBucket {
  private ratePerSec = 0
  private capacity = 0
  private tokens = 0
  private last = 0

  constructor(private readonly clock: BucketClock = realClock) {}

  /** KB/s；0 或非有限值 = 不限速 */
  setLimitKBs(kbs: number): void {
    const n = Number.isFinite(kbs) ? Math.max(0, Math.floor(kbs)) : 0
    this.ratePerSec = n * 1024
    this.capacity = Math.max(n * 1024, MIN_CAPACITY)
    this.tokens = 0
    this.last = this.clock.now()
  }

  get enabled(): boolean {
    return this.ratePerSec > 0
  }

  /** 当前速率（字节/秒），0=不限速；供状态展示与测试 */
  get rate(): number {
    return this.ratePerSec
  }

  /** 取 n 字节令牌；不足则等待补充后重试。限速关闭时立即返回 */
  async acquire(n: number): Promise<void> {
    if (!this.ratePerSec) return
    for (;;) {
      this.refill()
      if (this.tokens >= n) {
        this.tokens -= n
        return
      }
      const deficit = n - this.tokens
      const ms = Math.max(1, Math.min(500, Math.ceil((deficit / this.ratePerSec) * 1000)))
      await this.clock.sleep(ms)
    }
  }

  /** 尝试立即取 n 字节令牌（不等待）；成功返回 true。供测试与快速路径 */
  tryAcquire(n: number): boolean {
    if (!this.ratePerSec) return true
    this.refill()
    if (this.tokens >= n) {
      this.tokens -= n
      return true
    }
    return false
  }

  private refill(): void {
    const now = this.clock.now()
    const dt = (now - this.last) / 1000
    if (dt <= 0) return
    this.last = now
    this.tokens = Math.min(this.capacity, this.tokens + dt * this.ratePerSec)
  }
}

/** 全局唯一限速桶：所有上传/下载流共享 */
export const globalBucket = new TokenBucket()

export function setSpeedLimitKBs(kbs: number): void {
  globalBucket.setLimitKBs(kbs)
}
