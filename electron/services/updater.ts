import { app } from 'electron'
import { spawn } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import {
  closeSync,
  constants,
  createReadStream,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeSync
} from 'fs'
import { basename, isAbsolute, join, relative, resolve } from 'path'
import type {
  UpdateCheckResult,
  UpdateDownloadResult,
  UpdateProgressEvent
} from '../../src/types'

export const GITHUB_REPO = 'duhuilai/Shelflux'
export const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`
export const MAX_RELEASE_JSON_BYTES = 1024 * 1024
export const MAX_CHECKSUM_BYTES = 16 * 1024
export const MAX_INSTALLER_BYTES = 512 * 1024 * 1024
export const UPDATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

type VersionTuple = [number, number, number]

export interface FetchHeadersLike {
  get(name: string): string | null
}

export interface FetchReaderLike {
  read(): Promise<{ done: boolean; value?: Uint8Array }>
  cancel?: () => Promise<void>
}

export interface FetchResponseLike {
  ok: boolean
  status: number
  statusText?: string
  headers: FetchHeadersLike
  body?: { getReader?: () => FetchReaderLike } | null
  arrayBuffer(): Promise<ArrayBuffer>
}

export interface FetchInitLike {
  method?: string
  redirect?: 'manual'
  headers?: Record<string, string>
  signal?: AbortSignal
}

export type FetchLike = (input: string, init?: FetchInitLike) => Promise<FetchResponseLike>

interface ReleaseAsset {
  name: string
  size: number
  browserDownloadUrl: string
}

export interface ParsedRelease {
  tag: string
  versionTuple: VersionTuple
  latestVersion: string
  currentVersion: string
  hasUpdate: boolean
  releaseName?: string
  releaseNotes?: string
  publishedAt?: string
  releaseUrl: string
  exe?: ReleaseAsset
  checksum?: ReleaseAsset
  canInstall: boolean
  message?: string
}

export interface UpdateServiceOptions {
  currentVersion: string
  platform?: NodeJS.Platform
  arch?: string
  fetchImpl?: FetchLike
  updateDir?: string | (() => string)
  onProgress?: (event: UpdateProgressEvent) => void
  launcher?: (filePath: string) => Promise<void> | void
  now?: () => number
  userAgent?: string
}

interface ReadyUpdate {
  path: string
  /** 发布附件名，用于界面展示与安全校验。 */
  fileName: string
  /** 下载目录中的实际文件名（带时间戳/随机前缀，避免覆盖其他下载）。 */
  storedName: string
  latestVersion: string
  sha256: string
}

function nativeFetch(input: string, init?: FetchInitLike): Promise<FetchResponseLike> {
  return globalThis.fetch(input, init as RequestInit) as unknown as Promise<FetchResponseLike>
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

/** 将发布标签解析成 SemVer 三元组；发布名 0.01 与包内版本 0.1.0 等价。 */
export function parseReleaseVersion(raw: string): VersionTuple | null {
  if (typeof raw !== 'string') return null
  const token = raw.trim().replace(/^v/i, '')
  if (!/^\d+(?:\.\d+){1,2}$/.test(token)) return null
  const parts = token.split('.').map((part) => Number(part))
  if (parts.some((n) => !Number.isSafeInteger(n) || n < 0)) return null
  return [parts[0], parts[1], parts[2] ?? 0]
}

export function versionToDisplay(raw: string): string {
  const token = String(raw || '').trim().replace(/^v/i, '')
  const parsed = parseReleaseVersion(token)
  if (parsed && parsed[0] === 0) {
    const minor = String(parsed[1]).padStart(2, '0')
    return parsed[2] === 0 ? `0.${minor}` : `0.${minor}.${parsed[2]}`
  }
  return token
}

export function compareVersionTuples(a: VersionTuple, b: VersionTuple): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return 1
    if (a[i] < b[i]) return -1
  }
  return 0
}

export function isNewerRelease(latestTag: string, currentVersion: string): boolean {
  const latest = parseReleaseVersion(latestTag)
  const current = parseReleaseVersion(currentVersion)
  if (!latest || !current) return false
  return compareVersionTuples(latest, current) > 0
}

/** 更新下载与跳转只允许 HTTPS 的 GitHub 域名，拒绝 userinfo、非标准协议与其他主机。 */
export function isAllowedUpdateUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password) return false
    if (url.port && url.port !== '443') return false
    const host = url.hostname.toLowerCase()
    return (
      host === 'github.com' ||
      host === 'api.github.com' ||
      host === 'objects.githubusercontent.com' ||
      host === 'release-assets.githubusercontent.com' ||
      host.endsWith('.githubusercontent.com')
    )
  } catch {
    return false
  }
}

/** 仅允许打开发布仓库的 Releases 页面，防止渲染层借 IPC 打开任意地址。 */
export function isAllowedReleasePageUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.hostname.toLowerCase() === 'github.com' &&
      url.pathname.startsWith(`/${GITHUB_REPO}/releases/`)
    )
  } catch {
    return false
  }
}

function normalizedAsset(raw: unknown): ReleaseAsset | null {
  const asset = objectOf(raw)
  if (!asset) return null
  const name = cleanText(asset.name, 255)
  const url = cleanText(asset.browser_download_url, 4096)
  const size = typeof asset.size === 'number' && Number.isFinite(asset.size) && asset.size >= 0
    ? Math.floor(asset.size)
    : 0
  if (!name || !url || /[\\/\0\r\n]/.test(name) || !isAllowedUpdateUrl(url)) return null
  return { name, size, browserDownloadUrl: url }
}

function findChecksumAsset(assets: ReleaseAsset[], exeName: string): ReleaseAsset | undefined {
  const exact = `${exeName}.sha256`.toLowerCase()
  const short = exeName.replace(/\.exe$/i, '.sha256').toLowerCase()
  return (
    assets.find((asset) => asset.name.toLowerCase() === exact) ||
    assets.find((asset) => asset.name.toLowerCase() === short)
  )
}

function selectWindowsAssets(
  assets: ReleaseAsset[],
  arch: string
): { exe?: ReleaseAsset; checksum?: ReleaseAsset } {
  const archKey = arch === 'arm64' ? 'arm64' : 'x64'
  // 只接受 Shelflux 自己的安装包，绝不因同仓库其他 .exe 附件误装。
  const shelf = assets.filter((asset) => isSafeInstallerName(asset.name))
  const stripExt = (name: string): string => name.replace(/\.exe$/i, '')
  const archRe = new RegExp(`(?:^|[-_.])${archKey}(?:[-_.]|$)`, 'i')
  const matchedArch = shelf.filter((asset) => archRe.test(stripExt(asset.name)))
  const versioned = matchedArch.filter((asset) =>
    /^shelflux-\d+(?:\.\d+)+(?:[-_.].+)?$/i.test(stripExt(asset.name))
  )
  let exe = versioned[0] || matchedArch[0]
  if (!exe && archKey === 'x64') {
    // 兼容未带架构后缀的历史包名，但排除明显的其他架构。
    const neutral = shelf.filter(
      (asset) => !/(?:^|[-_.])(?:arm64|x64|ia32)(?:[-_.]|$)/i.test(stripExt(asset.name))
    )
    const neutralVersioned = neutral.filter((asset) =>
      /^shelflux-\d+(?:\.\d+)+(?:[-_.].+)?$/i.test(stripExt(asset.name))
    )
    exe = neutralVersioned[0] || neutral[0]
  }
  return { exe, checksum: exe ? findChecksumAsset(assets, exe.name) : undefined }
}

/** 仅接受本应用发布产物命名，防止被替换为任意可执行文件。 */
export function isSafeInstallerName(name: string): boolean {
  return /^shelflux-[a-z0-9._-]+\.exe$/i.test(name) && !name.includes('..')
}

/** 本应用下载目录生成的文件名（含 .part），用于安全清理过期缓存。 */
export function isGeneratedUpdateFileName(name: string): boolean {
  return /^\d+-[0-9a-f]{8}-shelflux-[a-z0-9._-]+\.exe(?:\.part)?$/i.test(name)
}

/** 删除下载目录中由本应用生成且早于 cutoffMs 的安装包/临时包；不递归、不跟随符号链接。 */
export function pruneUpdateDir(
  dir: string,
  cutoffMs: number,
  exclude: Iterable<string> = []
): string[] {
  const removed: string[] = []
  const excluded = new Set([...exclude].map((p) => resolve(p)))
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return removed
  }
  for (const name of names) {
    if (!isGeneratedUpdateFileName(name)) continue
    const full = join(dir, name)
    if (excluded.has(resolve(full))) continue
    try {
      const st = lstatSync(full)
      if (st.isSymbolicLink() || !st.isFile()) continue
      if (st.mtimeMs >= cutoffMs) continue
      unlinkSync(full)
      removed.push(full)
    } catch {
      /* 单个旧文件清理失败不影响更新流程 */
    }
  }
  return removed
}

/** 解析并校验 GitHub Release；`latest` 发布信息不可信字段不会直接传给渲染层。 */
export function parseReleasePayload(
  raw: unknown,
  currentVersion: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): ParsedRelease {
  const root = objectOf(raw)
  if (!root) throw new Error('更新服务返回了无效的发布信息')
  if (root.draft === true || root.prerelease === true) {
    throw new Error('最新发布尚未正式发布，请稍后重试')
  }
  const tag = cleanText(root.tag_name, 80)
  const tuple = tag ? parseReleaseVersion(tag) : null
  if (!tag || !tuple) throw new Error('最新发布标签格式无效，已拒绝该更新')

  const currentTuple = parseReleaseVersion(currentVersion)
  if (!currentTuple) throw new Error('当前应用版本号格式无效')
  const hasUpdate = compareVersionTuples(tuple, currentTuple) > 0
  const latestVersion = versionToDisplay(`${tuple[0]}.${tuple[1]}.${tuple[2]}`)
  const assets = Array.isArray(root.assets)
    ? root.assets.slice(0, 200).map(normalizedAsset).filter((a): a is ReleaseAsset => !!a)
    : []
  const selected = platform === 'win32' ? selectWindowsAssets(assets, arch) : {}

  let canInstall = false
  let message: string | undefined
  if (!hasUpdate) {
    message = undefined
  } else if (platform !== 'win32') {
    message = '当前平台请从 GitHub Releases 下载安装包；Windows 安装包将在发布页提供。'
  } else if (!selected.exe) {
    message = `最新发布未提供适用于 Windows ${arch} 的 NSIS 安装程序。`
  } else if (!selected.checksum) {
    message = '最新发布缺少 SHA-256 校验文件，已禁用自动安装。'
  } else {
    canInstall = true
  }

  return {
    tag,
    versionTuple: tuple,
    latestVersion,
    currentVersion: versionToDisplay(currentVersion),
    hasUpdate,
    releaseName: cleanText(root.name, 200),
    releaseNotes: cleanText(root.body, 12000),
    publishedAt: cleanText(root.published_at, 64),
    releaseUrl: `https://github.com/${GITHUB_REPO}/releases/tag/${encodeURIComponent(tag)}`,
    ...(selected.exe ? { exe: selected.exe } : {}),
    ...(selected.checksum ? { checksum: selected.checksum } : {}),
    canInstall,
    ...(message ? { message } : {})
  }
}

