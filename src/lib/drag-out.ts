/** 拖出到系统（Finder）的纯逻辑：越界判定、大小分流、临时落盘路径 */

/** 超过该大小的远端文件拖出前先确认（会先下载到本机临时目录） */
export const DND_AUTO_LIMIT_BYTES = 32 * 1024 * 1024

/** 一次拖出的最大文件数（与主进程 start_drag 校验一致） */
export const DND_MAX_FILES = 32

export interface DndSizeLike {
  name: string
  size: number
}

/** 指针是否已移出窗口（越出即视为「拖出到系统」意图） */
export function isOutsideWindow(x: number, y: number, w: number, h: number): boolean {
  return x < 0 || y < 0 || x > w || y > h
}

/** 按大小分流：小文件直接准备，大文件需用户确认 */
export function splitByAutoLimit<T extends DndSizeLike>(items: T[], limit = DND_AUTO_LIMIT_BYTES): { auto: T[]; needConfirm: T[] } {
  const auto: T[] = []
  const needConfirm: T[] = []
  for (const it of items) {
    if (it.size > limit) needConfirm.push(it)
    else auto.push(it)
  }
  return { auto, needConfirm }
}

/** 临时目录内的落盘路径：仅取文件名，去掉任何路径成分，避免越界写 */
export function dndLocalPath(tempDir: string, name: string): string {
  const base = name.split(/[/\\]/).filter(Boolean).pop() || 'file'
  const safe = base === '.' || base === '..' ? 'file' : base
  const dir = tempDir.replace(/\/+$/, '')
  return `${dir}/${safe}`
}
