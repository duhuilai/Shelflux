import { create } from 'zustand'
import type { HostKeyChallenge } from '@/types'

type ConfirmOptions = {
  title: string
  message: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

type PromptOptions = {
  title: string
  message?: string
  defaultValue?: string
  placeholder?: string
  confirmText?: string
  cancelText?: string
}

type OverwriteOptions = {
  title: string
  message: string
}

type PropertiesData = {
  name: string
  path: string
  kind: string
  size: number
  permissions?: number
  uid?: number
  gid?: number
  modified?: number
  linkTarget?: string
}

type DialogState = {
  confirm: (ConfirmOptions & { open: true }) | null
  prompt: (PromptOptions & { open: true }) | null
  overwrite: (OverwriteOptions & { open: true }) | null
  properties: (PropertiesData & { open: true }) | null
  hostKeyQueue: HostKeyChallenge[]
  openConfirm: (opts: ConfirmOptions) => Promise<boolean>
  openPrompt: (opts: PromptOptions) => Promise<string | null>
  openOverwrite: (opts: OverwriteOptions) => Promise<'overwrite' | 'rename' | 'skip'>
  openProperties: (data: PropertiesData) => void
  enqueueHostKeyChallenge: (challenge: HostKeyChallenge) => void
  closeConfirm: (result: boolean) => void
  closePrompt: (result: string | null) => void
  closeOverwrite: (result: 'overwrite' | 'rename' | 'skip') => void
  closeProperties: () => void
  dismissHostKeyChallenge: (id: string) => void
}

let confirmResolve: ((v: boolean) => void) | null = null
let promptResolve: ((v: string | null) => void) | null = null
let overwriteResolve: ((v: 'overwrite' | 'rename' | 'skip') => void) | null = null

export const useDialogStore = create<DialogState>()((set) => ({
  confirm: null,
  prompt: null,
  overwrite: null,
  properties: null,
  hostKeyQueue: [],
  openConfirm: (opts) =>
    new Promise((resolve) => {
      // 同类对话框再次打开时，先以"取消"了结上一个未决 Promise，避免调用方永久挂起
      confirmResolve?.(false)
      confirmResolve = resolve
      set({ confirm: { ...opts, open: true } })
    }),
  openPrompt: (opts) =>
    new Promise((resolve) => {
      promptResolve?.(null)
      promptResolve = resolve
      set({ prompt: { ...opts, open: true } })
    }),
  openOverwrite: (opts) =>
    new Promise((resolve) => {
      overwriteResolve?.('skip')
      overwriteResolve = resolve
      set({ overwrite: { ...opts, open: true } })
    }),
  openProperties: (data) => set({ properties: { ...data, open: true } }),
  enqueueHostKeyChallenge: (challenge) =>
    set((s) =>
      s.hostKeyQueue.some((c) => c.id === challenge.id)
        ? s
        : { hostKeyQueue: [...s.hostKeyQueue, challenge] }
    ),
  closeConfirm: (result) => {
    set({ confirm: null })
    confirmResolve?.(result)
    confirmResolve = null
  },
  closePrompt: (result) => {
    set({ prompt: null })
    promptResolve?.(result)
    promptResolve = null
  },
  closeOverwrite: (result) => {
    set({ overwrite: null })
    overwriteResolve?.(result)
    overwriteResolve = null
  },
  closeProperties: () => set({ properties: null }),
  dismissHostKeyChallenge: (id) =>
    set((s) => ({ hostKeyQueue: s.hostKeyQueue.filter((c) => c.id !== id) }))
}))

export const askConfirm = (opts: ConfirmOptions) => useDialogStore.getState().openConfirm(opts)
export const askPrompt = (opts: PromptOptions) => useDialogStore.getState().openPrompt(opts)
export const askOverwrite = (opts: OverwriteOptions) => useDialogStore.getState().openOverwrite(opts)
export const showProperties = (data: PropertiesData) => useDialogStore.getState().openProperties(data)

export function hasOpenDialog(): boolean {
  const s = useDialogStore.getState()
  return !!(s.confirm || s.prompt || s.overwrite || s.properties || s.hostKeyQueue.length)
}

export function formatPermissions(mode?: number): string {
  if (mode === undefined) return '—'
  const oct = (mode & 0o7777).toString(8).padStart(3, '0')
  const bits = ['r', 'w', 'x']
  let sym = ''
  for (let i = 0; i < 9; i++) {
    sym += mode & (1 << (8 - i)) ? bits[i % 3] : '-'
  }
  return `${oct} (${sym})`
}

export function formatTime(unix?: number): string {
  if (!unix) return '—'
  const d = new Date(unix * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