function header(res: FetchResponseLike, name: string): string | null {
  try {
    return res.headers.get(name)
  } catch {
    return null
  }
}

async function readResponseLimited(res: FetchResponseLike, maxBytes: number): Promise<Buffer> {
  const declared = Number(header(res, 'content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('响应体超过安全大小限制')
  const body = res.body
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader()
    const chunks: Buffer[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = Buffer.from(value || [])
        total += chunk.length
        if (total > maxBytes) {
          if (reader.cancel) await reader.cancel().catch(() => {})
          throw new Error('响应体超过安全大小限制')
        }
        chunks.push(chunk)
      }
    } finally {
      try {
        reader.cancel?.().catch(() => {})
      } catch {
        /* reader already closed */
      }
    }
    return Buffer.concat(chunks, total)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > maxBytes) throw new Error('响应体超过安全大小限制')
  return buf
}

interface FetchHandle {
  response: FetchResponseLike
  finalUrl: string
  signal: AbortSignal
  finish: () => void
}

function isPathInside(dir: string, target: string): boolean {
  const rel = relative(resolve(dir), resolve(target))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function parseContentLength(value: string | null): number | null {
  if (value === null) return null
  const text = value.trim()
  if (!/^\d+$/.test(text)) return null
  const n = Number(text)
  return Number.isSafeInteger(n) && n >= 0 ? n : null
}

async function discardBody(res: FetchResponseLike): Promise<void> {
  try {
    const reader = res.body?.getReader?.()
    if (reader) await reader.cancel?.()
  } catch {
    /* 跳转响应不需要读取，也无需暴露释放失败的细节 */
  }
}

async function openFollowing(
  initialUrl: string,
  fetchImpl: FetchLike,
  userAgent: string,
  accept: string,
  timeoutMs: number
): Promise<FetchHandle> {
  let current = initialUrl
  for (let hop = 0; hop <= 5; hop++) {
    if (!isAllowedUpdateUrl(current)) throw new Error('更新下载地址不受信任，已拒绝访问')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const finish = () => clearTimeout(timer)
    let response: FetchResponseLike
    try {
      response = await fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { Accept: accept, 'User-Agent': userAgent },
        signal: controller.signal
      })
    } catch (err) {
      finish()
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw new Error('连接更新服务超时，请检查网络后重试')
      }
      throw new Error('无法连接更新服务，请检查网络后重试')
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = header(response, 'location')
      finish()
      await discardBody(response)
      if (!location) throw new Error('更新服务返回了无效重定向')
      try {
        current = new URL(location, current).toString()
      } catch {
        throw new Error('更新服务返回了无效重定向地址')
      }
      if (!isAllowedUpdateUrl(current)) throw new Error('更新服务重定向到了不受信任的地址')
      continue
    }

    if (!response.ok) {
      finish()
      if (response.status === 404) throw new Error('未找到已发布的更新')
      if (response.status === 403 || response.status === 429) {
        throw new Error('GitHub 更新服务请求受限，请稍后重试')
      }
      throw new Error(`更新服务返回错误（HTTP ${response.status}）`)
    }
    return { response, finalUrl: current, signal: controller.signal, finish }
  }
  throw new Error('更新地址重定向次数过多')
}

