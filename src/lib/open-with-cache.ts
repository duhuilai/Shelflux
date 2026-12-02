import { api } from '@/lib/ipc'
import { normalizeExtKey } from '@/lib/path'
import type { OpenWithApp } from '@/types'

/**
 * 「打开方式」应用列表缓存。
 * 右键菜单必须同步构建，因此列表在目录加载后预热；查不到时菜单仍保留
 * 「其他程序…」与「始终使用…」，不会阻塞或报错。
 */
const cache = new Map<string, OpenWithApp[]>()
const inflight = new Map<string, Promise<OpenWithApp[]>>()
const listeners = new Set<() => void>()
/** 代次：invalidate 后旧探测结果不得回填缓存 */
const generation = new Map<string, number>()

function genOf(key: string): number {
  return generation.get(key) || 0
}

function notify(): void {
  for (const fn of listeners) fn()
}

/** 归一化为小写扩展名（含点）；无扩展名返回空串 */
export function extKeyOf(name: string): string {
  const cut = name.lastIndexOf('.')
  if (cut <= 0 || cut === name.length - 1) return ''
  return normalizeExtKey(name.slice(cut))
}

export function getCachedOpenWithApps(ext: string): OpenWithApp[] {
  return cache.get(normalizeExtKey(ext)) || []
}

export function hasCachedOpenWithApps(ext: string): boolean {
  return cache.has(normalizeExtKey(ext))
}

export function subscribeOpenWithApps(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function fetchApps(ext: string, force: boolean): Promise<OpenWithApp[]> {
  const key = normalizeExtKey(ext)
  const running = inflight.get(key)
  if (running && !force) return running
  const gen = genOf(key)
  const p = api
    .getOpenWithApps(key, force)
    .then((apps) => {
      // 期间被 invalidate 过：丢弃这次结果，避免覆盖掉更新的缓存
      if (gen !== genOf(key)) return cache.get(key) || []
      cache.set(key, Array.isArray(apps) ? apps : [])
      return cache.get(key)!
    })
    .catch(() => cache.get(key) || [])
    .finally(() => {
      if (inflight.get(key) === p) inflight.delete(key)
      notify()
    })
  inflight.set(key, p)
  return p
}

/** 后台预热；最多同时处理 8 个扩展名，避免一次拉起过多探测进程 */
export function primeOpenWithApps(exts: string[], force = false): void {
  const unique = [
    ...new Set(exts.map(normalizeExtKey).filter((e) => e.length > 1 && e.length <= 20))
  ]
  for (const ext of unique.slice(0, 8)) {
    if (!force && cache.has(ext)) continue
    void fetchApps(ext, force)
  }
}

export async function loadOpenWithApps(ext: string): Promise<OpenWithApp[]> {
  const key = normalizeExtKey(ext)
  const hit = cache.get(key)
  if (hit) return hit
  return fetchApps(key, false)
}

export function invalidateOpenWithApps(ext?: string): void {
  if (ext) {
    const key = normalizeExtKey(ext)
    cache.delete(key)
    inflight.delete(key)
    generation.set(key, genOf(key) + 1)
    return
  }
  for (const key of cache.keys()) generation.set(key, genOf(key) + 1)
  cache.clear()
  inflight.clear()
}

// 开发/测试环境调试入口：供截图 harness 清理缓存，生产构建不挂载
if (import.meta.env?.DEV) {
  ;(window as unknown as { __shelfluxOpenWith?: unknown }).__shelfluxOpenWith = {
    invalidate: invalidateOpenWithApps,
    prime: primeOpenWithApps,
    has: hasCachedOpenWithApps,
    peek: getCachedOpenWithApps
  }
}
