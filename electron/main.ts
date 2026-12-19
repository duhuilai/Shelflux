import { app, BrowserWindow, ipcMain, nativeImage, Notification, shell } from 'electron'
import { join, resolve, sep } from 'path'
import { writeFileSync, readFileSync, existsSync, renameSync, unlinkSync } from 'fs'
import { randomBytes } from 'crypto'
import {
  listKnownHosts,
  removeKnownHost,
  clearKnownHosts
} from './services/known-hosts'
import { testConnection, markCancelled, isCancelled, clearCancelled, destroyAllPools, resolvePort, setKeepaliveSettings, invalidateJumpEntries } from './services/ssh-pool'
import { pauseTask, resumeTask, setSpeedLimitKBs } from './services/transfer-gate'
import {
  shellConnect,
  shellWrite,
  shellResize,
  shellClose,
  closeAllShells
} from './services/shell'
import {
  sftpList,
  sftpStatCmd,
  sftpExistsCmd,
  sftpMkdir,
  sftpCreateFile,
  sftpRemove,
  sftpRename,
  sftpMove,
  sftpChmod,
  sftpSymlink,
  sftpReadlink,
  sftpCopy,
  sftpDownload,
  sftpUpload
} from './services/sftp'
import {
  localList,
  localHome,
  localMkdir,
  localCreateFile,
  localWriteFile,
  localRemove,
  localRename,
  localMove,
  localChmod,
  localChmodRecursive,
  localDirSize,
  localCopy,
  localExists,
  localStat,
  cachePathFor,
  ensureCacheDir,
  dndTempDir
} from './services/local-fs'
import { shellQuote } from './services/shell-quote'
import {
  archiveLocalCreate,
  archiveLocalExtract,
  archiveRemoteCreate,
  archiveRemoteExtract
} from './services/archive'
import {
  forwardStart,
  forwardStop,
  forwardStopAll,
  listForwards,
  getForward,
  forwardStopForMissingServers,
  sessionOpened,
  sessionClosed
} from './services/port-forward'
import {
  copyToClipboard,
  readFromClipboard,
  openWithDefaultApp,
  openWithProgram,
  openWithDialog,
  revealInFolder,
  getOpenWithApps,
  getAppInfo,
  selectImportFile,
  saveExportFile,
  selectDirectory,
  saveTextFile
} from './services/system'
import type {
  CredentialPatch,
  Server,
  ServerExportResult,
  ServerGroup,
  ServerImportResult,
  PortForwardConfig,
  SyncOptions,
  SyncPreviewEntry
} from '../src/types'
import {
  isAllowedAppNavigation,
  isExternalHttpUrl,
  isLocalAbsolutePath,
  isRemotePosixAbsolutePath,
  isTrustedIpcEvent
} from './services/ipc-security'
import {
  cancelAllHostKeyChallenges,
  resolveHostKeyChallenge,
  setHostKeyChallengeEmitter
} from './services/host-key-challenge'
import {
  clearAllCredentials,
  deleteServerCredentials,
  getCredentialFlags,
  getServerCredentials,
  migrateLegacyCredentials,
  saveServerCredentials,
  saveServerCredentialsBatch
} from './services/credential-store'
import {
  buildExportPayload,
  isSafeEntityId,
  prepareImport,
  sanitizeServerMetadata
} from './services/server-config'
import { readImportFileStrict, replaceFileAtomic } from './services/config-files'
import { UpdateService, isAllowedReleasePageUrl } from './services/updater'

let mainWindow: BrowserWindow | null = null
let updateService: UpdateService | null = null

function getUpdateService(): UpdateService {
  if (!updateService) {
    updateService = new UpdateService({
      currentVersion: app.getVersion(),
      onProgress: (event) => {
        const win = mainWindow
        if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
        win.webContents.send('update-progress', event)
      }
    })
  }
  return updateService
}

/**
 * 远端编辑缓存目标路径。渲染层可传 local 覆盖，但必须落在该服务器缓存目录内，
 * 否则被注入的渲染进程可借 sftpDownload 把远端内容写到任意本地路径（覆盖/投毒）。
 */
function cacheTarget(serverId: string, remote: string, local?: string): string {
  const dir = ensureCacheDir(serverId)
  if (!local) return cachePathFor(serverId, remote)
  const resolved = resolve(local)
  if (resolved !== dir && !resolved.startsWith(dir + sep)) {
    throw new Error('本地路径必须位于该服务器的缓存目录内')
  }
  return resolved
}

const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
function isTaskId(v: unknown): v is string {
  return typeof v === 'string' && TASK_ID_RE.test(v)
}

type ResolvedSecretFields = {
  password?: string
  privateKey?: string
  passphrase?: string
  proxyPassword?: string
}

function applyTransientCredentialPatch(
  base: ResolvedSecretFields,
  patchRaw: unknown
): ResolvedSecretFields {
  if (!patchRaw || typeof patchRaw !== 'object' || Array.isArray(patchRaw)) return base
  const p = patchRaw as Record<string, unknown>
  const next = { ...base }
  const apply = (key: keyof ResolvedSecretFields, max: number): void => {
    if (!(key in p) || p[key] === undefined) return
    const value = p[key]
    if (value === null || value === '') {
      delete next[key]
      return
    }
    if (typeof value !== 'string' || value.length > max) throw new Error('无效临时凭据')
    next[key] = value
  }
  apply('password', 64 * 1024)
  apply('privateKey', 1024 * 1024)
  apply('passphrase', 64 * 1024)
  apply('proxyPassword', 64 * 1024)
  return next
}

/** 只接受服务器元数据；真实秘密由主进程按 server.id 从系统安全存储注入。 */
function isServerLike(v: unknown): v is Server {
  return sanitizeServerMetadata(v) !== null
}

/**
 * 统一连接入口：从加密凭据库注入密码/私钥/代理密码。
 * 仅 test_connection 可传一次性 patch 覆盖（用于验证尚未保存的表单输入），
 * 其余 IPC 通道完全忽略渲染层携带的秘密字段。
 */