async function fetchLimitedText(
  url: string,
  fetchImpl: FetchLike,
  userAgent: string,
  accept: string,
  maxBytes: number,
  timeoutMs: number
): Promise<string> {
  const handle = await openFollowing(url, fetchImpl, userAgent, accept, timeoutMs)
  try {
    return (await readResponseLimited(handle.response, maxBytes)).toString('utf8')
  } finally {
    handle.finish()
  }
}

/** 解析 `.sha256` 文件；有文件名时优先匹配，且不允许同一文件出现冲突哈希。 */
export function parseChecksumFile(text: string, fileName: string): string {
  const entries: Array<{ hash: string; name?: string }> = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*([a-fA-F0-9]{64})(?:\s+\*?(.+?))?\s*$/.exec(line)
    if (!match) continue
    entries.push({
      hash: match[1].toLowerCase(),
      ...(match[2] ? { name: basename(match[2].trim()) } : {})
    })
  }
  const expectedName = basename(fileName).toLowerCase()
  const named = entries.filter((entry) => entry.name?.toLowerCase() === expectedName)
  if (named.length) {
    const hashes = new Set(named.map((entry) => entry.hash))
    if (hashes.size !== 1) throw new Error('SHA-256 校验文件中存在冲突的安装包记录')
    return [...hashes][0]
  }
  const unnamed = entries.filter((entry) => !entry.name)
  if (unnamed.length === 1 && entries.length === 1) return unnamed[0].hash
  if (entries.length === 1) throw new Error('SHA-256 校验文件中的文件名与安装包不匹配')
  throw new Error('SHA-256 校验文件中没有匹配的安装包记录')
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function sha256OpenFd(fd: number): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream('', { fd, autoClose: false })) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

