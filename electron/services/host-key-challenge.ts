import { randomUUID } from 'crypto'
import type { HostKeyChallenge, KnownHostEntry } from '../../src/types'
import { trustHost } from './known-hosts'
import { log } from './logger'

interface PendingChallenge extends HostKeyChallenge {
  publicKey: string
  waiters: Array<(ok: boolean) => void>
  timer: NodeJS.Timeout
}

const pending = new Map<string, PendingChallenge>()
/** host:port:keyType -> challengeId，用于同一主机的并发连接合并为一次确认 */
const byHostKey = new Map<string, string>()
let emitter: ((challenge: HostKeyChallenge) => void) | null = null

const DEFAULT_TTL_MS = 60_000

export function setHostKeyChallengeEmitter(fn: ((c: HostKeyChallenge) => void) | null): void {
  emitter = fn
}

function hostKeyOf(host: string, port: number, keyType: string): string {
  return `${host}\u0000${port}\u0000${keyType}`
}

function cleanup(id: string): PendingChallenge | undefined {
  const p = pending.get(id)
  if (!p) return undefined
  pending.delete(id)
  clearTimeout(p.timer)
  const hk = hostKeyOf(p.host, p.port, p.keyType)
  if (byHostKey.get(hk) === id) byHostKey.delete(hk)
  return p
}

function settle(p: PendingChallenge, ok: boolean): void {
  for (const w of p.waiters.splice(0)) {
    try {
      w(ok)
    } catch {
      /* ignore */
    }
  }
}

/**
 * 请求用户确认未知主机密钥。
 * - 同一 host/port/keyType 的并发连接共享同一个挑战，避免重复弹窗
 * - 超时、无渲染窗口、窗口销毁、拒绝都返回 false（fail-closed）
 */
export function requestHostKeyChallenge(params: {
  host: string
  port: number
  keyType: string
  fingerprint: string
  publicKey: string
  ttlMs?: number
}): Promise<boolean> {
  const { host, port, keyType, fingerprint, publicKey } = params
  const hk = hostKeyOf(host, port, keyType)
  const existingId = byHostKey.get(hk)
  if (existingId) {
    const existing = pending.get(existingId)
    if (existing) {
      // 同一次挑战期间出现了不同指纹 → 视为异常，拒绝
      if (existing.fingerprint !== fingerprint) return Promise.resolve(false)
      return new Promise<boolean>((resolve) => existing.waiters.push(resolve))
    }
  }
  if (!emitter) return Promise.resolve(false)

  const id = randomUUID()
  const ttlMs = Math.max(1000, params.ttlMs ?? DEFAULT_TTL_MS)
  const expiresAt = Date.now() + ttlMs
  const timer = setTimeout(() => {
    const p = cleanup(id)
    if (!p) return
    log('host key challenge timed out', host, port, keyType)
    settle(p, false)
  }, ttlMs)
  // 不阻止进程退出
  timer.unref?.()

  const pendingChallenge: PendingChallenge = {
    id,
    host,
    port,
    keyType,
    fingerprint,
    expiresAt,
    publicKey,
    waiters: [],
    timer
  }
  pending.set(id, pendingChallenge)
  byHostKey.set(hk, id)

  const promise = new Promise<boolean>((resolve) => pendingChallenge.waiters.push(resolve))
  try {
    emitter({ id, host, port, keyType, fingerprint, expiresAt })
  } catch (err) {
    const p = cleanup(id)
    if (p) settle(p, false)
  }
  return promise
}

/** 渲染层只能凭主进程签发的 challengeId 作出决定；不接受任意主机参数。 */
export function resolveHostKeyChallenge(challengeId: unknown, trust: unknown): boolean {
  if (typeof challengeId !== 'string' || !challengeId) return false
  const p = cleanup(challengeId)
  if (!p) return false
  if (Date.now() > p.expiresAt) {
    settle(p, false)
    return false
  }
  const accepted = trust === true
  if (accepted) {
    const entry: Omit<KnownHostEntry, 'addedAt'> = {
      host: p.host,
      port: p.port,
      keyType: p.keyType,
      fingerprint: p.fingerprint,
      publicKey: p.publicKey
    }
    try {
      trustHost(entry)
    } catch (err) {
      log('failed to persist trusted host', err)
      settle(p, false)
      return false
    }
  }
  settle(p, accepted)
  return accepted
}

/** 窗口销毁/应用退出时让所有等待中的挑战立即失败，避免连接悬挂。 */
export function cancelAllHostKeyChallenges(): void {
  for (const id of [...pending.keys()]) {
    const p = cleanup(id)
    if (p) settle(p, false)
  }
}
