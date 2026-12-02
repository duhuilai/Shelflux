/**
 * 终端分屏 pane 树的纯操作（design-v1.1-ui §2.3）。
 *
 * 树形结构不可变更新：每个函数返回新树，便于放进 React state。
 * 尺寸守卫只作用于「新增分割」，已存在的分屏在窗口缩小时保持比例（降级策略）。
 */
import type { PaneLeaf, PaneNode, PaneSplit } from '@/types'

/** 分割线可见 1px，拖拽命中 4px */
export const PANE_DIVIDER = 4
export const MIN_PANE_W = 280
export const MIN_PANE_H = 160
/** 窗口宽小于此值不再允许新增分割 */
export const MIN_WINDOW_W = 900
export const RATIO_MIN = 0.1
export const RATIO_MAX = 0.9

export interface PaneRect {
  x: number
  y: number
  w: number
  h: number
}

export function makeLeaf(id: string): PaneLeaf {
  return { kind: 'leaf', id }
}

export function makeSplit(
  direction: PaneSplit['direction'],
  first: PaneNode,
  second: PaneNode,
  id: string,
  ratio = 0.5
): PaneSplit {
  return { kind: 'split', id, direction, ratio, children: [first, second] }
}

/** 视觉顺序的全部叶子 */
export function leavesOf(node: PaneNode): PaneLeaf[] {
  if (node.kind === 'leaf') return [node]
  return [...leavesOf(node.children[0]), ...leavesOf(node.children[1])]
}

export function paneCount(node: PaneNode): number {
  return leavesOf(node).length
}

export function findLeaf(node: PaneNode, paneId: string): PaneLeaf | null {
  if (node.kind === 'leaf') return node.id === paneId ? node : null
  return findLeaf(node.children[0], paneId) ?? findLeaf(node.children[1], paneId)
}

/** ⌘[ / ⌘] 切换焦点：叶子视觉顺序循环 */
export function nextLeafId(node: PaneNode, paneId: string, delta: number): string {
  const ids = leavesOf(node).map((l) => l.id)
  if (!ids.length) return paneId
  const i = ids.indexOf(paneId)
  if (i < 0) return ids[0]
  const step = delta >= 0 ? 1 : -1
  return ids[(i + step + ids.length) % ids.length]
}

/**
 * 在 paneId 处分割：该叶子一分为二，新 pane 落在后半侧。
 * 找不到 paneId 时返回原树。
 */
export function splitLeaf(
  node: PaneNode,
  paneId: string,
  direction: PaneSplit['direction'],
  newPaneId: string,
  newSplitId: string
): PaneNode {
  if (node.kind === 'leaf') {
    if (node.id !== paneId) return node
    return makeSplit(direction, node, makeLeaf(newPaneId), newSplitId)
  }
  const [a, b] = node.children
  const na = splitLeaf(a, paneId, direction, newPaneId, newSplitId)
  if (na !== a) return { ...node, children: [na, b] }
  const nb = splitLeaf(b, paneId, direction, newPaneId, newSplitId)
  if (nb !== b) return { ...node, children: [a, nb] }
  return node
}

/**
 * 关闭 pane：其父分割被兄弟子树替换（分割层数随之收缩）。
 * 唯一叶子返回 null，由调用方走「关闭页签」。
 * nextFocus 取兄弟子树的第一个叶子。
 */
export function removeLeaf(
  node: PaneNode,
  paneId: string
): { root: PaneNode | null; nextFocus: string | null } {
  if (node.kind === 'leaf') {
    return node.id === paneId ? { root: null, nextFocus: null } : { root: node, nextFocus: node.id }
  }
  const [a, b] = node.children
  const inA = hasLeaf(a, paneId)
  const target = inA ? a : b
  const sibling = inA ? b : a

  if (target.kind === 'leaf' && target.id === paneId) {
    return { root: sibling, nextFocus: leavesOf(sibling)[0]?.id ?? null }
  }

  const r = removeLeaf(target, paneId)
  if (!r.root) return { root: sibling, nextFocus: leavesOf(sibling)[0]?.id ?? null }
  return {
    root: { ...node, children: inA ? [r.root, b] : [a, r.root] },
    nextFocus: r.nextFocus
  }
}

