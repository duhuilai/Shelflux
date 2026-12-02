/**
 * 断线自动重连（design-v1.1-ui §2.10 + 批次 2 任务卡第 7 项）：
 * 指数退避 1s 起步，上限 30s，最多 5 次；用户手动重连/关闭即取消。
 * 逻辑收敛在 ReconnectController，便于注入定时器做单元测试。
 */

export const RECONNECT_MAX_ATTEMPTS = 5

/** 第 n 次尝试（1 起）之前等待的毫秒数：1000, 2000, 4000, 8000, 16000（封顶 30000） */
export function reconnectDelayMs(attempt: number): number {
  const a = Math.max(1, Math.floor(Number.isFinite(attempt) ? attempt : 1))
  return Math.min(1000 * 2 ** (a - 1), 30_000)
}

export interface ReconnectControllerOptions {
  /** 每次尝试开始前通知 UI（attempt 从 1 起） */
  onTick: (attempt: number) => void
  /** 结束（成功 / 次数用尽 / 取消），携带终止原因 */
  onEnd: (reason: 'success' | 'exhausted' | 'cancelled') => void
  /**
   * 执行一次重连，返回是否成功。
   * 实现方在返回 false 前应已把 UI 置为失败态。
   */
  runAttempt: (attempt: number) => Promise<boolean>
  maxAttempts?: number
  /** 延迟函数（测试注入） */
  delayFn?: (attempt: number) => number
  /** 定时器注入（测试用假时钟） */
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (t: ReturnType<typeof setTimeout>) => void
}

export class ReconnectController {
  private active = false
  private attempt = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private running = false
  /** cancel() 发生在在途 attempt 期间：onEnd 延后由 attempt 落定时统一发 */
  private pendingEnd = false

  constructor(private opts: ReconnectControllerOptions) {}

  get isActive(): boolean {
    return this.active
  }

  get currentAttempt(): number {
    return this.attempt
  }

  /** 启动（若已在跑则忽略，不叠加循环） */
  start(): void {
    if (this.active) return
    this.active = true
    this.attempt = 1
    this.opts.onTick(this.attempt)
    this.schedule()
  }

  /** 取消：清定时器、置终态；在途 attempt 的结果会被忽略 */
  cancel(reason: 'cancelled' = 'cancelled'): void {
    if (!this.active && !this.timer) return
    this.active = false
    if (this.timer !== null) {
      this.clearTimerHandle(this.timer)
      this.timer = null
    }
    const wasRunning = this.running
    this.attempt = 0
    // 在途 attempt 结束时由其统一发 onEnd，避免双发；未在途则立刻发
    if (wasRunning) this.pendingEnd = true
    else this.opts.onEnd(reason)
  }

  /** 尝试成功后调用，终止循环 */
  succeed(): void {
    if (!this.active) return
    this.finish('success')
  }

  private finish(reason: 'success' | 'exhausted'): void {
    this.active = false
    if (this.timer !== null) {
      this.clearTimerHandle(this.timer)
      this.timer = null
    }
    this.attempt = 0
    this.pendingEnd = false
    this.opts.onEnd(reason)
  }

  private clearTimerHandle(t: ReturnType<typeof setTimeout>): void {
    if (this.opts.clearTimer) this.opts.clearTimer(t)
    else clearTimeout(t)
  }

  private schedule(): void {
    if (!this.active) return
    const delay = (this.opts.delayFn || reconnectDelayMs)(this.attempt)
    const fire = () => {
      this.timer = null
      void this.fire()
    }
    this.timer = this.opts.setTimer ? this.opts.setTimer(fire, delay) : setTimeout(fire, delay)
  }

  private async fire(): Promise<void> {
    if (!this.active) return
    this.running = true
    let ok = false
    try {
      ok = await this.opts.runAttempt(this.attempt)
    } catch {
      ok = false
    }
    this.running = false
    if (!this.active) {
      // 期间被 cancel：兑现 cancel() 延后发送 onEnd 的承诺（只发一次）
      if (this.pendingEnd) {
        this.pendingEnd = false
        this.opts.onEnd('cancelled')
      }
      return
    }
    if (ok) {
      this.finish('success')
      return
    }
    const max = this.opts.maxAttempts ?? RECONNECT_MAX_ATTEMPTS
    if (this.attempt >= max) {
      this.finish('exhausted')
      return
    }
    this.attempt += 1
    this.opts.onTick(this.attempt)
    this.schedule()
  }
}
