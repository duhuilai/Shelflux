import { createHash } from 'crypto'
import { createReadStream, existsSync } from 'fs'
import { BrowserWindow } from 'electron'
import { log } from './logger'
import type { Server } from '../../src/types'

interface WatchJob {
  server: Server
  remote: string
  local: string
  baseline: string
  timer: NodeJS.Timeout | null
  debounce: NodeJS.Timeout | null
  stopped: boolean
  uploading: boolean
}

const jobs = new Map<string, WatchJob>()

function emitSynced(name: string, status: 'synced' | 'error' | 'stopped', message: string) {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('remote-file-synced', { name, status, message })
  }
}

function fileHash(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const rs = createReadStream(path)
    rs.on('data', (c) => hash.update(c))
    rs.on('end', () => resolve(hash.digest('hex')))
    rs.on('error', reject)
  })
}

/** 全量覆盖回传（overwrite=true）：本地缓存是完整权威文件，绝不能续传追加。 */
async function uploadBack(job: WatchJob): Promise<void> {
  const { sftpUpload } = await import('./sftp')
  const taskId = `sync-${Date.now()}`
  log('remote-file-sync upload', job.remote, '->', job.local)
  await sftpUpload(job.server, job.local, job.remote, taskId, 0, true, 3, true)
}

/**
 * 串行同步：互斥锁防止并发回传写坏同一远端；baseline 只在上传成功后推进，
 * 并循环重查哈希，确保上传期间发生的编辑不会被吞掉。
 */
async function syncOnce(job: WatchJob, name: string): Promise<void> {
  if (job.stopped || job.uploading) return
  job.uploading = true
  try {
    for (;;) {
      if (job.stopped || !existsSync(job.local)) break
      let h: string
      try {
        h = await fileHash(job.local)
      } catch {
        break
      }
      if (h === job.baseline) break
      try {
        await uploadBack(job)
        job.baseline = h
        emitSynced(name, 'synced', job.remote)
      } catch (err) {
        log('watch upload failed', err)
        // baseline 不推进：下一次 tick 会重新检测到差异并重试
        emitSynced(name, 'error', err instanceof Error ? err.message : String(err))
        break
      }
    }
  } finally {
    job.uploading = false
  }
}

/**
 * Poll local cache file every 2s; on SHA-256 change, wait 800ms then upload.
 * Cannot use mtime: editors like VS Code keep mtime on atomic save.
 */
export function startRemoteFileWatch(server: Server, remote: string, local: string): void {
  // 同一缓存路径只允许一个 job；同时确保不会把内容回传到另一个 remote
  const prev = jobs.get(local)
  if (prev && prev.remote === remote) {
    if (prev.timer) clearTimeout(prev.timer)
    if (prev.debounce) clearTimeout(prev.debounce)
    jobs.delete(local)
  } else if (prev && prev.remote !== remote) {
    log('watch path reused for different remote, replacing', prev.remote, '->', remote)
    stopRemoteFileWatch(local)
  } else {
    stopRemoteFileWatch(local)
  }
  void (async () => {
    let baseline = ''
    try {
      baseline = await fileHash(local)
    } catch (err) {
      log('watch initial hash failed', err)
      return
    }
    const name = remote.split('/').pop() || remote
    const job: WatchJob = {
      server,
      remote,
      local,
      baseline,
      timer: null,
      debounce: null,
      stopped: false,
      uploading: false
    }
    jobs.set(local, job)

    const tick = async () => {
      if (job.stopped) return
      if (!existsSync(job.local)) {
        stopRemoteFileWatch(job.local)
        emitSynced(name, 'stopped', '本地缓存已删除')
        return
      }
      try {
        const h = await fileHash(job.local)
        // 上传进行中不并发触发；syncOnce 内部循环会处理上传期间的改动
        if (h !== job.baseline && !job.uploading) {
          if (job.debounce) clearTimeout(job.debounce)
          job.debounce = setTimeout(() => {
            void syncOnce(job, name)
          }, 800)
        }
      } catch (err) {
        log('watch tick error', err)
      }
      if (!job.stopped) job.timer = setTimeout(tick, 2000)
    }

    log('start remote file watch', remote, local, 'baseline', baseline.slice(0, 12))
    job.timer = setTimeout(tick, 2000)
  })()
}

export function stopRemoteFileWatch(local: string): void {
  const job = jobs.get(local)
  if (!job) return
  job.stopped = true
  if (job.timer) clearTimeout(job.timer)
  if (job.debounce) clearTimeout(job.debounce)
  jobs.delete(local)
}

export function stopAllRemoteFileWatches(): void {
  for (const key of [...jobs.keys()]) stopRemoteFileWatch(key)
}

export function isWatching(local: string): boolean {
  return jobs.has(local)
}