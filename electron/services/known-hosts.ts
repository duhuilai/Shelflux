import { app } from 'electron'
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'fs'
import { join } from 'path'
import { log } from './logger'
import type { KnownHostEntry } from '../../src/types'

function dataDir(): string {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function filePath(): string {
  return join(dataDir(), 'known_hosts.json')
}

export function listKnownHosts(): KnownHostEntry[] {
  const p = filePath()
  if (!existsSync(p)) return []
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(p, 'utf8'))
  } catch (err) {
    // 损坏时不要静默当作空列表（会让下次保存覆盖证据，并触发重新信任）。
    // 把坏文件移走备份一次，后续读取视为缺失，并写入日志便于排查。
    log('known_hosts.json corrupt, backing up', err)
    try {
      renameSync(p, `${p}.corrupt-${Date.now()}`)
    } catch {
      /* ignore */
    }
    return []
  }
  return Array.isArray(raw) ? (raw as KnownHostEntry[]) : []
}

export function saveKnownHosts(list: KnownHostEntry[]): void {
  // 原子写：先写临时文件再 rename，避免写入中途崩溃留下半截 JSON
  const p = filePath()
  const tmp = `${p}.tmp`
  writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8')
  renameSync(tmp, p)
}

/** 列出指定主机端口的全部记录（含各账号/各密钥类型），供连接前判定 */
export function knownHostsFor(host: string, port: number): KnownHostEntry[] {
  return listKnownHosts().filter((e) => e.host === host && e.port === port)
}

/** 新增或更新一条记录。身份 = host + port + username + keyType */
export function trustHost(entry: Omit<KnownHostEntry, 'addedAt'> & { addedAt?: number }): void {
  const list = listKnownHosts()
  const username = entry.username?.trim() || undefined
  const idx = list.findIndex(
    (e) =>
      e.host === entry.host &&
      e.port === entry.port &&
      (e.username ?? undefined) === username &&
      e.keyType === entry.keyType
  )
  const next: KnownHostEntry = {
    ...entry,
    username,
    addedAt: entry.addedAt ?? Math.floor(Date.now() / 1000)
  }
  if (idx >= 0) list[idx] = next
  else list.push(next)
  saveKnownHosts(list)
}

/** 旧版记录（未区分账号）指纹核对通过后，补上账号归属，避免其余账号再撞旧记录 */
export function upgradeKnownHost(entry: KnownHostEntry, username: string): void {
  const uname = username.trim()
  if (!uname) return
  const list = listKnownHosts()
  const legacyIdx = list.findIndex(
    (e) =>
      e.host === entry.host &&
      e.port === entry.port &&
      e.username === undefined &&
      e.keyType === entry.keyType &&
      e.fingerprint === entry.fingerprint
  )
  if (legacyIdx < 0) return
  const dup = list.findIndex(
    (e) =>
      e.host === entry.host &&
      e.port === entry.port &&
      e.username === uname &&
      e.keyType === entry.keyType
  )
  if (dup >= 0) {
    // 目标身份已有记录（指纹相同才会走到这里），直接丢弃旧记录
    list.splice(legacyIdx, 1)
  } else {
    list[legacyIdx] = { ...list[legacyIdx], username: uname }
  }
  saveKnownHosts(list)
}

/**
 * 删除记录。
 * - username 未提供/为空：只删旧版「不区分账号」记录（保持旧版 UI 语义）
 * - username 提供：只删该账号记录，其他账号不受影响
 * - keyType 提供：进一步限定密钥类型
 */
export function removeKnownHost(
  host: string,
  port: number,
  username?: string,
  keyType?: string
): void {
  const uname = username?.trim() || undefined
  const list = listKnownHosts().filter((e) => {
    if (e.host !== host || e.port !== port) return true
    if (keyType && e.keyType !== keyType) return true
    return uname === undefined ? e.username !== undefined : e.username !== uname
  })
  saveKnownHosts(list)
}

export function clearKnownHosts(): void {
  saveKnownHosts([])
}

/** 兼容旧调用：按主机端口查找（优先完整身份，未命中再回退旧版记录） */
export function findKnownHost(
  host: string,
  port: number,
  username?: string
): KnownHostEntry | undefined {
  const list = knownHostsFor(host, port)
  const uname = username?.trim() || undefined
  if (uname !== undefined) {
    const exact = list.find((e) => e.username === uname)
    if (exact) return exact
  }
  return list.find((e) => e.username === undefined)
}