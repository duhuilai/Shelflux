export const GRID_CELL = 96
export const GRID_GAP = 8
export const GRID_PAD = 12
export const GRID_ROW_H = 112

/** 网格列数：按容器宽度计算（纯函数，供单测） */
export function gridCols(width: number, cell = GRID_CELL, gap = GRID_GAP, pad = GRID_PAD): number {
  if (!Number.isFinite(width) || width <= 0) return 1
  return Math.max(1, Math.floor((width - 2 * pad + gap) / (cell + gap)))
}

/** 将条目按列数分块成网格行（纯函数，供单测；选择/键盘映射按行索引还原） */
export function chunkRows<T>(items: T[], cols: number): T[][] {
  const c = Math.max(1, Math.floor(cols))
  const out: T[][] = []
  for (let i = 0; i < items.length; i += c) out.push(items.slice(i, i + c))
  if (!out.length) out.push([])
  return out
}

/** 网格行内某 cell 的条目索引（行号 * 列数 + 列号；越界返回 -1） */
export function gridIndex(rowIndex: number, colIndex: number, cols: number): number {
  const i = rowIndex * cols + colIndex
  return i >= 0 ? i : -1
}
