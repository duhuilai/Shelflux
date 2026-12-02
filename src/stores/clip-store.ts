import { create } from 'zustand'
import type { FileEntry, Server } from '@/types'

export type Side = 'local' | 'remote'

export interface AppClipboard {
  side: Side
  /** Source server when copying from remote */
  server?: Server
  items: FileEntry[]
}

interface ClipState {
  clip: AppClipboard | null
  setClip: (clip: AppClipboard | null) => void
  clear: () => void
}

/** Shared across all SFTP tabs — required for cross-connection paste */
export const useClipStore = create<ClipState>()((set) => ({
  clip: null,
  setClip: (clip) => set({ clip }),
  clear: () => set({ clip: null })
}))

export function getClip(): AppClipboard | null {
  return useClipStore.getState().clip
}
