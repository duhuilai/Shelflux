import { app, safeStorage } from 'electron'
import { randomBytes } from 'crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import type {
  CredentialFlags,
  CredentialMigrationEntry,
  CredentialMigrationResult,
  CredentialPatch
} from '../../src/types'

export interface ServerCredentials {
  password?: string
  privateKey?: string
  passphrase?: string
  proxyPassword?: string
}

type SecretField = keyof ServerCredentials

interface EncryptedCredentialRecord {
  password?: string
  privateKey?: string
  passphrase?: string
  proxyPassword?: string
}

interface CredentialFile {
  version: 1
  encryption: 'electron-safe-storage'
  servers: Record<string, EncryptedCredentialRecord>
}

const SECRET_FIELDS: SecretField[] = ['password', 'privateKey', 'passphrase', 'proxyPassword']
const MAX_SECRET_LENGTH: Record<SecretField, number> = {
  password: 64 * 1024,
  privateKey: 1024 * 1024,
  passphrase: 64 * 1024,
  proxyPassword: 64 * 1024
}

const RESERVED_IDS = new Set(['__proto__', 'prototype', 'constructor'])

function isSafeServerId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 128 &&
    !RESERVED_IDS.has(id) &&
    !/[\u0000-\u001f\u007f]/.test(id)
  )
}

function credentialFilePath(): string {
  return join(app.getPath('userData'), 'credentials.json')
}

function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function unavailableError(): Error {
  return new Error('系统安全存储当前不可用，已拒绝保存凭据。请先启用系统钥匙串/凭据保护后重试。')
}

function emptyFile(): CredentialFile {
  return { version: 1, encryption: 'electron-safe-storage', servers: Object.create(null) }
}

function validRecord(raw: unknown): raw is EncryptedCredentialRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const record = raw as Record<string, unknown>
  for (const field of SECRET_FIELDS) {
    if (record[field] !== undefined && typeof record[field] !== 'string') return false
  }
  return true
}

function readFile(): CredentialFile {
  const path = credentialFilePath()
  if (!existsSync(path)) return emptyFile()
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new Error('本地凭据库已损坏，无法读取。请先备份并修复 credentials.json。')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('本地凭据库格式异常，已拒绝读取。')
  }
  const root = parsed as Record<string, unknown>
  if (root.version !== 1 || root.encryption !== 'electron-safe-storage') {
    throw new Error('本地凭据库版本不受支持，已拒绝读取。')
  }
  if (!root.servers || typeof root.servers !== 'object' || Array.isArray(root.servers)) {
    throw new Error('本地凭据库格式异常，已拒绝读取。')
  }
  const servers: Record<string, EncryptedCredentialRecord> = Object.create(null)
  for (const [id, record] of Object.entries(root.servers as Record<string, unknown>)) {
    if (!isSafeServerId(id) || !validRecord(record)) {
      throw new Error('本地凭据库包含无效记录，已拒绝读取。')
    }
    const clean: EncryptedCredentialRecord = {}
    for (const field of SECRET_FIELDS) {
      const value = record[field]
      if (typeof value === 'string' && value.length > 0) clean[field] = value
    }
    if (Object.keys(clean).length) servers[id] = clean
  }
  return { version: 1, encryption: 'electron-safe-storage', servers }
}

function writeFileAtomic(file: CredentialFile): void {
  const path = credentialFilePath()
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(file, null, 2), { encoding: 'utf8', mode: 0o600 })
    if (process.platform !== 'win32') chmodSync(tmp, 0o600)
    if (process.platform === 'win32' && existsSync(path)) {
      const backup = `${path}.${process.pid}.bak`
      renameSync(path, backup)
      try {
        renameSync(tmp, path)
      } catch (err) {
        if (existsSync(backup)) renameSync(backup, path)
        throw err
      }
      if (existsSync(backup)) unlinkSync(backup)
    } else {
      renameSync(tmp, path)
    }
    if (process.platform !== 'win32') chmodSync(path, 0o600)
  } finally {
    if (existsSync(tmp)) {
      try {
        unlinkSync(tmp)
      } catch {
        /* ignore cleanup failure */
      }
    }
  }
}

function encryptValue(value: string): string {
  if (!encryptionAvailable()) throw unavailableError()
  let encrypted: Buffer
  try {
    encrypted = safeStorage.encryptString(value)
  } catch {
    throw new Error('系统安全存储加密失败，凭据未保存。')
  }
  if (!encrypted?.length) throw new Error('系统安全存储返回空密文，凭据未保存。')
  return encrypted.toString('base64')
}

function decryptValue(value: string): string {
  if (!encryptionAvailable()) throw unavailableError()
  try {
    return safeStorage.decryptString(Buffer.from(value, 'base64'))
  } catch {
    throw new Error('凭据解密失败：系统安全存储密钥可能已变更，请重新输入该服务器凭据。')
  }
}

function normalizedPatchValue(field: SecretField, value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') throw new Error(`无效的${field}字段`)
  if (value.length > MAX_SECRET_LENGTH[field]) throw new Error(`凭据字段 ${field} 过长`)
  return value.length === 0 ? null : value
}

function normalizePatch(patch: CredentialPatch): Partial<Record<SecretField, string | null>> {
  if (!patch || typeof patch !== 'object') throw new Error('无效凭据补丁')
  const out: Partial<Record<SecretField, string | null>> = {}
  for (const field of SECRET_FIELDS) {
    const value = normalizedPatchValue(field, patch[field])
    if (value !== undefined) out[field] = value
  }
  return out
}