async function streamResponseToFile(
  res: FetchResponseLike,
  filePath: string,
  maxBytes: number,
  onBytes: (total: number) => void
): Promise<number> {
  const fd = openSync(filePath, 'wx', 0o600)
  let total = 0
  const writeAll = (chunk: Uint8Array): void => {
    let offset = 0
    while (offset < chunk.length) {
      const written = writeSync(fd, chunk, offset, chunk.length - offset)
      if (written <= 0) throw new Error('写入更新安装包失败')
      offset += written
    }
  }
  try {
    const body = res.body
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          const chunk = Buffer.from(value || [])
          total += chunk.length
          if (total > maxBytes) {
            if (reader.cancel) await reader.cancel().catch(() => {})
            throw new Error('安装包超过安全大小限制')
          }
          writeAll(chunk)
          onBytes(total)
        }
      } finally {
        try {
          reader.cancel?.().catch(() => {})
        } catch {
          /* reader closed */
        }
      }
    } else {
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > maxBytes) throw new Error('安装包超过安全大小限制')
      writeAll(buf)
      total = buf.length
      onBytes(total)
    }
  } finally {
    closeSync(fd)
  }
  return total
}

function defaultLaunch(filePath: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(filePath, ['/S'], {
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsHide: true
    })
    child.once('spawn', () => {
      child.unref()
      resolvePromise()
    })
    child.once('error', () => reject(new Error('无法启动安装程序')))
  })
}

