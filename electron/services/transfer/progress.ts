/**
 * 多文件传输进度账本。
 *
 * 旧实现用共享的 doneCounter：文件开始时读取基准、结束时累加，并发下多个
 * 文件会拿到同一个基准，导致进度重复计算/跳变，再由 UI 的“只增不减”掩盖。
 * 这里改为：已完成字节（精确累加）+ 每个在途文件的已传字节（按 key 独立），
 * 进度 = 两者之和，天然单调且不会超过总量。
 */

export interface ProgressSink {
  (transferred: number, total: number, speed: number): void
}

export class TransferProgress {
  private completed = 0
  private inFlight = new Map<string, number>()
  private lastEmit = 0
  private lastBytes = 0
  private lastTime = Date.now()
  private speed = 0

  constructor(
    private readonly total: number,
    private readonly sink: ProgressSink
  ) {}

  /** 一个文件即将开始（offset 为续传起点） */
  begin(key: string, offset = 0): void {
    this.inFlight.set(key, Math.max(0, offset))
    this.emit(true)
  }

  /** 在途文件新增已确认字节 */
  advance(key: string, bytes: number): void {
    if (!this.inFlight.has(key)) this.inFlight.set(key, 0)
    this.inFlight.set(key, (this.inFlight.get(key) || 0) + Math.max(0, bytes))
    this.emit(false)
  }

  /** 单个文件成功完成：以文件总大小入账，消除读取/写入计数的细微差异 */
  complete(key: string, size: number): void {
    this.inFlight.delete(key)
    this.completed += Math.max(0, size)
    this.emit(true)
  }

  /** 单个文件失败/取消：不把半截字节计入完成量 */
  abort(key: string): void {
    this.inFlight.delete(key)
    this.emit(true)
  }

  get value(): number {
    let sum = this.completed
    for (const n of this.inFlight.values()) sum += n
    return Math.min(this.total > 0 ? this.total : sum, sum)
  }

  finish(): void {
    this.completed = this.total
    this.inFlight.clear()
    this.speed = 0
    this.sink(this.total, this.total, 0)
  }

  private emit(force: boolean): void {
    const now = Date.now()
    const value = this.value
    if (force || now - this.lastEmit >= 200) {
      const dt = Math.max(1, now - this.lastTime)
      this.speed = ((value - this.lastBytes) * 1000) / dt
      this.lastBytes = value
      this.lastTime = now
      this.lastEmit = now
      this.sink(value, this.total, Math.max(0, this.speed))
    }
  }
}
