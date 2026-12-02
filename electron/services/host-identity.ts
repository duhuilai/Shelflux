import type { KnownHostEntry } from '../../src/types'

export interface HostIdentity {
  host: string
  port: number
  username?: string
}

export interface PresentedKey {
  keyType: string
  fingerprint: string
}

export type HostKeyDecision =
  | { action: 'accept' }
  | { action: 'store' }
  | { action: 'upgrade'; entry: KnownHostEntry }
  | { action: 'reject'; stored: KnownHostEntry | null }

/**
 * 主机密钥判定（纯函数）。
 *
 * 不同服务器可能共用同一 IP（NAT/网关/重装），因此指纹按 host+port+username 独立记录：
 * - 本身份已有同密钥类型但指纹不同 → reject（可能是中间人或服务器换 key）
 * - 本身份没有该密钥类型 → store（服务器新增了另一种 host key 类型，TOFU 追加）
 * - 无本身份记录时回退旧版「不区分账号」记录：指纹一致 → upgrade（补上账号），
 *   同类型不一致 → reject（需用户手动删除旧记录），无同类型 → store
 */
export function decideHostKey(
  entries: KnownHostEntry[],
  id: HostIdentity,
  presented: PresentedKey
): HostKeyDecision {
  const username = id.username?.trim() || undefined
  const sameHost = entries.filter((e) => e.host === id.host && e.port === id.port)
  const exact = sameHost.filter((e) =>
    username === undefined ? e.username === undefined : e.username === username
  )

  if (exact.length > 0) {
    if (exact.some((e) => e.fingerprint === presented.fingerprint)) return { action: 'accept' }
    const sameType = exact.find((e) => e.keyType === presented.keyType)
    if (sameType) return { action: 'reject', stored: sameType }
    return { action: 'store' }
  }

  const legacy = sameHost.filter((e) => e.username === undefined)
  if (legacy.length > 0 && username !== undefined) {
    const match = legacy.find((e) => e.fingerprint === presented.fingerprint)
    if (match) return { action: 'upgrade', entry: match }
    const sameType = legacy.find((e) => e.keyType === presented.keyType)
    if (sameType) return { action: 'reject', stored: sameType }
    return { action: 'store' }
  }

  return { action: 'store' }
}