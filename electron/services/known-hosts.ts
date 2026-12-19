import { app } from 'electron'
import { randomBytes } from 'crypto'
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from 'fs'
import { join } from 'path'
import { log } from './logger'
import { replaceFileAtomic } from './config-files'
import type { KnownHostEntry } from '../../src/types'

function dataDir(): string {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function filePath(): string {
  return join(dataDir(), 'known_hosts.json')
}

/**
 * 归一化历史记录：
 * - 丢弃旧版 username 字段（主机身份只由 host + port 决定，不再按账号拆分）
 * - 按 host + port + keyType 去重，优先保留带 publicKey 与更新的记录
 * - 缺 publicKey 的旧记录保留（仍可用于 ssh2 指纹校验）
 */
export function normalizeKnownHosts(raw: unknown): {
  entries: KnownHostEntry[]
  changed: boolean
} {
  if (!Array.isArray(raw)) return { entries: [], changed: raw !== undefined }
  let changed = false
  const map = new Map<string, KnownHostEntry>()
  const order: string[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      changed = true
      continue
    }
    const o = item as Record<string, unknown>
    const host = typeof o.host === 'string' ? o.host : ''
    const port = typeof o.port === 'number' && Number.isFinite(o.port) ? o.port : NaN
    const keyType = typeof o.keyType === 'string' ? o.keyType : ''
    const fingerprint = typeof o.fingerprint === 'string' ? o.fingerprint : ''
    const addedAt =
      typeof o.addedAt === 'number' && Number.isFinite(o.addedAt)
        ? o.addedAt
        : Math.floor(Date.now() / 1000)
    if (!host || !Number.isFinite(port) || !keyType || !fingerprint) {
      changed = true
      continue
    }
    if ('username' in o) changed = true
    const publicKey = typeof o.publicKey === 'string' && o.publicKey ? o.publicKey : undefined
    const next: KnownHostEntry = {
      host,
      port,
      keyType,
      fingerprint,
      ...(publicKey ? { publicKey } : {}),
      addedAt
    }
    const key = `${host}\u0000${port}\u0000${keyType}`
    const prev = map.get(key)
    if (!prev) {
      map.set(key, next)
      order.push(key)
      continue
    }
    changed = true
    // 合并同一 keyType 的重复记录：优先带公钥、较新的记录
    const keepPublicKey = prev.publicKey || next.publicKey
    const winner = next.addedAt >= prev.addedAt ? next : prev
    map.set(key, {
      ...winner,
      ...(keepPublicKey ? { publicKey: keepPublicKey } : {})
    })
  }
  return { entries: order.map((k) => map.get(k)!).filter(Boolean), changed }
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
    const backup = `${p}.corrupt-${Date.now()}-${randomBytes(4).toString('hex')}`
    try {
      renameSync(p, backup)
    } catch (backupErr) {
      // 无法备份时 fail-closed：不能返回空列表诱导后续写入覆盖原始证据。
      log('known_hosts.json corrupt and backup failed', backupErr)
      throw new Error(
        'known_hosts.json 已损坏且无法备份；为避免覆盖已信任主机记录，请手动修复或移走该文件后重试。'
      )
    }
    return []
  }
  const { entries, changed } = normalizeKnownHosts(raw)
  if (changed) {
    try {
      saveKnownHosts(entries)
    } catch (err) {
      log('known_hosts.json migration failed', err)
    }
  }
  return entries
}

export function saveKnownHosts(list: KnownHostEntry[]): void {
  // 原子写：唯一临时文件 + 备份替换（Windows 覆盖失败时回滚），避免半截 JSON 或并发同名临时文件。
  const p = filePath()
  const tmp = `${p}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(list, null, 2), { encoding: 'utf8', mode: 0o600 })
  try {
    replaceFileAtomic(tmp, p)
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      /* 清理临时文件失败不掩盖原始错误 */
    }
    throw err
  }
}

/** 列出指定主机端口的全部记录（各密钥类型），供连接前判定 */
export function knownHostsFor(host: string, port: number): KnownHostEntry[] {
  return listKnownHosts().filter((e) => e.host === host && e.port === port)
}

/** 新增或更新一条记录。身份 = host + port + keyType */
export function trustHost(entry: Omit<KnownHostEntry, 'addedAt'> & { addedAt?: number }): void {
  const list = listKnownHosts()
  const idx = list.findIndex(
    (e) => e.host === entry.host && e.port === entry.port && e.keyType === entry.keyType
  )
  const next: KnownHostEntry = {
    host: entry.host,
    port: entry.port,
    keyType: entry.keyType,
    fingerprint: entry.fingerprint,
    ...(entry.publicKey ? { publicKey: entry.publicKey } : {}),
    addedAt: entry.addedAt ?? Math.floor(Date.now() / 1000)
  }
  if (idx >= 0) list[idx] = next
  else list.push(next)
  saveKnownHosts(list)
}

export function removeKnownHost(host: string, port: number, keyType?: string): void {
  const list = listKnownHosts().filter((e) => {
    if (e.host !== host || e.port !== port) return true
    if (keyType && e.keyType !== keyType) return true
    return false
  })
  saveKnownHosts(list)
}

export function clearKnownHosts(): void {
  saveKnownHosts([])
}

export function findKnownHost(host: string, port: number, keyType?: string): KnownHostEntry | undefined {
  const list = knownHostsFor(host, port)
  if (keyType) return list.find((e) => e.keyType === keyType)
  return list[0]
}

/**
 * 为系统 ssh（仅 macOS CLI 兜底）生成专用 known_hosts 文件。
 * - 必须已有可信记录且带 publicKey，否则 fail-closed 抛错
 * - 使用 StrictHostKeyChecking=yes，绝不自动接受新主机
 */
export function writeCliKnownHostsFile(
  server: { id?: string; host: string; port?: number },
  dir: string
): string {
  const port = server.port && server.port > 0 ? server.port : 22
  const entries = knownHostsFor(server.host, port)
  const lines = entries
    .filter((e) => !!e.publicKey)
    .map((e) => {
      const hostPart = port === 22 ? server.host : `[${server.host}]:${port}`
      return `${hostPart} ${e.keyType} ${e.publicKey}`
    })
  if (!lines.length) {
    throw new Error(
      `主机 ${server.host}:${port} 尚无可用的可信主机密钥记录，无法安全使用系统 SSH 兜底。请先在应用内确认主机密钥。`
    )
  }
  const id = (server.id || `${server.host}-${port}`).replace(/[^\w.-]/g, '_')
  const file = join(dir, `known_hosts-${id}`)
  writeFileSync(file, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 })
  return file
}
