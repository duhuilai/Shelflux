import { create } from 'zustand'
import type { TransferItem } from '@/types'

interface TransferState {
  transfers: TransferItem[]
  collapsed: boolean
  /** 本次启动从磁盘恢复的条目 id（用于恢复横幅；全局单一来源） */
  restoredIds: string[]
  setRestoredIds: (ids: string[]) => void
  clearRestoredIds: () => void
  consumeRestoredId: (id: string) => void
  setCollapsed: (v: boolean) => void
  upsert: (item: TransferItem) => void
  update: (id: string, partial: Partial<TransferItem>) => void
  remove: (id: string) => void
  clearFinished: () => void
}

export const useTransferStore = create<TransferState>()((set) => ({
  transfers: [],
  collapsed: false,
  restoredIds: [],
  setRestoredIds: (ids) => set({ restoredIds: ids }),
  clearRestoredIds: () => set({ restoredIds: [] }),
  consumeRestoredId: (id) => set((s) => ({ restoredIds: s.restoredIds.filter((x) => x !== id) })),
  setCollapsed: (v) => set({ collapsed: v }),
  upsert: (item) =>
    set((s) => {
      const i = s.transfers.findIndex((t) => t.id === item.id)
      if (i >= 0) {
        const next = [...s.transfers]
        next[i] = { ...next[i], ...item }
        return { transfers: next, collapsed: false }
      }
      // Auto-expand queue when new work starts
      return { transfers: [...s.transfers, item], collapsed: false }
    }),
  update: (id, partial) =>
    set((s) => ({
      transfers: s.transfers.map((t) => (t.id === id ? { ...t, ...partial } : t))
    })),
  remove: (id) => set((s) => ({ transfers: s.transfers.filter((t) => t.id !== id) })),
  clearFinished: () =>
    set((s) => ({
      transfers: s.transfers.filter(
        (t) => t.status === 'running' || t.status === 'error' || t.status === 'paused' || t.status === 'queued'
      )
    }))
}))

export function aggregateProgress(items: TransferItem[]): number {
  if (!items.length) return 0
  let sum = 0
  for (const t of items) {
    if (t.status === 'done') sum += 1
    else if (t.total > 0) sum += Math.min(1, t.transferred / t.total)
    else sum += 0
  }
  return sum / items.length
}

export function formatBytes(n: number): string {
  if (!n || n < 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}