function resolveServerForIpc(raw: unknown, transientPatch?: unknown): Server {
  if (!isServerLike(raw)) throw new Error('无效服务器')
  const base = sanitizeServerMetadata(raw)
  if (!base) throw new Error('无效服务器')
  if (base.proxy && base.proxy.kind === 'none') base.proxy = undefined

  const stored = getServerCredentials(base.id)
  const secrets = applyTransientCredentialPatch(stored, transientPatch)
  // 认证方式必须由配置明确指定；缺少 authMode 的旧配置由应用启动迁移补齐。
  // 主进程绝不根据“恰好存了哪种秘密”去猜测认证方式。
  if (base.authMode === 'key') {
    if (secrets.privateKey) base.privateKey = secrets.privateKey
    if (secrets.passphrase) base.passphrase = secrets.passphrase
  } else if (base.authMode === 'password') {
    if (secrets.password) base.password = secrets.password
  }
  if (base.proxy && base.proxy.kind !== 'none' && base.proxy.host && secrets.proxyPassword) {
    base.proxy = { ...base.proxy, password: secrets.proxyPassword }
  }
  return base
}

/* --------- 传输队列持久化（userData/transfer-queue.json，去抖落盘） --------- */

const QUEUE_DIRECTIONS = new Set(['upload', 'download', 'delete', 'copy'])
const QUEUE_STATUSES = new Set(['running', 'paused', 'queued', 'error'])

function qStr(v: unknown, max = 1024): string {
  return typeof v === 'string' ? v.slice(0, max) : ''
}

/** 主进程二次清洗：即便渲染层被注入也不会把任意结构写进队列文件 */
function sanitizeQueueItem(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const id = qStr(o.id, 64)
  const name = qStr(o.name, 512)
  if (!id || !name || !QUEUE_DIRECTIONS.has(qStr(o.direction, 16))) return null
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)
  const status = QUEUE_STATUSES.has(qStr(o.status, 16)) ? qStr(o.status, 16) : 'paused'
  return {
    id,
    name,
    direction: qStr(o.direction, 16),
    transferred: num(o.transferred),
    total: num(o.total),
    status,
    canResume: o.canResume === true || status !== 'error',
    sourcePath: qStr(o.sourcePath),
    destPath: qStr(o.destPath),
    serverId: qStr(o.serverId, 64),
    preserveMtime: o.preserveMtime !== false
  }
}

function queueFilePath(): string {
  return join(app.getPath('userData'), 'transfer-queue.json')
}

let queueTimer: NodeJS.Timeout | null = null
let queuePending: Record<string, unknown>[] = []

function writeQueueFile(items: unknown): void {
  queuePending = Array.isArray(items)
    ? items.slice(0, 100).map(sanitizeQueueItem).filter((x): x is Record<string, unknown> => !!x)
    : []
  if (queueTimer) return
  queueTimer = setTimeout(() => {
    queueTimer = null
    flushQueueFile()
  }, 300)
}

function flushQueueFile(): void {
  try {
    writeFileSync(queueFilePath(), JSON.stringify(queuePending, null, 2))
  } catch {
    /* 落盘失败不影响运行 */
  }
}

function readQueueFile(): Record<string, unknown>[] {
  try {
    const parsed = JSON.parse(readFileSync(queueFilePath(), 'utf8'))
    return Array.isArray(parsed)
      ? parsed.map(sanitizeQueueItem).filter((x): x is Record<string, unknown> => !!x)
      : []
  } catch {
    return []
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: 'Shelflux',
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  const win = mainWindow
  const devUrl = process.env.ELECTRON_RENDERER_URL
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalHttpUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    const current = win.webContents.getURL()
    if (isAllowedAppNavigation(url, current, devUrl)) return
    event.preventDefault()
    if (isExternalHttpUrl(url)) void shell.openExternal(url)
  })
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())

  if (devUrl) {
    win.loadURL(devUrl)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
    // 窗口已销毁时不再有 UI 可以确认未知主机密钥，所有等待中的连接立即 fail-closed。
    cancelAllHostKeyChallenges()
  })
}

/** 真实检测本机 SSH Agent，不能把没有 Agent 的服务误报为可用。 */
function hasSystemSshAgent(): boolean {
  if (process.platform === 'win32') {
    // Windows OpenSSH 的默认 agent 命名管道。
    return existsSync('\\\\.\\pipe\\openssh-ssh-agent')
  }
  const sock = process.env.SSH_AUTH_SOCK
  return typeof sock === 'string' && sock.length > 0 && existsSync(sock)
}