export class UpdateService {
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly fetchImpl: FetchLike
  private readonly onProgress?: (event: UpdateProgressEvent) => void
  private readonly launcher?: (filePath: string) => Promise<void> | void
  private readonly currentSemver: string
  private readonly userAgent: string
  private readonly now: () => number
  private readonly updateDirOption?: string | (() => string)
  private latest: ParsedRelease | null = null
  private ready: ReadyUpdate | null = null
  private downloadInflight: Promise<UpdateDownloadResult> | null = null

  constructor(options: UpdateServiceOptions) {
    this.currentSemver = options.currentVersion
    this.platform = options.platform || process.platform
    this.arch = options.arch || process.arch
    this.fetchImpl = options.fetchImpl || nativeFetch
    this.onProgress = options.onProgress
    this.launcher = options.launcher
    this.updateDirOption = options.updateDir
    this.now = options.now || Date.now
    this.userAgent = options.userAgent || `Shelflux/${versionToDisplay(options.currentVersion)}`
  }

  private emit(event: UpdateProgressEvent): void {
    try {
      this.onProgress?.(event)
    } catch {
      /* UI 进度订阅失败不影响更新流程 */
    }
  }

  private updateDir(): string {
    if (typeof this.updateDirOption === 'function') return resolve(this.updateDirOption())
    if (typeof this.updateDirOption === 'string') return resolve(this.updateDirOption)
    // 不使用共享临时目录，避免同机其他用户预置同名目录/符号链接劫持更新文件。
    return resolve(join(app.getPath('userData'), 'updates'))
  }

  private clearReady(): void {
    const ready = this.ready
    this.ready = null
    if (!ready) return
    try {
      if (isPathInside(this.updateDir(), ready.path) && existsSync(ready.path)) {
        unlinkSync(ready.path)
      }
    } catch {
      /* 过期下载文件清理失败不阻止重新检查更新 */
    }
  }

  private pruneOldDownloads(): void {
    try {
      const dir = this.updateDir()
      if (!existsSync(dir)) return
      const st = lstatSync(dir)
      if (st.isSymbolicLink() || !st.isDirectory()) return
      const cutoff = this.now() - UPDATE_RETENTION_MS
      pruneUpdateDir(dir, cutoff, this.ready ? [this.ready.path] : [])
    } catch {
      /* 清理旧安装包失败不影响更新检查 */
    }
  }