function hasLeaf(node: PaneNode, paneId: string): boolean {
  return node.kind === 'leaf' ? node.id === paneId : hasLeaf(node.children[0], paneId) || hasLeaf(node.children[1], paneId)
}

/** 拖拽分割线：按 split 节点 id 更新比例，钳制到 0.1–0.9 */
export function setRatio(node: PaneNode, splitId: string, ratio: number): PaneNode {
  const clamped = Math.min(RATIO_MAX, Math.max(RATIO_MIN, Number.isFinite(ratio) ? ratio : 0.5))
  if (node.kind === 'leaf') return node
  if (node.id === splitId) return { ...node, ratio: clamped }
  const [a, b] = node.children
  const na = setRatio(a, splitId, clamped)
  if (na !== a) return { ...node, children: [na, b] }
  const nb = setRatio(b, splitId, clamped)
  if (nb !== b) return { ...node, children: [a, nb] }
  return node
}

/** 更新叶子上的每 pane 状态（外观覆盖等） */
export function patchLeaf(
  node: PaneNode,
  paneId: string,
  patch: Partial<Omit<PaneLeaf, 'kind' | 'id'>>
): PaneNode {
  if (node.kind === 'leaf') {
    return node.id === paneId ? { ...node, ...patch } : node
  }
  const [a, b] = node.children
  const na = patchLeaf(a, paneId, patch)
  if (na !== a) return { ...node, children: [na, b] }
  const nb = patchLeaf(b, paneId, patch)
  if (nb !== b) return { ...node, children: [a, nb] }
  return node
}

/** 各叶子的像素矩形（与布局同一套比例数学，用于最小尺寸守卫） */
export function rectsOf(node: PaneNode, w: number, h: number): Record<string, PaneRect> {
  const out: Record<string, PaneRect> = {}
  const visit = (n: PaneNode, x: number, y: number, cw: number, ch: number) => {
    if (n.kind === 'leaf') {
      out[n.id] = { x, y, w: cw, h: ch }
      return
    }
    if (n.direction === 'vertical') {
      const w1 = Math.max(0, cw * n.ratio - PANE_DIVIDER / 2)
      const w2 = Math.max(0, cw - w1 - PANE_DIVIDER)
      visit(n.children[0], x, y, w1, ch)
      visit(n.children[1], x + w1 + PANE_DIVIDER, y, w2, ch)
    } else {
      const h1 = Math.max(0, ch * n.ratio - PANE_DIVIDER / 2)
      const h2 = Math.max(0, ch - h1 - PANE_DIVIDER)
      visit(n.children[0], x, y, cw, h1)
      visit(n.children[1], x, y + h1 + PANE_DIVIDER, cw, h2)
    }
  }
  visit(node, 0, 0, w, h)
  return out
}

export interface SplitGeometry {
  /** 应用窗口宽（<900 时禁止新增分割） */
  winW: number
  /** 待分割 pane 的当前宽高 */
  paneW: number
  paneH: number
}

/** 分割后任一侧低于最小值、或窗口过小时不允许分割 */
export function canSplit(
  geom: SplitGeometry,
  direction: PaneSplit['direction']
): boolean {
  if (!Number.isFinite(geom.winW) || geom.winW < MIN_WINDOW_W) return false
  const { paneW, paneH } = geom
  if (!Number.isFinite(paneW) || !Number.isFinite(paneH)) return false
  if (direction === 'vertical') {
    return Math.floor(paneW / 2) - PANE_DIVIDER >= MIN_PANE_W && paneH >= MIN_PANE_H
  }
  return Math.floor(paneH / 2) - PANE_DIVIDER >= MIN_PANE_H && paneW >= MIN_PANE_W
}

/**
 * 拖拽分割线时的比例换算。
 * vertical 用横向坐标（x/width），horizontal 用纵向坐标（y/height）。
 */
export function ratioFromPointer(
  direction: PaneSplit['direction'],
  pointer: number,
  start: number,
  size: number
): number {
  if (!Number.isFinite(size) || size <= 0) return 0.5
  const r = (pointer - start) / size
  if (!Number.isFinite(r)) return 0.5
  return Math.min(RATIO_MAX, Math.max(RATIO_MIN, r))
}
