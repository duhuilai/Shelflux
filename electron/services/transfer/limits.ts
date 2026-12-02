/**
 * 传输并发闸门（主进程全局）。
 *
 * 历史问题：UI 按 concurrency 批量启动顶层任务，目录任务内部又按同一个
 * concurrency 并发子文件，最终同时打开的文件数是 concurrency²。
 * 这里用进程级信号量兜底：无论上层怎么嵌套，真正跑流的文件数不会超过
 * 用户设置的上限。
 */

type Waiter = () => void

export class Semaphore {
  private active = 0
  private waiters: Waiter[] = []
  private capacity: number

  constructor(capacity = 3) {
    this.capacity = normalize(capacity)
  }

  /** 用户修改并发设置时调用；缩小容量只影响后续获取，不打断进行中的文件 */
  setCapacity(n: number): void {
    this.capacity = normalize(n)
    this.drain()
  }

  get limit(): number {
    return this.capacity
  }

  get running(): number {
    return this.active
  }

  get waiting(): number {
    return this.waiters.length
  }

  async acquire(): Promise<() => void> {
    if (this.active < this.capacity) {
      this.active++
      return this.makeRelease()
    }
    return new Promise<() => void>((resolve) => {
      this.waiters.push(() => {
        this.active++
        resolve(this.makeRelease())
      })
    })
  }

  /** 测试与诊断用：清空等待队列（不会中断正在运行的任务） */
  reset(): void {
    this.active = 0
    this.waiters = []
  }

  private makeRelease(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      this.active = Math.max(0, this.active - 1)
      this.drain()
    }
  }

  private drain(): void {
    while (this.active < this.capacity && this.waiters.length > 0) {
      const next = this.waiters.shift()
      if (next) next()
    }
  }
}

function normalize(n: number): number {
  if (!Number.isFinite(n)) return 3
  return Math.max(1, Math.min(10, Math.floor(n)))
}

/** 全局文件级并发（下载/上传共用，避免双向同时跑时再翻倍） */
export const fileSlots = new Semaphore(3)

/** 每次发起传输时同步用户设置，保证“设置值”就是全局上限 */
export function configureFileConcurrency(n: number): void {
  fileSlots.setCapacity(n)
}

/**
 * 目标路径串行锁。
 *
 * 暂存文件按目标路径固定命名（重启后才能续传），所以同一目标不能有两个
 * 任务同时写：否则两个 writer 会交叉覆盖 `.shelflux-part`，最终大小可能
 * 仍然“正确”，内容却已被混写。目录任务与用户重复点击都可能触发这种并发。
 */
export class KeyedLock {
  private tails = new Map<string, Promise<void>>()

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = prev.catch(() => {}).then(() => gate)
    this.tails.set(key, tail)
    await prev.catch(() => {})
    try {
      return await fn()
    } finally {
      release()
      if (this.tails.get(key) === tail) this.tails.delete(key)
    }
  }

  get size(): number {
    return this.tails.size
  }
}

export const targetLocks = new KeyedLock()