function applyPatchToRecords(
  servers: Record<string, EncryptedCredentialRecord>,
  id: string,
  patch: Partial<Record<SecretField, string | null>>,
  encrypt: (value: string) => string
): boolean {
  const existing = servers[id]
  const next: EncryptedCredentialRecord = existing ? { ...existing } : {}
  let changed = false
  for (const field of SECRET_FIELDS) {
    const value = patch[field]
    if (value === undefined) continue
    if (value === null) {
      if (next[field] !== undefined) {
        delete next[field]
        changed = true
      }
    } else {
      next[field] = encrypt(value)
      changed = true
    }
  }
  if (Object.keys(next).length) servers[id] = next
  else if (existing) delete servers[id]
  return changed
}

export function credentialsAvailable(): boolean {
  return encryptionAvailable()
}

export function getCredentialFlags(id: string): CredentialFlags {
  const available = encryptionAvailable()
  if (!isSafeServerId(id)) {
    return { password: false, privateKey: false, passphrase: false, proxyPassword: false, available }
  }
  const record = readFile().servers[id]
  return {
    password: !!record?.password,
    privateKey: !!record?.privateKey,
    passphrase: !!record?.passphrase,
    proxyPassword: !!record?.proxyPassword,
    available
  }
}

export function getServerCredentials(id: string): ServerCredentials {
  if (!isSafeServerId(id)) return {}
  const record = readFile().servers[id]
  if (!record) return {}
  const result: ServerCredentials = {}
  for (const field of SECRET_FIELDS) {
    const cipher = record[field]
    if (cipher) result[field] = decryptValue(cipher)
  }
  return result
}

export function saveServerCredentials(id: string, patch: CredentialPatch): CredentialFlags {
  if (!isSafeServerId(id)) throw new Error('无效服务器 ID')
  const normalized = normalizePatch(patch)
  const needsEncryption = Object.values(normalized).some((value) => typeof value === 'string')
  if (needsEncryption && !encryptionAvailable()) throw unavailableError()

  const file = readFile()
  const changed = applyPatchToRecords(file.servers, id, normalized, encryptValue)
  if (changed) writeFileAtomic(file)
  return getCredentialFlags(id)
}

/** 批量保存（导入用）：所有字段先校验/加密，再一次性原子写入，避免半导入状态。 */
export function saveServerCredentialsBatch(
  entries: Array<{ id: string; secrets: CredentialPatch }>
): number {
  if (!Array.isArray(entries) || !entries.length) return 0
  const file = readFile()
  let changed = false
  for (const entry of entries) {
    if (!entry || !isSafeServerId(entry.id)) throw new Error('导入数据包含无效服务器 ID')
    const normalized = normalizePatch(entry.secrets || {})
    if (Object.values(normalized).some((value) => typeof value === 'string') && !encryptionAvailable()) {
      throw unavailableError()
    }
    if (applyPatchToRecords(file.servers, entry.id, normalized, encryptValue)) changed = true
  }
  if (changed) writeFileAtomic(file)
  return changed ? entries.length : 0
}

export function deleteServerCredentials(id: string): boolean {
  if (!isSafeServerId(id)) throw new Error('无效服务器 ID')
  const file = readFile()
  if (!file.servers[id]) return false
  delete file.servers[id]
  if (!Object.keys(file.servers).length) {
    const path = credentialFilePath()
    if (existsSync(path)) unlinkSync(path)
  } else {
    writeFileAtomic(file)
  }
  return true
}

export function clearAllCredentials(): void {
  const path = credentialFilePath()
  if (!existsSync(path)) return
  unlinkSync(path)
}

/**
 * 迁移旧版本渲染层中的明文凭据。已有加密值优先，不覆盖；只有至少一条凭据存在时
 * 才要求系统安全存储可用。全部成功原子写入后才返回 ok，让渲染层清除明文。
 */
export function migrateLegacyCredentials(entries: CredentialMigrationEntry[]): CredentialMigrationResult {
  try {
    if (!Array.isArray(entries)) return { ok: false, migrated: 0, message: '迁移数据格式无效' }
    const normalizedEntries: Array<{ id: string; patch: Partial<Record<SecretField, string | null>> }> = []
    let hasSecret = false
    for (const entry of entries) {
      if (!entry || !isSafeServerId(entry.id)) {
        return { ok: false, migrated: 0, message: '迁移数据包含无效服务器 ID' }
      }
      const patch = normalizePatch(entry)
      const nonEmpty = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => typeof value === 'string')
      ) as Partial<Record<SecretField, string | null>>
      if (Object.keys(nonEmpty).length) {
        hasSecret = true
        normalizedEntries.push({ id: entry.id, patch: nonEmpty })
      }
    }
    if (!hasSecret) return { ok: true, migrated: 0 }
    if (!encryptionAvailable()) {
      return { ok: false, migrated: 0, message: unavailableError().message }
    }

    const file = readFile()
    let migrated = 0
    for (const { id, patch } of normalizedEntries) {
      const existing = file.servers[id]
      const additions: Partial<Record<SecretField, string | null>> = {}
      for (const field of SECRET_FIELDS) {
        const value = patch[field]
        // 已存在加密凭据时保留它，避免旧明文覆盖用户后改过的凭据。
        if (typeof value === 'string' && !existing?.[field]) additions[field] = value
      }
      if (Object.keys(additions).length) {
        applyPatchToRecords(file.servers, id, additions, encryptValue)
        migrated++
      }
    }
    if (migrated) writeFileAtomic(file)
    return { ok: true, migrated }
  } catch (err) {
    return {
      ok: false,
      migrated: 0,
      message: err instanceof Error ? err.message : '未知迁移错误'
    }
  }
}
