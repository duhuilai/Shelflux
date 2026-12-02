import { create } from 'zustand'
import type { ReactNode } from 'react'

export interface ContextMenuItem {
  label?: string
  icon?: string
  action?: () => void
  onClick?: () => void
  danger?: boolean
  divider?: boolean
  disabled?: boolean
  /** 悬停提示（八态规范：disabled 必须说明原因） */
  title?: string
  /** 选中态（如当前默认打开方式） */
  checked?: boolean
  /** 右侧灰色说明（如「默认」「系统建议」） */
  hint?: string
  submenu?: ContextMenuItem[]
  /** Custom row content (e.g. color dot picker); children handle their own clicks */
  content?: ReactNode
}

interface ContextMenuState {
  open: boolean
  x: number
  y: number
  items: ContextMenuItem[]
  show: (x: number, y: number, items: ContextMenuItem[]) => void
  hide: () => void
}

export const useContextMenuStore = create<ContextMenuState>()((set) => ({
  open: false,
  x: 0,
  y: 0,
  items: [],
  show: (x, y, items) => {
    const menuW = 180
    const estH = items.length * 32 + 16
    const nx = Math.min(x, window.innerWidth - menuW - 8)
    const ny = Math.min(y, window.innerHeight - estH - 8)
    set({ open: true, x: Math.max(8, nx), y: Math.max(8, ny), items })
  },
  hide: () => set({ open: false, items: [] })
}))

export function showContextMenu(e: { clientX: number; clientY: number; preventDefault(): void }, items: ContextMenuItem[]) {
  e.preventDefault()
  useContextMenuStore.getState().show(e.clientX, e.clientY, items)
}

/** Dispatch event-based menu for cases where store is enough — alias */
export const openContextMenu = showContextMenu