function registerIpc() {
  // 统一发送方校验：所有 invoke 仅接受当前主窗口主 frame。
  const handleIpc = ((channel, listener) => {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!isTrustedIpcEvent(event, mainWindow?.webContents)) {
        throw new Error('拒绝未授权的 IPC 调用')
      }
      return (listener as (e: Electron.IpcMainInvokeEvent, ...a: unknown[]) => unknown)(event, ...args)
    })
  }) as typeof ipcMain.handle

  ipcMain.on('has_ssh_agent', (event) => {
    if (!isTrustedIpcEvent(event, mainWindow?.webContents)) {
      event.returnValue = false
      return
    }
    event.returnValue = hasSystemSshAgent()
  })

  // Connection settings (keepalive) synced from renderer settings store
  handleIpc(
    'set_connection_settings',
    async (_e, s: { keepaliveInterval?: number; keepaliveCount?: number }) => {
      setKeepaliveSettings({ interval: s?.keepaliveInterval, count: s?.keepaliveCount })
    }
  )

  // 凭据由主进程按服务器 ID 注入；只有测试未保存表单时可带一次性凭据补丁。
  const remoteServer = (raw: unknown, transientPatch?: unknown): Server =>
    resolveServerForIpc(raw, transientPatch)
  const jumpServer = (raw: unknown): Server | undefined =>
    raw === undefined || raw === null ? undefined : remoteServer(raw)

  handleIpc(
    'test_connection',
    async (_e, server: unknown, jump?: unknown, transientCredentials?: unknown) =>
      testConnection(remoteServer(server, transientCredentials), jumpServer(jump))
  )
  handleIpc(
    'ssh_shell_connect',
    async (_e, server: unknown, cols?: number, rows?: number, jump?: unknown) =>
      shellConnect(remoteServer(server), cols, rows, jumpServer(jump))
  )
  handleIpc('ssh_shell_write', async (_e, sessionId: string, data: string) => {
    shellWrite(sessionId, data)
  })
  handleIpc('ssh_shell_resize', async (_e, sessionId: string, cols: number, rows: number) => {
    shellResize(sessionId, cols, rows)
  })
  handleIpc('ssh_shell_close', async (_e, sessionId: string) => {
    shellClose(sessionId)
  })

  // Local shell (node-pty)
  handleIpc('local_shell_connect', async (_e, cwd?: string, cols?: number, rows?: number) => {
    const { localShellConnect } = await import('./services/local-shell')
    return localShellConnect(cwd, cols, rows)
  })
  handleIpc('local_shell_write', async (_e, sessionId: string, data: string) => {
    const { localShellWrite } = await import('./services/local-shell')
    localShellWrite(sessionId, data)
  })
  handleIpc('local_shell_resize', async (_e, sessionId: string, cols: number, rows: number) => {
    const { localShellResize } = await import('./services/local-shell')
    localShellResize(sessionId, cols, rows)
  })
  handleIpc('local_shell_close', async (_e, sessionId: string) => {
    const { localShellClose } = await import('./services/local-shell')
    localShellClose(sessionId)
  })

  // SFTP
  handleIpc('sftp_list', async (_e, server: unknown, path: string) => sftpList(remoteServer(server), path))
  handleIpc('sftp_stat', async (_e, server: unknown, path: string) => sftpStatCmd(remoteServer(server), path))
  handleIpc('sftp_exists', async (_e, server: unknown, path: string) => sftpExistsCmd(remoteServer(server), path))
  handleIpc('sftp_mkdir', async (_e, server: unknown, path: string) => sftpMkdir(remoteServer(server), path))
  handleIpc('sftp_create_file', async (_e, server: unknown, path: string) => sftpCreateFile(remoteServer(server), path))
  handleIpc('sftp_remove', async (_e, server: unknown, path: string, taskId?: string) =>
    sftpRemove(remoteServer(server), path, taskId)
  )
  handleIpc('sftp_rename', async (_e, server: unknown, from: string, to: string) =>
    sftpRename(remoteServer(server), from, to)
  )
  handleIpc(
    'sftp_move',
    async (_e, server: unknown, from: string, to: string, taskId?: string, overwrite?: boolean) =>
      sftpMove(remoteServer(server), from, to, taskId, overwrite)
  )
  handleIpc('sftp_chmod', async (_e, server: unknown, path: string, mode: number) =>
    sftpChmod(remoteServer(server), path, mode)
  )
  handleIpc('sftp_symlink', async (_e, server: unknown, target: string, linkPath: string) =>
    sftpSymlink(remoteServer(server), target, linkPath)
  )
  handleIpc('sftp_readlink', async (_e, server: unknown, path: string) => sftpReadlink(remoteServer(server), path))
  handleIpc(
    'sftp_copy',
    async (_e, server: unknown, from: string, to: string, taskId?: string, overwrite?: boolean) =>
      sftpCopy(remoteServer(server), from, to, taskId, true, overwrite === true)
  )
  handleIpc(
    'sftp_download',
    async (
      _e,
      server: unknown,
      remote: string,
      local: string,
      taskId: string,
      offset?: number,
      concurrency?: number,
      preserveMtime?: boolean,
      overwrite?: boolean
    ) => sftpDownload(remoteServer(server), remote, local, taskId, offset, concurrency, !!overwrite, !!preserveMtime)
  )
  handleIpc(
    'sftp_upload',
    async (
      _e,
      server: unknown,
      local: string,
      remote: string,
      taskId: string,
      offset?: number,
      preserveMtime?: boolean,
      concurrency?: number,
      overwrite?: boolean
    ) => sftpUpload(remoteServer(server), local, remote, taskId, offset, preserveMtime, concurrency, !!overwrite)
  )
  handleIpc('cancel_transfer', async (_e, taskId: string) => {
    markCancelled(taskId)
    // 暂停等待者必须被唤醒，否则取消要等到恢复才生效（取消与暂停语义分离但需互通）
    resumeTask(taskId)
  })

  // 真暂停 / 恢复（闸门在块边界扣住字节流，不影响续传权威偏移）
  handleIpc('transfer_pause', async (_e, taskId: string) => {
    if (isTaskId(taskId)) pauseTask(taskId)
  })
  handleIpc('transfer_resume', async (_e, taskId: string) => {
    if (isTaskId(taskId)) resumeTask(taskId)
  })
  handleIpc('set_speed_limit', async (_e, kbs: number) => {
    setSpeedLimitKBs(Number.isFinite(kbs) ? Math.max(0, Math.min(1_000_000, Math.floor(kbs))) : 0)
  })

  // 传输完成系统通知（渲染层已按设置判定是否需要，主进程只做形态校验后弹出）
  handleIpc(
    'notify_transfer_complete',
    async (
      _e,
      payload: { title?: string; body?: string; sound?: boolean }
    ) => {
      const title = typeof payload?.title === 'string' ? payload.title.slice(0, 200) : ''
      const body = typeof payload?.body === 'string' ? payload.body.slice(0, 600) : ''
      if (!title || !Notification.isSupported()) return
      new Notification({ title, body }).show()
      if (payload?.sound) shell.beep()
    }
  )

  // 传输队列持久化（渲染层清洗后的最小字段；服务器对象由渲染层按 serverId 回填，
  // 凭据绝不经此通道落盘）
  handleIpc('transfer_queue_save', async (_e, items: unknown) => {
    writeQueueFile(items)
  })
  handleIpc('transfer_queue_load', async () => readQueueFile())

  // 校验和
  handleIpc('checksum_local', async (_e, path: string, algo: string) => {
    const { localFileHash } = await import('./services/checksum')
    if (typeof path !== 'string' || !path) throw new Error('无效路径')
    return localFileHash(path, algo === 'md5' ? 'md5' : 'sha256')
  })
  handleIpc('checksum_remote', async (_e, server: unknown, path: string, algo: string) => {
    const { remoteFileHash } = await import('./services/checksum')
    if (typeof path !== 'string' || !path) throw new Error('无效路径')
    return remoteFileHash(remoteServer(server), path, algo === 'md5' ? 'md5' : 'sha256')
  })

  // 远端递归搜索（结果经 remote-search-<taskId> 事件流式回传；取消复用 cancel_transfer）
  handleIpc(
    'remote_search_start',
    async (
      _e,
      server: unknown,
      root: string,
      pattern: string,
      depth: number,
      taskId: string
    ) => {
      const resolved = remoteServer(server)
      if (!isTaskId(taskId)) throw new Error('无效任务 ID')
      if (typeof pattern !== 'string' || !pattern.trim()) throw new Error('搜索模式为空')
      if (root == null || root === '') root = '/'
      if (!isRemotePosixAbsolutePath(root)) {
        throw new Error('远端搜索路径必须是合法的 POSIX 绝对路径')
      }
      const d = Number.isFinite(depth) ? Math.max(0, Math.min(64, Math.floor(depth))) : 3
      const { remoteSearch } = await import('./services/remote-search')
      const send = (payload: unknown) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(`remote-search-${taskId}`, payload)
        }
      }
      void remoteSearch(resolved, root, pattern, d, () => isCancelled(taskId), (items) =>
        send({ items })
      )
        .then((r) => {
          send({ done: true, hits: r.hits, scanned: r.scanned })
          clearCancelled(taskId)
        })
        .catch((err: unknown) => {
          send({ error: err instanceof Error ? err.message : String(err) })
          clearCancelled(taskId)
        })
      return true
    }
  )
  handleIpc('remote_search_cancel', async (_e, taskId: string) => {
    if (isTaskId(taskId)) markCancelled(taskId)
  })

  // 批次 5 · 文件夹同步（§2.2）：比较/执行事件经 folder-sync-<taskId> 流式回传。
  // 参数全部主进程侧清洗：direction/deleteMode 枚举、路径字符串上限、条目结构校验，
  // relPath 拒绝 .. / 绝对路径等逃逸形态；服务器对象与其他 sftp 通道同等校验。
  const SYNC_DIRECTIONS = new Set(['localToRemote', 'remoteToLocal'])
  const SYNC_DELETE_MODES = new Set(['keep', 'mirror'])
  const SYNC_ACTIONS = new Set(['add', 'update', 'delete', 'skip'])

  const localPath = (v: unknown): string => (isLocalAbsolutePath(v) ? v : '')
  const remotePath = (v: unknown): string => (isRemotePosixAbsolutePath(v) ? v : '')

  const validateSyncOptions = (raw: unknown): SyncOptions => {
    const o = raw as Partial<SyncOptions> | null
    if (!o || typeof o !== 'object') throw new Error('无效同步参数')
    if (!SYNC_DIRECTIONS.has(String(o.direction))) throw new Error('无效同步方向')
    if (!SYNC_DELETE_MODES.has(String(o.deleteMode))) throw new Error('无效删除模式')
    const localDir = localPath(o.localDir)
    const remoteDir = remotePath(o.remoteDir)
    if (!localDir || !remoteDir) throw new Error('无效同步目录')
    return { direction: o.direction as SyncOptions['direction'], deleteMode: o.deleteMode as SyncOptions['deleteMode'], localDir, remoteDir }
  }

  const sanitizeSyncEntries = (
    raw: unknown,
    isSafeRelPath: (p: unknown) => p is string
  ): SyncPreviewEntry[] => {
    if (!Array.isArray(raw) || raw.length > 50000) throw new Error('无效同步条目')
    return raw.map((e) => {
      const o = e as Partial<SyncPreviewEntry> | null
      if (!o || typeof o !== 'object') throw new Error('无效同步条目')
      if (!SYNC_ACTIONS.has(String(o.action))) throw new Error('无效同步动作')
      if (!isSafeRelPath(o.path)) throw new Error(`非法同步路径: ${String(o.path).slice(0, 64)}`)
      const size = Number.isFinite(o.size) ? Math.max(0, Math.floor(Number(o.size))) : 0
      const reason = typeof o.reason === 'string' ? o.reason.slice(0, 200) : undefined
      return { path: o.path, action: o.action as SyncPreviewEntry['action'], size, reason }
    })
  }

  handleIpc(
    'sync_compare_start',
    async (_e, server: unknown, optsRaw: unknown, taskId: unknown) => {
      const resolved = remoteServer(server)
      if (!isTaskId(taskId)) throw new Error('无效任务 ID')
      const opts = validateSyncOptions(optsRaw)
      if (!existsSync(opts.localDir)) throw new Error('本地目录不存在')
      const send = (payload: unknown) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(`folder-sync-${taskId}`, payload)
        }
      }
      void (async () => {
        const { compareSync } = await import('./services/folder-sync')
        const entries = await compareSync(resolved, opts, () => isCancelled(taskId), (scanned) =>
          send({ kind: 'scanning', scanned })
        )
        send({ kind: 'plan', entries })
      })()
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err)
          send({ kind: 'done', error: /CANCELLED/i.test(msg) ? undefined : msg, cancelled: /CANCELLED/i.test(msg) ? true : undefined })
        })
        .finally(() => clearCancelled(taskId))
      return true
    }
  )

  handleIpc(
    'sync_run_start',
    async (_e, server: unknown, optsRaw: unknown, entriesRaw: unknown, taskId: unknown, confirmDeletes: unknown) => {
      const resolved = remoteServer(server)
      if (!isTaskId(taskId)) throw new Error('无效任务 ID')
      const opts = validateSyncOptions(optsRaw)
      const { isSafeRelPath } = await import('./services/folder-sync')
      const entries = sanitizeSyncEntries(entriesRaw, isSafeRelPath)
      if (!existsSync(opts.localDir)) throw new Error('本地目录不存在')
      const send = (payload: unknown) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(`folder-sync-${taskId}`, payload)
        }
      }
      void (async () => {
        const mod = await import('./services/folder-sync')
        const { deps, finish } = mod.syncRunDeps(resolved, taskId, send)
        try {
          await mod.runSync(entries, opts, deps, confirmDeletes === true, taskId)
        } catch (err) {
          send({ kind: 'done', error: err instanceof Error ? err.message : String(err) })
        } finally {
          finish()
        }
      })()
      return true
    }
  )

  handleIpc('sync_cancel', async (_e, taskId: unknown) => {
    if (!isTaskId(taskId)) return false
    markCancelled(taskId)
    const mod = await import('./services/folder-sync')
    // 在途文件传输按派生 taskId 单独唤醒（取消与暂停闸门互通由 cancel_transfer 同模式处理）
    for (const fid of mod.activeFileTaskIds(taskId)) {
      markCancelled(fid)
      resumeTask(fid)
    }
    return mod.cancelSyncRun(taskId)
  })

  // v1.2.0 · 权限与归档（对标 Transmit Get Info / Compress / Decompress）
  handleIpc('local_chmod', async (_e, path: unknown, mode: unknown) => {
    const p = localPath(path)
    if (!p) throw new Error('无效路径')
    if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
      throw new Error('无效权限')
    }
    localChmod(p, mode)
  })
  handleIpc('local_chmod_recursive', async (_e, path: unknown, mode: unknown) => {
    const p = localPath(path)
    if (!p) throw new Error('无效路径')
    if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
      throw new Error('无效权限')
    }
    await localChmodRecursive(p, mode)
  })
  handleIpc('local_dir_size', async (_e, path: unknown) => {
    const p = localPath(path)
    if (!p) throw new Error('无效路径')
    return localDirSize(p)
  })
  handleIpc('remote_chmod_recursive', async (_e, server: unknown, path: unknown, mode: unknown) => {
    const resolved = remoteServer(server)
    const p = remotePath(path)
    if (!p) throw new Error('无效路径')
    if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
      throw new Error('无效权限')
    }
    const { sshExec } = await import('./services/ssh-pool')
    const r = await sshExec(resolved, `chmod -R ${mode.toString(8)} -- ${shellQuote(p)}`, 120_000)
    if (r.code !== 0) throw new Error(`递归修改权限失败：${(r.stderr || '').trim().slice(0, 300) || `退出码 ${r.code}`}`)
  })
  handleIpc('remote_dir_size', async (_e, server: unknown, path: unknown) => {
    const resolved = remoteServer(server)
    const p = remotePath(path)
    if (!p) throw new Error('无效路径')
    const { sshExec } = await import('./services/ssh-pool')
    const r = await sshExec(resolved, `du -sk -- ${shellQuote(p)}`, 120_000)
    if (r.code !== 0) throw new Error(`目录大小统计失败：${(r.stderr || '').trim().slice(0, 300) || `退出码 ${r.code}`}`)
    const kb = Number((r.stdout || '').trim().split(/\s+/)[0])
    if (!Number.isFinite(kb)) throw new Error('目录大小解析失败（远端 du 输出异常）')
    return Math.max(0, Math.round(kb)) * 1024
  })

  const sanitizeArchiveNames = (raw: unknown): string[] => {
    if (!Array.isArray(raw) || !raw.length || raw.length > 5000) throw new Error('无效条目')
    return raw.map((n) => {
      if (
        typeof n !== 'string' ||
        !n ||
        n.length > 255 ||
        n === '.' ||
        n === '..' ||
        n.includes('/') ||
        n.includes('\\') ||
        n.includes('\0')
      ) {
        throw new Error('条目名无效')
      }
      return n
    })
  }

  handleIpc(
    'archive_local_create',
    async (_e, parentDir: unknown, names: unknown, dest: unknown) => {
      const dir = localPath(parentDir)
      const out = localPath(dest)
      if (!dir || !out) throw new Error('无效路径')
      await archiveLocalCreate(dir, sanitizeArchiveNames(names), out)
    }
  )
  handleIpc('archive_local_extract', async (_e, archive: unknown, destDir: unknown) => {
    const a = localPath(archive)
    const d = localPath(destDir)
    if (!a || !d) throw new Error('无效路径')
    await archiveLocalExtract(a, d)
  })
  handleIpc(
    'archive_remote_create',
    async (_e, server: unknown, parentDir: unknown, names: unknown, dest: unknown) => {
      const resolved = remoteServer(server)
      const dir = remotePath(parentDir)
      const out = remotePath(dest)
      if (!dir || !out) throw new Error('无效路径')
      await archiveRemoteCreate(resolved, dir, sanitizeArchiveNames(names), out)
    }
  )
  handleIpc('archive_remote_extract', async (_e, server: unknown, archive: unknown, destDir: unknown) => {
    const resolved = remoteServer(server)
    const a = remotePath(archive)
    const d = remotePath(destDir)
    if (!a || !d) throw new Error('无效路径')
    await archiveRemoteExtract(resolved, a, d)
  })

  // 拖出到系统（Finder）：dragstart 手势内同步调用；主进程校验路径存在
  ipcMain.on('start_drag', (e, files: unknown) => {
    try {
      if (!isTrustedIpcEvent(e, mainWindow?.webContents)) {
        e.returnValue = false
        return
      }
      if (!Array.isArray(files) || !files.length || files.length > 32) {
        e.returnValue = false
        return
      }
      const paths: string[] = []
      for (const f of files) {
        if (!isLocalAbsolutePath(f) || !existsSync(f)) continue
        paths.push(f)
      }
      if (!paths.length) {
        e.returnValue = false
        return
      }
      const win = mainWindow
      if (!win) {
        e.returnValue = false
        return
      }
        void (async () => {
          let icon: import('electron').NativeImage | undefined
          try {
            const img = await app.getFileIcon(paths[0], { size: 'normal' })
            icon = img.isEmpty() ? undefined : img
          } catch {
            /* 取不到图标用默认 */
          }
          try {
            win.webContents.startDrag({
              file: paths[0],
              files: paths,
              icon: icon ?? nativeImage.createEmpty()
            })
          } catch {
            /* 拖拽手势已结束（如远端文件异步下载后），忽略 */
          }
        })()
      e.returnValue = true
    } catch {
      e.returnValue = false
    }
  })

  // 批次 4 · 缩略图 / QuickLook 预览（路径校验在主进程完成；缓存 key 限定 32 位十六进制，不逃逸）
  handleIpc('thumb_local', async (_e, path: string, mtime: number, size: number) => {
    const { localThumb } = await import('./services/thumb')
    if (!localPath(path)) throw new Error('无效路径')
    return localThumb(path, Number(mtime) || 0, Number(size) || 0)
  })
  handleIpc(
    'thumb_remote',
    async (_e, server: unknown, path: string, mtime: number, size: number) => {
      const { remoteThumb } = await import('./services/thumb')
      if (!remotePath(path)) throw new Error('无效路径')
      return remoteThumb(remoteServer(server), path, Number(mtime) || 0, Number(size) || 0)
    }
  )
  handleIpc('preview_text_local', async (_e, path: string) => {
    const { localTextHead } = await import('./services/preview')
    if (!localPath(path)) throw new Error('无效路径')
    return localTextHead(path)
  })
  handleIpc('preview_text_remote', async (_e, server: unknown, path: string) => {
    const { remoteTextHead } = await import('./services/preview')
    if (!remotePath(path)) throw new Error('无效路径')
    return remoteTextHead(remoteServer(server), path)
  })
  handleIpc('preview_image_local', async (_e, path: string) => {
    const { localImagePreview } = await import('./services/preview')
    if (!localPath(path)) throw new Error('无效路径')
    return localImagePreview(path)
  })
  handleIpc('preview_image_remote', async (_e, server: unknown, path: string) => {
    const { remoteImagePreview } = await import('./services/preview')
    if (!remotePath(path)) throw new Error('无效路径')
    return remoteImagePreview(remoteServer(server), path)
  })
  handleIpc('quicklook_open', async (_e, server: unknown, path: string) => {
    const { quicklookOpen } = await import('./services/thumb')
    if (server === null || server === undefined) {
      if (!localPath(path)) throw new Error('无效路径')
      return quicklookOpen(null, path)
    }
    if (!remotePath(path)) throw new Error('无效路径')
    return quicklookOpen(remoteServer(server), path)
  })

  // Local FS
  handleIpc('local_list', async (_e, path: string) => {
    if (!localPath(path)) throw new Error('无效路径')
    return localList(path)
  })
  handleIpc('local_home', async () => localHome())
  // 拖出到系统用临时目录（固定路径，无入参；渲染进程只读不写任意路径）
  handleIpc('dnd_temp_dir', async () => dndTempDir())
  handleIpc('local_mkdir', async (_e, path: string) => {
    if (!localPath(path)) throw new Error('无效路径')
    return localMkdir(path)
  })
  handleIpc('local_create_file', async (_e, path: string) => {
    if (!localPath(path)) throw new Error('无效路径')
    return localCreateFile(path)
  })
  handleIpc('local_write_file', async (_e, path: string, data: number[]) => {
    if (!localPath(path)) throw new Error('无效路径')
    return localWriteFile(path, data)
  })
  handleIpc('local_remove', async (_e, path: string, taskId?: string) => {
    if (!localPath(path)) throw new Error('无效路径')
    return localRemove(path, taskId)
  })
  handleIpc('local_rename', async (_e, from: string, to: string) => {
    if (!localPath(from) || !localPath(to)) throw new Error('无效路径')
    return localRename(from, to)
  })
  handleIpc('local_move', async (_e, from: string, to: string, overwrite?: boolean) => {
    if (!localPath(from) || !localPath(to)) throw new Error('无效路径')
    return localMove(from, to, overwrite)
  })
  handleIpc('local_copy', async (_e, from: string, to: string, overwrite?: boolean) => {
    if (!localPath(from) || !localPath(to)) throw new Error('无效路径')
    return localCopy(from, to, undefined, overwrite === true)
  })
  handleIpc('local_exists', async (_e, path: string) => {
    if (!localPath(path)) throw new Error('无效路径')
    return localExists(path)
  })
  handleIpc('local_stat', async (_e, path: string) => {
    if (!localPath(path)) throw new Error('无效路径')
    return localStat(path)
  })

  // Known hosts
  handleIpc('known_hosts_list', async () => listKnownHosts())
  handleIpc(
    'known_hosts_remove',
    async (_e, host: unknown, port: unknown, keyType?: unknown) => {
      if (
        typeof host !== 'string' ||
        !host ||
        host.length > 255 ||
        typeof port !== 'number' ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535
      ) {
        throw new Error('参数无效')
      }
      const kt = typeof keyType === 'string' && keyType.trim() ? keyType.trim() : undefined
      removeKnownHost(host, port, kt)
    }
  )
  handleIpc('known_hosts_clear', async () => clearKnownHosts())
  handleIpc('pool_invalidate_jump', async (_e, jumpServerId: unknown) => {
    if (typeof jumpServerId !== 'string' || !jumpServerId || jumpServerId.length > 64) return 0
    return invalidateJumpEntries(jumpServerId)
  })
  // 渲染层不能提交任意 host/fingerprint；只能确认主进程签发的一次性挑战。
  handleIpc('known_hosts_trust', async (_e, challengeId: unknown, trust: unknown) =>
    resolveHostKeyChallenge(challengeId, trust)
  )

  // SSH tunnels (port forwarding)
  handleIpc(
    'forward_start',
    async (_e, server: unknown, config: PortForwardConfig, owner?: 'global' | 'session') =>
      forwardStart(remoteServer(server), config, owner)
  )
  handleIpc('forward_stop', async (_e, id: string) => {
    await forwardStop(id)
  })
  handleIpc('forward_list', async () => listForwards())
  handleIpc('forward_get', async (_e, id: string) => getForward(id))
  handleIpc('forward_stop_all', async (_e, serverId?: string) => {
    await forwardStopAll(serverId)
  })
  handleIpc('forward_gc', async (_e, validServerIds: string[]) => {
    forwardStopForMissingServers(new Set(validServerIds))
  })
  // Session-bound tunnels: fired when a shell/SFTP tab opens or closes.
  handleIpc('tunnel_session_opened', async (_e, server: unknown) => {
    await sessionOpened(remoteServer(server))
  })
  handleIpc('tunnel_session_closed', async (_e, serverId: string) => {
    await sessionClosed(serverId)
  })

  // System
  handleIpc('open_with_default_app', async (_e, path: string) => openWithDefaultApp(path))
  handleIpc('open_with_program', async (_e, filePath: string, programPath: string) =>
    openWithProgram(filePath, programPath)
  )
  handleIpc('open_with_dialog', async (_e, path: string) => {
    const { log } = await import('./services/logger')
    log('IPC open_with_dialog', path)
    const result = await openWithDialog(path)
    log('IPC open_with_dialog result', result)
    return result
  })
  handleIpc('reveal_in_folder', async (_e, path: string) => revealInFolder(path))
  handleIpc('get_open_with_apps', async (_e, extension: string, force?: boolean) =>
    getOpenWithApps(extension, !!force)
  )
  handleIpc(
    'get_file_icon',
    async (_e, kind: 'file' | 'dir' | 'symlink', name: string) => {
      const { getFileIconDataUrl } = await import('./services/file-icon')
      return getFileIconDataUrl(kind, name)
    }
  )
  handleIpc('copy_to_clipboard', async (_e, text: string) => copyToClipboard(text))
  handleIpc('read_from_clipboard', async () => readFromClipboard())
  handleIpc('get_app_info', async () => getAppInfo())
  handleIpc('net_diagnostics', async (_e, host: string, port?: number) => {
    const { netDiagnostics } = await import('./services/launchd-bridge')
    return netDiagnostics(host, port || 22)
  })
  handleIpc('app_diagnostics', async (_e, host: unknown, port?: unknown, errText?: unknown) => {
    const h = typeof host === 'string' && host.trim() ? host.trim().slice(0, 200) : ''
    if (!h) throw new Error('无效主机')
    const p =
      typeof port === 'number' && Number.isFinite(port) && port > 0 && port < 65536 ? Math.floor(port) : 22
    const { appDiagnostics } = await import('./services/diagnostics')
    return appDiagnostics(h, p, typeof errText === 'string' ? errText : '')
  })
  handleIpc('open_app_log_dir', async () => {
    const { openAppLogDir } = await import('./services/diagnostics')
    await openAppLogDir()
  })
  handleIpc('read_recent_logs', async (_e, lines?: unknown) => {
    const n = typeof lines === 'number' && Number.isFinite(lines) ? Math.min(2000, Math.max(50, Math.floor(lines))) : 500
    const { readRecentLogs } = await import('./services/diagnostics')
    return readRecentLogs(n)
  })

  // Remote file open helpers — download, open, then watch + auto-upload on save
  handleIpc('open_remote_file', async (_e, server: unknown, remote: string, local?: string, taskId?: unknown) => {
    const resolved = remoteServer(server)
    const { sftpDownload } = await import('./services/sftp')
    const { openWithDefaultApp } = await import('./services/system')
    const { startRemoteFileWatch } = await import('./services/file-watch')
    const { log } = await import('./services/logger')
    // 统一用 server.id 生成缓存；local 覆盖必须落在缓存目录内
    const target = cacheTarget(resolved.id, remote, local)
    const tid = typeof taskId === 'string' && taskId.length > 0 && taskId.length <= 64 ? taskId : `open-${Date.now()}`
    log('open_remote_file', remote, '->', target)
    await sftpDownload(resolved, remote, target, tid, 0, 3, true, true)
    void openWithDefaultApp(target)
    startRemoteFileWatch(resolved, remote, target)
    return target
  })
  handleIpc(
    'open_remote_file_with',
    async (_e, server: unknown, remote: string, local: string, program: string, taskId?: unknown) => {
      const resolved = remoteServer(server)
      const { sftpDownload } = await import('./services/sftp')
      const { openWithProgram } = await import('./services/system')
      const { startRemoteFileWatch } = await import('./services/file-watch')
      const { log } = await import('./services/logger')
      const tid = typeof taskId === 'string' && taskId.length > 0 && taskId.length <= 64 ? taskId : `open-${Date.now()}`
      // 空 local 表示由主进程按 remote 哈希生成缓存路径；非空则校验在缓存目录内
      const target = cacheTarget(resolved.id, remote, local)
      log('open_remote_file_with', remote, '->', target, 'program', program)
      await sftpDownload(resolved, remote, target, tid, 0, 3, true, true)
      await openWithProgram(target, program)
      startRemoteFileWatch(resolved, remote, target)
      return target
    }
  )

  // 凭据存取（渲染层只拿到“是否已保存”的标志，永远不读取已保存秘密）
  handleIpc('credentials_flags', async (_e, id: unknown) => {
    if (!isSafeEntityId(id)) throw new Error('无效服务器 ID')
    return getCredentialFlags(id)
  })
  handleIpc('credentials_save', async (_e, id: unknown, patch: unknown) => {
    if (!isSafeEntityId(id)) throw new Error('无效服务器 ID')
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('无效凭据')
    return saveServerCredentials(id, patch as CredentialPatch)
  })
  handleIpc('credentials_delete', async (_e, id: unknown) => {
    if (!isSafeEntityId(id)) throw new Error('无效服务器 ID')
    return deleteServerCredentials(id)
  })
  handleIpc('credentials_clear_all', async () => {
    clearAllCredentials()
  })
  handleIpc('credentials_migrate_legacy', async (_e, entries: unknown) => {
    if (!Array.isArray(entries) || entries.length > 100000) throw new Error('迁移数据格式无效')
    return migrateLegacyCredentials(entries as Parameters<typeof migrateLegacyCredentials>[0])
  })

  // 导入导出全部在主进程完成：渲染层不能指定任意文件路径，也不能经 IPC 获取已保存秘密。
  const approvedWrite = new Set<string>()
  handleIpc(
    'servers_export',
    async (_e, groupsRaw: unknown, serversRaw: unknown, includeSecrets: unknown): Promise<ServerExportResult> => {
      const p = await saveExportFile('shelflux-servers.json')
      if (!p) return { cancelled: true }
      const withSecrets = includeSecrets === true
      const payload = buildExportPayload(groupsRaw, serversRaw, withSecrets, (id) =>
        withSecrets ? getServerCredentials(id) : {}
      )
      const tmp = `${p}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
      try {
        writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 })
        replaceFileAtomic(tmp, p)
      } finally {
        if (existsSync(tmp)) {
          try {
            unlinkSync(tmp)
          } catch {
            /* ignore cleanup failure */
          }
        }
      }
      return {
        cancelled: false,
        path: p,
        groups: payload.groups.length,
        servers: payload.servers.length,
        includeSecrets: withSecrets
      }
    }
  )
  handleIpc(
    'servers_import',
    async (_e, existingGroupIdsRaw: unknown, existingServerIdsRaw: unknown): Promise<ServerImportResult> => {
      const groupIds = new Set(
        Array.isArray(existingGroupIdsRaw)
          ? existingGroupIdsRaw.filter((id): id is string => isSafeEntityId(id))
          : []
      )
      const serverIds = new Set(
        Array.isArray(existingServerIdsRaw)
          ? existingServerIdsRaw.filter((id): id is string => isSafeEntityId(id))
          : []
      )
      const p = await selectImportFile()
      if (!p) return { cancelled: true, groups: [], servers: [], counts: { groups: 0, servers: 0 } }
      const text = readImportFileStrict(p)
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new Error('导入文件不是有效的 JSON')
      }
      const prepared = prepareImport(parsed, groupIds, serverIds)
      // 凭据加密写入失败时直接抛错，不向渲染层返回“导入成功”。
      if (prepared.credentials.length) saveServerCredentialsBatch(prepared.credentials)
      return {
        cancelled: false,
        groups: prepared.groups,
        servers: prepared.servers,
        counts: { groups: prepared.groups.length, servers: prepared.servers.length }
      }
    }
  )

  // Directory picker (settings · log directory)
  handleIpc('select_directory', async () => selectDirectory())

  // Plain-text export (terminal scrollback): same one-shot dialog approval as JSON
  handleIpc('save_text_file', async (_e, defaultName: string) => {
    const p = await saveTextFile(String(defaultName || 'export.txt'))
    if (p) approvedWrite.add(p)
    return p
  })
  handleIpc('write_text_file', async (_e, path: string, content: string) => {
    if (!approvedWrite.has(path)) throw new Error('该路径未经导出对话框选择，拒绝写入')
    approvedWrite.delete(path)
    if (typeof content !== 'string') throw new Error('导出内容必须是文本')
    writeFileSync(path, content, 'utf8')
  })

  // Session logging (per shell session; keyed by sessionId for future panes)
  handleIpc(
    'session_log_start',
    async (_e, sessionId: string, host: string, logDirectory?: string) => {
      const { startSessionLog } = await import('./services/session-log')
      return startSessionLog(sessionId, host, logDirectory)
    }
  )
  handleIpc('session_log_stop', async (_e, sessionId: string) => {
    const { stopSessionLog } = await import('./services/session-log')
    await stopSessionLog(sessionId)
  })
  handleIpc('session_log_open_dir', async (_e, sessionId?: string) => {
    const { openSessionLogDir } = await import('./services/session-log')
    await openSessionLogDir(sessionId)
  })

  // 自动更新只固定访问 duhuilai/Shelflux 的 GitHub 正式发布，并在安装前校验 SHA-256。
  handleIpc('check_update', async () => getUpdateService().check())
  handleIpc('download_update', async () => getUpdateService().download())
  handleIpc('install_update', async () => getUpdateService().install())
  handleIpc('open_update_release', async (_e, rawUrl: unknown) => {
    if (typeof rawUrl !== 'string' || !isAllowedReleasePageUrl(rawUrl)) {
      throw new Error('只允许打开 Shelflux 官方发布页面')
    }
    await shell.openExternal(rawUrl)
  })
}

app.whenReady().then(() => {
  setHostKeyChallengeEmitter((challenge) => {
    const win = mainWindow
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
      throw new Error('没有可用于确认主机密钥的窗口')
    }
    win.webContents.send('host-key-challenge', challenge)
  })
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  void forwardStopAll()
  closeAllShells()
  destroyAllPools()
  void import('./services/file-watch').then((m) => m.stopAllRemoteFileWatches())
  void import('./services/local-shell').then((m) => m.closeAllLocalShells())
  void import('./services/session-log').then((m) => m.closeAllSessionLogs())
  void import('./services/ssh-system').then((m) => { m.stopAllCachedTunnels(); m.stopAllCachedRelays() }).catch(() => {})
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  cancelAllHostKeyChallenges()
  if (queueTimer) {
    clearTimeout(queueTimer)
    queueTimer = null
  }
  flushQueueFile()
  void forwardStopAll()
  closeAllShells()
  destroyAllPools()
  void import('./services/file-watch').then((m) => m.stopAllRemoteFileWatches())
  void import('./services/local-shell').then((m) => m.closeAllLocalShells())
  void import('./services/session-log').then((m) => m.closeAllSessionLogs())
  void import('./services/ssh-system')
    .then((m) => {
      m.stopAllCachedTunnels()
      m.cleanupCredentialFiles()
    })
    .catch(() => {})
})
