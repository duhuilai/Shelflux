import { app, BrowserWindow, ipcMain, nativeImage, Notification, shell } from 'electron'
import { join, resolve, sep } from 'path'
import { writeFileSync, readFileSync, existsSync } from 'fs'
import {
  listKnownHosts,
  removeKnownHost,
  clearKnownHosts,
  trustHost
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
import type { Server, PortForwardConfig, SyncOptions, SyncPreviewEntry } from '../src/types'

let mainWindow: BrowserWindow | null = null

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
      sandbox: false
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function registerIpc() {
  // Connection settings (keepalive) synced from renderer settings store
  ipcMain.handle(
    'set_connection_settings',
    async (_e, s: { keepaliveInterval?: number; keepaliveCount?: number }) => {
      setKeepaliveSettings({ interval: s?.keepaliveInterval, count: s?.keepaliveCount })
    }
  )

  // Connection
  // jump 由渲染进程按 jumpServerId 解析后传入（服务器凭据只存在渲染端存储）；
  // 基本形态校验，防止把明显畸形的对象透传到 ssh 连接构造。
  const isServerLike = (v: unknown): v is Server =>
    !!v && typeof v === 'object' && typeof (v as Server).host === 'string' && !!(v as Server).id

  ipcMain.handle('test_connection', async (_e, server: Server, jump?: Server) =>
    testConnection(server, isServerLike(jump) ? jump : undefined)
  )
  ipcMain.handle(
    'ssh_shell_connect',
    async (_e, server: Server, cols?: number, rows?: number, jump?: Server) =>
      shellConnect(server, cols, rows, isServerLike(jump) ? jump : undefined)
  )
  ipcMain.handle('ssh_shell_write', async (_e, sessionId: string, data: string) => {
    shellWrite(sessionId, data)
  })
  ipcMain.handle('ssh_shell_resize', async (_e, sessionId: string, cols: number, rows: number) => {
    shellResize(sessionId, cols, rows)
  })
  ipcMain.handle('ssh_shell_close', async (_e, sessionId: string) => {
    shellClose(sessionId)
  })

  // Local shell (node-pty)
  ipcMain.handle('local_shell_connect', async (_e, cwd?: string, cols?: number, rows?: number) => {
    const { localShellConnect } = await import('./services/local-shell')
    return localShellConnect(cwd, cols, rows)
  })
  ipcMain.handle('local_shell_write', async (_e, sessionId: string, data: string) => {
    const { localShellWrite } = await import('./services/local-shell')
    localShellWrite(sessionId, data)
  })
  ipcMain.handle('local_shell_resize', async (_e, sessionId: string, cols: number, rows: number) => {
    const { localShellResize } = await import('./services/local-shell')
    localShellResize(sessionId, cols, rows)
  })
  ipcMain.handle('local_shell_close', async (_e, sessionId: string) => {
    const { localShellClose } = await import('./services/local-shell')
    localShellClose(sessionId)
  })

  // SFTP
  ipcMain.handle('sftp_list', async (_e, server: Server, path: string) => sftpList(server, path))
  ipcMain.handle('sftp_stat', async (_e, server: Server, path: string) => sftpStatCmd(server, path))
  ipcMain.handle('sftp_exists', async (_e, server: Server, path: string) => sftpExistsCmd(server, path))
  ipcMain.handle('sftp_mkdir', async (_e, server: Server, path: string) => sftpMkdir(server, path))
  ipcMain.handle('sftp_create_file', async (_e, server: Server, path: string) => sftpCreateFile(server, path))
  ipcMain.handle('sftp_remove', async (_e, server: Server, path: string, taskId?: string) =>
    sftpRemove(server, path, taskId)
  )
  ipcMain.handle('sftp_rename', async (_e, server: Server, from: string, to: string) =>
    sftpRename(server, from, to)
  )
  ipcMain.handle(
    'sftp_move',
    async (_e, server: Server, from: string, to: string, taskId?: string, overwrite?: boolean) =>
      sftpMove(server, from, to, taskId, overwrite)
  )
  ipcMain.handle('sftp_chmod', async (_e, server: Server, path: string, mode: number) =>
    sftpChmod(server, path, mode)
  )
  ipcMain.handle('sftp_symlink', async (_e, server: Server, target: string, linkPath: string) =>
    sftpSymlink(server, target, linkPath)
  )
  ipcMain.handle('sftp_readlink', async (_e, server: Server, path: string) => sftpReadlink(server, path))
  ipcMain.handle('sftp_copy', async (_e, server: Server, from: string, to: string, taskId?: string) =>
    sftpCopy(server, from, to, taskId)
  )
  ipcMain.handle(
    'sftp_download',
    async (
      _e,
      server: Server,
      remote: string,
      local: string,
      taskId: string,
      offset?: number,
      concurrency?: number,
      preserveMtime?: boolean,
      overwrite?: boolean
    ) => sftpDownload(server, remote, local, taskId, offset, concurrency, !!overwrite, !!preserveMtime)
  )
  ipcMain.handle(
    'sftp_upload',
    async (
      _e,
      server: Server,
      local: string,
      remote: string,
      taskId: string,
      offset?: number,
      preserveMtime?: boolean,
      concurrency?: number,
      overwrite?: boolean
    ) => sftpUpload(server, local, remote, taskId, offset, preserveMtime, concurrency, !!overwrite)
  )
  ipcMain.handle('cancel_transfer', async (_e, taskId: string) => {
    markCancelled(taskId)
    // 暂停等待者必须被唤醒，否则取消要等到恢复才生效（取消与暂停语义分离但需互通）
    resumeTask(taskId)
  })

  // 真暂停 / 恢复（闸门在块边界扣住字节流，不影响续传权威偏移）
  ipcMain.handle('transfer_pause', async (_e, taskId: string) => {
    if (isTaskId(taskId)) pauseTask(taskId)
  })
  ipcMain.handle('transfer_resume', async (_e, taskId: string) => {
    if (isTaskId(taskId)) resumeTask(taskId)
  })
  ipcMain.handle('set_speed_limit', async (_e, kbs: number) => {
    setSpeedLimitKBs(Number.isFinite(kbs) ? Math.max(0, Math.min(1_000_000, Math.floor(kbs))) : 0)
  })

  // 传输完成系统通知（渲染层已按设置判定是否需要，主进程只做形态校验后弹出）
  ipcMain.handle(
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
  ipcMain.handle('transfer_queue_save', async (_e, items: unknown) => {
    writeQueueFile(items)
  })
  ipcMain.handle('transfer_queue_load', async () => readQueueFile())

  // 校验和
  ipcMain.handle('checksum_local', async (_e, path: string, algo: string) => {
    const { localFileHash } = await import('./services/checksum')
    if (typeof path !== 'string' || !path) throw new Error('无效路径')
    return localFileHash(path, algo === 'md5' ? 'md5' : 'sha256')
  })
  ipcMain.handle('checksum_remote', async (_e, server: Server, path: string, algo: string) => {
    const { remoteFileHash } = await import('./services/checksum')
    if (!isServerLike(server)) throw new Error('无效服务器')
    if (typeof path !== 'string' || !path) throw new Error('无效路径')
    return remoteFileHash(server, path, algo === 'md5' ? 'md5' : 'sha256')
  })

  // 远端递归搜索（结果经 remote-search-<taskId> 事件流式回传；取消复用 cancel_transfer）
  ipcMain.handle(
    'remote_search_start',
    async (
      _e,
      server: Server,
      root: string,
      pattern: string,
      depth: number,
      taskId: string
    ) => {
      if (!isServerLike(server)) throw new Error('无效服务器')
      if (!isTaskId(taskId)) throw new Error('无效任务 ID')
      if (typeof pattern !== 'string' || !pattern.trim()) throw new Error('搜索模式为空')
      if (typeof root !== 'string' || !root) root = '/'
      const d = Number.isFinite(depth) ? Math.max(0, Math.min(64, Math.floor(depth))) : 3
      const { remoteSearch } = await import('./services/remote-search')
      const send = (payload: unknown) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(`remote-search-${taskId}`, payload)
        }
      }
      void remoteSearch(server, root, pattern, d, () => isCancelled(taskId), (items) =>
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
  ipcMain.handle('remote_search_cancel', async (_e, taskId: string) => {
    if (isTaskId(taskId)) markCancelled(taskId)
  })

  // 批次 5 · 文件夹同步（§2.2）：比较/执行事件经 folder-sync-<taskId> 流式回传。
  // 参数全部主进程侧清洗：direction/deleteMode 枚举、路径字符串上限、条目结构校验，
  // relPath 拒绝 .. / 绝对路径等逃逸形态；服务器对象与其他 sftp 通道同等校验。
  const SYNC_DIRECTIONS = new Set(['localToRemote', 'remoteToLocal'])
  const SYNC_DELETE_MODES = new Set(['keep', 'mirror'])
  const SYNC_ACTIONS = new Set(['add', 'update', 'delete', 'skip'])

  const qPath = (v: unknown): string =>
    typeof v === 'string' && v.startsWith('/') && v.length <= 1024 && !v.includes('\0') ? v : ''

  const validateSyncOptions = (raw: unknown): SyncOptions => {
    const o = raw as Partial<SyncOptions> | null
    if (!o || typeof o !== 'object') throw new Error('无效同步参数')
    if (!SYNC_DIRECTIONS.has(String(o.direction))) throw new Error('无效同步方向')
    if (!SYNC_DELETE_MODES.has(String(o.deleteMode))) throw new Error('无效删除模式')
    const localDir = qPath(o.localDir)
    const remoteDir = qPath(o.remoteDir)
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

  ipcMain.handle(
    'sync_compare_start',
    async (_e, server: unknown, optsRaw: unknown, taskId: unknown) => {
      if (!isServerLike(server)) throw new Error('无效服务器')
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
        const entries = await compareSync(server, opts, () => isCancelled(taskId), (scanned) =>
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

  ipcMain.handle(
    'sync_run_start',
    async (_e, server: unknown, optsRaw: unknown, entriesRaw: unknown, taskId: unknown, confirmDeletes: unknown) => {
      if (!isServerLike(server)) throw new Error('无效服务器')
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
        const { deps, finish } = mod.syncRunDeps(server, taskId, send)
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

  ipcMain.handle('sync_cancel', async (_e, taskId: unknown) => {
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
  ipcMain.handle('local_chmod', async (_e, path: unknown, mode: unknown) => {
    const p = qPath(path)
    if (!p) throw new Error('无效路径')
    if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
      throw new Error('无效权限')
    }
    localChmod(p, mode)
  })
  ipcMain.handle('local_chmod_recursive', async (_e, path: unknown, mode: unknown) => {
    const p = qPath(path)
    if (!p) throw new Error('无效路径')
    if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
      throw new Error('无效权限')
    }
    await localChmodRecursive(p, mode)
  })
  ipcMain.handle('local_dir_size', async (_e, path: unknown) => {
    const p = qPath(path)
    if (!p) throw new Error('无效路径')
    return localDirSize(p)
  })
  ipcMain.handle('remote_chmod_recursive', async (_e, server: unknown, path: unknown, mode: unknown) => {
    if (!isServerLike(server)) throw new Error('无效服务器')
    const p = qPath(path)
    if (!p) throw new Error('无效路径')
    if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
      throw new Error('无效权限')
    }
    const { sshExec } = await import('./services/ssh-pool')
    const r = await sshExec(server, `chmod -R ${mode.toString(8)} -- ${shellQuote(p)}`, 120_000)
    if (r.code !== 0) throw new Error(`递归修改权限失败：${(r.stderr || '').trim().slice(0, 300) || `退出码 ${r.code}`}`)
  })
  ipcMain.handle('remote_dir_size', async (_e, server: unknown, path: unknown) => {
    if (!isServerLike(server)) throw new Error('无效服务器')
    const p = qPath(path)
    if (!p) throw new Error('无效路径')
    const { sshExec } = await import('./services/ssh-pool')
    const r = await sshExec(server, `du -sk -- ${shellQuote(p)}`, 120_000)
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

  ipcMain.handle(
    'archive_local_create',
    async (_e, parentDir: unknown, names: unknown, dest: unknown) => {
      const dir = qPath(parentDir)
      const out = qPath(dest)
      if (!dir || !out) throw new Error('无效路径')
      await archiveLocalCreate(dir, sanitizeArchiveNames(names), out)
    }
  )
  ipcMain.handle('archive_local_extract', async (_e, archive: unknown, destDir: unknown) => {
    const a = qPath(archive)
    const d = qPath(destDir)
    if (!a || !d) throw new Error('无效路径')
    await archiveLocalExtract(a, d)
  })
  ipcMain.handle(
    'archive_remote_create',
    async (_e, server: unknown, parentDir: unknown, names: unknown, dest: unknown) => {
      if (!isServerLike(server)) throw new Error('无效服务器')
      const dir = qPath(parentDir)
      const out = qPath(dest)
      if (!dir || !out) throw new Error('无效路径')
      await archiveRemoteCreate(server, dir, sanitizeArchiveNames(names), out)
    }
  )
  ipcMain.handle('archive_remote_extract', async (_e, server: unknown, archive: unknown, destDir: unknown) => {
    if (!isServerLike(server)) throw new Error('无效服务器')
    const a = qPath(archive)
    const d = qPath(destDir)
    if (!a || !d) throw new Error('无效路径')
    await archiveRemoteExtract(server, a, d)
  })

  // 拖出到系统（Finder）：dragstart 手势内同步调用；主进程校验路径存在
  ipcMain.on('start_drag', (e, files: unknown) => {
    try {
      if (!Array.isArray(files) || !files.length || files.length > 32) {
        e.returnValue = false
        return
      }
      const paths: string[] = []
      for (const f of files) {
        if (typeof f !== 'string' || !f.startsWith('/') || f.length > 1024 || !existsSync(f)) continue
        paths.push(f)
      }
      if (!paths.length) {
        e.returnValue = false
        return
      }
      const win = BrowserWindow.fromWebContents(e.sender)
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
  ipcMain.handle('thumb_local', async (_e, path: string, mtime: number, size: number) => {
    const { localThumb } = await import('./services/thumb')
    return localThumb(path, Number(mtime) || 0, Number(size) || 0)
  })
  ipcMain.handle(
    'thumb_remote',
    async (_e, server: Server, path: string, mtime: number, size: number) => {
      const { remoteThumb } = await import('./services/thumb')
      if (!isServerLike(server)) throw new Error('无效服务器')
      return remoteThumb(server, path, Number(mtime) || 0, Number(size) || 0)
    }
  )
  ipcMain.handle('preview_text_local', async (_e, path: string) => {
    const { localTextHead } = await import('./services/preview')
    return localTextHead(path)
  })
  ipcMain.handle('preview_text_remote', async (_e, server: Server, path: string) => {
    const { remoteTextHead } = await import('./services/preview')
    if (!isServerLike(server)) throw new Error('无效服务器')
    return remoteTextHead(server, path)
  })
  ipcMain.handle('preview_image_local', async (_e, path: string) => {
    const { localImagePreview } = await import('./services/preview')
    return localImagePreview(path)
  })
  ipcMain.handle('preview_image_remote', async (_e, server: Server, path: string) => {
    const { remoteImagePreview } = await import('./services/preview')
    if (!isServerLike(server)) throw new Error('无效服务器')
    return remoteImagePreview(server, path)
  })
  ipcMain.handle('quicklook_open', async (_e, server: Server | null, path: string) => {
    const { quicklookOpen } = await import('./services/thumb')
    if (server !== null && !isServerLike(server)) throw new Error('无效服务器')
    return quicklookOpen(server ?? null, path)
  })

  // Local FS
  ipcMain.handle('local_list', async (_e, path: string) => localList(path))
  ipcMain.handle('local_home', async () => localHome())
  // 拖出到系统用临时目录（固定路径，无入参；渲染进程只读不写任意路径）
  ipcMain.handle('dnd_temp_dir', async () => dndTempDir())
  ipcMain.handle('local_mkdir', async (_e, path: string) => localMkdir(path))
  ipcMain.handle('local_create_file', async (_e, path: string) => localCreateFile(path))
  ipcMain.handle('local_write_file', async (_e, path: string, data: number[]) => localWriteFile(path, data))
  ipcMain.handle('local_remove', async (_e, path: string, taskId?: string) => localRemove(path, taskId))
  ipcMain.handle('local_rename', async (_e, from: string, to: string) => localRename(from, to))
  ipcMain.handle('local_move', async (_e, from: string, to: string, overwrite?: boolean) =>
    localMove(from, to, overwrite)
  )
  ipcMain.handle('local_copy', async (_e, from: string, to: string) => localCopy(from, to))
  ipcMain.handle('local_exists', async (_e, path: string) => localExists(path))
  ipcMain.handle('local_stat', async (_e, path: string) => localStat(path))

  // Known hosts
  ipcMain.handle('known_hosts_list', async () => listKnownHosts())
  ipcMain.handle(
    'known_hosts_remove',
    async (_e, host: string, port: number, username?: unknown, keyType?: unknown) => {
      if (typeof host !== 'string' || !host || typeof port !== 'number' || !Number.isFinite(port)) {
        throw new Error('参数无效')
      }
      const uname = typeof username === 'string' && username.trim() ? username.trim() : undefined
      const kt = typeof keyType === 'string' && keyType.trim() ? keyType.trim() : undefined
      removeKnownHost(host, port, uname, kt)
    }
  )
  ipcMain.handle('known_hosts_clear', async () => clearKnownHosts())
  ipcMain.handle('pool_invalidate_jump', async (_e, jumpServerId: unknown) => {
    if (typeof jumpServerId !== 'string' || !jumpServerId || jumpServerId.length > 64) return 0
    return invalidateJumpEntries(jumpServerId)
  })
  ipcMain.handle(
    'known_hosts_trust',
    async (_e, host: string, port: number, keyType: string, fingerprint: string) =>
      trustHost({ host, port, keyType, fingerprint })
  )

  // SSH tunnels (port forwarding)
  ipcMain.handle(
    'forward_start',
    async (_e, server: Server, config: PortForwardConfig, owner?: 'global' | 'session') =>
      forwardStart(server, config, owner)
  )
  ipcMain.handle('forward_stop', async (_e, id: string) => {
    await forwardStop(id)
  })
  ipcMain.handle('forward_list', async () => listForwards())
  ipcMain.handle('forward_get', async (_e, id: string) => getForward(id))
  ipcMain.handle('forward_stop_all', async (_e, serverId?: string) => {
    await forwardStopAll(serverId)
  })
  ipcMain.handle('forward_gc', async (_e, validServerIds: string[]) => {
    forwardStopForMissingServers(new Set(validServerIds))
  })
  // Session-bound tunnels: fired when a shell/SFTP tab opens or closes.
  ipcMain.handle('tunnel_session_opened', async (_e, server: Server) => {
    await sessionOpened(server)
  })
  ipcMain.handle('tunnel_session_closed', async (_e, serverId: string) => {
    await sessionClosed(serverId)
  })

  // System
  ipcMain.handle('open_with_default_app', async (_e, path: string) => openWithDefaultApp(path))
  ipcMain.handle('open_with_program', async (_e, filePath: string, programPath: string) =>
    openWithProgram(filePath, programPath)
  )
  ipcMain.handle('open_with_dialog', async (_e, path: string) => {
    const { log } = await import('./services/logger')
    log('IPC open_with_dialog', path)
    const result = await openWithDialog(path)
    log('IPC open_with_dialog result', result)
    return result
  })
  ipcMain.handle('reveal_in_folder', async (_e, path: string) => revealInFolder(path))
  ipcMain.handle('get_open_with_apps', async (_e, extension: string, force?: boolean) =>
    getOpenWithApps(extension, !!force)
  )
  ipcMain.handle(
    'get_file_icon',
    async (_e, kind: 'file' | 'dir' | 'symlink', name: string) => {
      const { getFileIconDataUrl } = await import('./services/file-icon')
      return getFileIconDataUrl(kind, name)
    }
  )
  ipcMain.handle('copy_to_clipboard', async (_e, text: string) => copyToClipboard(text))
  ipcMain.handle('read_from_clipboard', async () => readFromClipboard())
  ipcMain.handle('get_app_info', async () => getAppInfo())
  ipcMain.handle('net_diagnostics', async (_e, host: string, port?: number) => {
    const { netDiagnostics } = await import('./services/launchd-bridge')
    return netDiagnostics(host, port || 22)
  })
  ipcMain.handle('app_diagnostics', async (_e, host: unknown, port?: unknown, errText?: unknown) => {
    const h = typeof host === 'string' && host.trim() ? host.trim().slice(0, 200) : ''
    if (!h) throw new Error('无效主机')
    const p =
      typeof port === 'number' && Number.isFinite(port) && port > 0 && port < 65536 ? Math.floor(port) : 22
    const { appDiagnostics } = await import('./services/diagnostics')
    return appDiagnostics(h, p, typeof errText === 'string' ? errText : '')
  })
  ipcMain.handle('open_app_log_dir', async () => {
    const { openAppLogDir } = await import('./services/diagnostics')
    await openAppLogDir()
  })
  ipcMain.handle('read_recent_logs', async (_e, lines?: unknown) => {
    const n = typeof lines === 'number' && Number.isFinite(lines) ? Math.min(2000, Math.max(50, Math.floor(lines))) : 500
    const { readRecentLogs } = await import('./services/diagnostics')
    return readRecentLogs(n)
  })

  // Remote file open helpers — download, open, then watch + auto-upload on save
  ipcMain.handle('open_remote_file', async (_e, server: Server, remote: string, local?: string, taskId?: unknown) => {
    const { sftpDownload } = await import('./services/sftp')
    const { openWithDefaultApp } = await import('./services/system')
    const { startRemoteFileWatch } = await import('./services/file-watch')
    const { log } = await import('./services/logger')
    // 统一用 server.id 生成缓存；local 覆盖必须落在缓存目录内
    const target = cacheTarget(server.id, remote, local)
    const tid = typeof taskId === 'string' && taskId.length > 0 && taskId.length <= 64 ? taskId : `open-${Date.now()}`
    log('open_remote_file', remote, '->', target)
    await sftpDownload(server, remote, target, tid, 0, 3, true, true)
    void openWithDefaultApp(target)
    startRemoteFileWatch(server, remote, target)
    return target
  })
  ipcMain.handle(
    'open_remote_file_with',
    async (_e, server: Server, remote: string, local: string, program: string, taskId?: unknown) => {
      const { sftpDownload } = await import('./services/sftp')
      const { openWithProgram } = await import('./services/system')
      const { startRemoteFileWatch } = await import('./services/file-watch')
      const { log } = await import('./services/logger')
      const tid = typeof taskId === 'string' && taskId.length > 0 && taskId.length <= 64 ? taskId : `open-${Date.now()}`
      // 空 local 表示由主进程按 remote 哈希生成缓存路径；非空则校验在缓存目录内
      const target = cacheTarget(server.id, remote, local)
      log('open_remote_file_with', remote, '->', target, 'program', program)
      await sftpDownload(server, remote, target, tid, 0, 3, true, true)
      await openWithProgram(target, program)
      startRemoteFileWatch(server, remote, target)
      return target
    }
  )

  // Import/export file dialogs
  // 只允许读/写"经原生对话框选中"的路径，且一次性消费，防止被注入的渲染进程
  // 借 read_json_file/write_json_file 任意读取或覆盖本地文件。
  const approvedRead = new Set<string>()
  const approvedWrite = new Set<string>()
  ipcMain.handle('select_import_file', async () => {
    const p = await selectImportFile()
    if (p) approvedRead.add(p)
    return p
  })
  ipcMain.handle('save_export_file', async (_e, defaultName: string) => {
    const p = await saveExportFile(defaultName)
    if (p) approvedWrite.add(p)
    return p
  })
  ipcMain.handle('read_json_file', async (_e, path: string) => {
    if (!approvedRead.has(path)) throw new Error('该路径未经导入对话框选择，拒绝读取')
    approvedRead.delete(path)
    return JSON.parse(readFileSync(path, 'utf8'))
  })
  ipcMain.handle('write_json_file', async (_e, path: string, data: unknown) => {
    if (!approvedWrite.has(path)) throw new Error('该路径未经导出对话框选择，拒绝写入')
    approvedWrite.delete(path)
    writeFileSync(path, JSON.stringify(data, null, 2), 'utf8')
  })

  // Directory picker (settings · log directory)
  ipcMain.handle('select_directory', async () => selectDirectory())

  // Plain-text export (terminal scrollback): same one-shot dialog approval as JSON
  ipcMain.handle('save_text_file', async (_e, defaultName: string) => {
    const p = await saveTextFile(String(defaultName || 'export.txt'))
    if (p) approvedWrite.add(p)
    return p
  })
  ipcMain.handle('write_text_file', async (_e, path: string, content: string) => {
    if (!approvedWrite.has(path)) throw new Error('该路径未经导出对话框选择，拒绝写入')
    approvedWrite.delete(path)
    if (typeof content !== 'string') throw new Error('导出内容必须是文本')
    writeFileSync(path, content, 'utf8')
  })

  // Session logging (per shell session; keyed by sessionId for future panes)
  ipcMain.handle(
    'session_log_start',
    async (_e, sessionId: string, host: string, logDirectory?: string) => {
      const { startSessionLog } = await import('./services/session-log')
      return startSessionLog(sessionId, host, logDirectory)
    }
  )
  ipcMain.handle('session_log_stop', async (_e, sessionId: string) => {
    const { stopSessionLog } = await import('./services/session-log')
    stopSessionLog(sessionId)
  })
  ipcMain.handle('session_log_open_dir', async (_e, sessionId?: string) => {
    const { openSessionLogDir } = await import('./services/session-log')
    await openSessionLogDir(sessionId)
  })

  // Update stubs (offline app)
  ipcMain.handle('check_update', async () => ({
    has_update: false,
    latest_version: app.getVersion() === '0.1.0' ? '0.01' : app.getVersion(),
    release_notes: ''
  }))
  ipcMain.handle('download_update', async () => {
    throw new Error('当前为离线版本')
  })
  ipcMain.handle('install_update', async () => {
    /* no-op */
  })
}

app.whenReady().then(() => {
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