  async check(): Promise<UpdateCheckResult> {
    const text = await fetchLimitedText(
      RELEASES_API_URL,
      this.fetchImpl,
      this.userAgent,
      'application/vnd.github+json',
      MAX_RELEASE_JSON_BYTES,
      15000
    )
    let payload: unknown
    try {
      payload = JSON.parse(text)
    } catch {
      throw new Error('更新服务返回了无法解析的数据')
    }
    const parsed = parseReleasePayload(payload, this.currentSemver, this.platform, this.arch)
    if (!parsed.hasUpdate || (this.ready && this.ready.latestVersion !== parsed.latestVersion)) {
      this.clearReady()
    }
    this.pruneOldDownloads()
    this.latest = parsed
    return {
      hasUpdate: parsed.hasUpdate,
      currentVersion: parsed.currentVersion,
      latestVersion: parsed.latestVersion,
      ...(parsed.releaseName ? { releaseName: parsed.releaseName } : {}),
      ...(parsed.releaseNotes ? { releaseNotes: parsed.releaseNotes } : {}),
      ...(parsed.publishedAt ? { publishedAt: parsed.publishedAt } : {}),
      releaseUrl: parsed.releaseUrl,
      ...(parsed.exe ? { downloadSize: parsed.exe.size } : {}),
      canInstall: parsed.canInstall,
      ...(parsed.message ? { message: parsed.message } : {})
    }
  }

  async download(): Promise<UpdateDownloadResult> {
    if (this.downloadInflight) return this.downloadInflight
    this.downloadInflight = this.downloadInternal().finally(() => {
      this.downloadInflight = null
    })
    return this.downloadInflight
  }

  private async downloadInternal(): Promise<UpdateDownloadResult> {
    if (!this.latest) await this.check()
    const release = this.latest
    if (!release?.hasUpdate) throw new Error('当前已经是最新版本')
    if (!release.canInstall || !release.exe || !release.checksum) {
      throw new Error(release.message || '当前发布不支持自动安装')
    }
    const exe = release.exe
    const checksumAsset = release.checksum
    if (!isSafeInstallerName(exe.name)) throw new Error('发布包文件名不受信任')
    if (exe.size > MAX_INSTALLER_BYTES) throw new Error('安装包超过安全大小限制')

    const dir = this.updateDir()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const dirStat = lstatSync(dir)
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      throw new Error('更新下载目录类型异常，已拒绝写入')
    }
    const fileName = basename(exe.name)
    const storedName = `${this.now()}-${randomBytes(4).toString('hex')}-${fileName}`
    const finalPath = join(dir, storedName)
    if (!isPathInside(dir, finalPath)) throw new Error('更新临时目录异常')
    const partPath = `${finalPath}.part`

    this.emit({ stage: 'verifying', percent: 0, message: '正在获取安装包校验值…' })
    const checksumText = await fetchLimitedText(
      checksumAsset.browserDownloadUrl,
      this.fetchImpl,
      this.userAgent,
      'text/plain',
      MAX_CHECKSUM_BYTES,
      15000
    )
    const expectedHash = parseChecksumFile(checksumText, fileName)

