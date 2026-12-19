import type { KnownHostEntry } from '../../src/types'

export interface HostIdentity {
  host: string
  port: number
}

export interface PresentedKey {
  keyType: string
  fingerprint: string
}

export type HostKeyDecision =
  | { action: 'accept'; entry: KnownHostEntry }
  | { action: 'unknown' }
  | { action: 'mismatch'; stored: KnownHostEntry }

/**
 * 主机密钥判定（纯函数）。
 *
 * 身份只由 host + port 构成（与账号无关：同一台服务器换账号登录仍是同一台主机）。
 * - 指纹已存在 → accept
 * - 同 host/port/keyType 已有不同指纹 → mismatch（绝不自动信任）
 * - 其余情况（包括该主机首次出现的密钥类型）→ unknown（等待用户一次性确认）
 */
export function decideHostKey(
  entries: KnownHostEntry[],
  id: HostIdentity,
  presented: PresentedKey
): HostKeyDecision {
  const sameHost = entries.filter((e) => e.host === id.host && e.port === id.port)
  const exact = sameHost.find((e) => e.fingerprint === presented.fingerprint)
  if (exact) return { action: 'accept', entry: exact }

  const sameType = sameHost.find((e) => e.keyType === presented.keyType)
  if (sameType) return { action: 'mismatch', stored: sameType }

  return { action: 'unknown' }
}
