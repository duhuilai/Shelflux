import { create } from 'zustand'

export type ToastLevel = 'success' | 'error' | 'warn' | 'info'

export interface ToastItem {
  id: string
  level: ToastLevel
  title: string
  detail?: string
}

interface ToastState {
  items: ToastItem[]
  push: (level: ToastLevel, title: string, detail?: string) => void
  dismiss: (id: string) => void
}

export const useToastStore = create<ToastState>()((set) => ({
  items: [],
  push: (level, title, detail) => {
    const id = crypto.randomUUID()
    // 最多保留 4 条：连续传输/移动时提示不应无限堆叠并遮挡文件列表
    set((s) => ({ items: [...s.items, { id, level, title, detail }].slice(-4) }))
    setTimeout(() => {
      set((s) => ({ items: s.items.filter((t) => t.id !== id) }))
    }, 4000)
  },
  dismiss: (id) => set((s) => ({ items: s.items.filter((t) => t.id !== id) }))
}))

export const toast = {
  success: (title: string, detail?: string) => useToastStore.getState().push('success', title, detail),
  error: (title: string, detail?: string) => useToastStore.getState().push('error', title, detail),
  warn: (title: string, detail?: string) => useToastStore.getState().push('warn', title, detail),
  info: (title: string, detail?: string) => useToastStore.getState().push('info', title, detail)
}

export function truncate(s: string, n = 40): string {
  return s.length > n ? s.slice(0, n) + '…' : s
}