    try {
      const handle = await openFollowing(
        exe.browserDownloadUrl,
        this.fetchImpl,
        this.userAgent,
        'application/octet-stream',
        15 * 60_000
      )
      let downloaded = 0
      let lastEmit = 0
      let expectedSize = exe.size
      try {
        const declared = parseContentLength(header(handle.response, 'content-length'))
        if (declared !== null && declared > MAX_INSTALLER_BYTES) {
          throw new Error('安装包超过安全大小限制')
        }
        if (exe.size > 0 && declared !== null && declared !== exe.size) {
          throw new Error('安装包大小与发布信息不一致')
        }
        expectedSize = exe.size > 0 ? exe.size : (declared ?? 0)
        const limit = exe.size > 0
          ? Math.min(MAX_INSTALLER_BYTES, exe.size)
          : (declared !== null && declared > 0 ? declared : MAX_INSTALLER_BYTES)
        try {
          downloaded = await streamResponseToFile(handle.response, partPath, limit, (total) => {
            const now = this.now()
            if (total === limit || now - lastEmit >= 100) {
              lastEmit = now
              this.emit({
                stage: 'downloading',
                percent: expectedSize > 0 ? Math.min(99, Math.floor((total / expectedSize) * 100)) : 0,
                transferred: total,
                total: expectedSize
              })
            }
          })
        } catch (err) {
          if (handle.signal.aborted) {
            throw new Error('安装包下载超时，请检查网络后重试')
          }
          throw err
        }
      } finally {
        handle.finish()
      }
      if (expectedSize > 0 && downloaded !== expectedSize) {
        throw new Error('安装包下载大小与发布信息不一致')
      }

      this.emit({ stage: 'verifying', percent: 99, message: '正在校验安装包完整性…' })
      const actualHash = await sha256File(partPath)
      if (actualHash !== expectedHash) throw new Error('安装包 SHA-256 校验失败，已删除下载文件')
      const partStat = lstatSync(partPath)
      if (!partStat.isFile() || partStat.isSymbolicLink()) throw new Error('下载文件类型异常')
      renameSync(partPath, finalPath)
      this.ready = {
        path: finalPath,
        fileName,
        storedName,
        latestVersion: release.latestVersion,
        sha256: actualHash
      }
      this.emit({
        stage: 'ready',
        percent: 100,
        transferred: downloaded,
        total: downloaded,
        message: '更新已下载并通过完整性校验'
      })
      return {
        ready: true,
        latestVersion: release.latestVersion,
        fileName,
        sha256: actualHash
      }
    } catch (err) {
      for (const file of [partPath, finalPath]) {
        try {
          if (existsSync(file)) unlinkSync(file)
        } catch {
          /* 清理失败不掩盖原始错误 */
        }
      }
      this.emit({
        stage: 'error',
        percent: 0,
        message: err instanceof Error ? err.message : '更新下载失败'
      })
      throw err
    }
  }

  async install(): Promise<void> {
    if (this.platform !== 'win32') throw new Error('自动安装仅支持 Windows 安装包')
    const ready = this.ready
    if (!ready) throw new Error('请先下载并校验更新安装包')
    if (!this.latest || this.latest.latestVersion !== ready.latestVersion) {
      this.clearReady()
      throw new Error('发布信息已变化，请重新检查并下载更新')
    }
    if (
      !isSafeInstallerName(ready.fileName) ||
      !isGeneratedUpdateFileName(ready.storedName) ||
      !ready.storedName.endsWith(`-${ready.fileName}`)
    ) {
      throw new Error('待安装更新文件名不受信任')
    }
    const dir = this.updateDir()
    const target = resolve(ready.path)
    if (
      !isPathInside(dir, target) ||
      basename(target) !== ready.storedName ||
      !isGeneratedUpdateFileName(basename(target))
    ) {
      throw new Error('待安装更新文件路径不受信任')
    }
    if (!existsSync(target)) throw new Error('已下载的安装包不存在，请重新下载')

    const noFollow = (constants as typeof constants & { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0
    let fd: number | null = null
    try {
      fd = openSync(target, constants.O_RDONLY | noFollow)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ELOOP') {
        throw new Error('待安装更新文件为符号链接，已拒绝安装')
      }
      throw new Error('已下载的安装包无法读取，请重新下载')
    }
    try {
      const opened = fstatSync(fd)
      if (!opened.isFile()) throw new Error('待安装更新文件类型异常')
      if (opened.size > MAX_INSTALLER_BYTES) throw new Error('安装包超过安全大小限制')
      // 从已打开的文件句柄计算哈希，避免 lstat 与读取之间的路径替换。
      const actualHash = await sha256OpenFd(fd)
      if (actualHash !== ready.sha256) {
        throw new Error('安装包在下载后被修改，已拒绝安装，请重新下载')
      }
      const latestStat = lstatSync(target)
      if (latestStat.isSymbolicLink() || !latestStat.isFile()) {
        throw new Error('待安装更新文件类型异常')
      }
      if (
        latestStat.size !== opened.size ||
        (opened.ino !== 0 && latestStat.ino !== opened.ino) ||
        (opened.dev !== 0 && latestStat.dev !== opened.dev)
      ) {
        throw new Error('安装包文件在验证期间发生变化，已拒绝安装，请重新下载')
      }
    } finally {
      closeSync(fd)
    }
    this.emit({ stage: 'installing', percent: 100, message: '正在启动安装程序…' })
    if (this.launcher) await this.launcher(target)
    else await defaultLaunch(target)
    this.ready = null
  }
}
