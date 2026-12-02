import { createHash } from 'crypto'
import { execFile } from 'child_process'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { dirname, extname, join } from 'path'
import { app } from 'electron'
import { getSftp } from './ssh-pool'
import type { Server } from '../../src/types'

export const THUMB_MAX_DIM = 128
export const PREVIEW_MAX_DIM = 2048
export const REMOTE_THUMB_MAX_BYTES = 5 * 1024 * 1024

const KEY_RE = /^[0-9a-f]{32}$/

/** 缓存 key：路径 + mtime + size 的哈希（纯函数，供单测） */
export function thumbKeyOf(path: string, mtime: number, size: number): string {
  return createHash('sha256')
    .update(`${path}\u0000${Math.floor(mtime || 0)}\u0000${Math.floor(size || 0)}`)
    .digest('hex')
    .slice(0, 32)
}

export function isThumbKey(k: string): boolean {
  return typeof k === 'string' && KEY_RE.test(k)
}

export function thumbCacheDir(): string {
  const dir = join(app.getPath('userData'), 'thumbs')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function thumbPathsFor(dir: string, key: string): { png: string; fail: string } {
  if (!isThumbKey(key)) throw new Error('无效缓存键')
  return { png: join(dir, `${key}.png`), fail: join(dir, `${key}.fail`) }
}

/**
 * 缓存目录容量上限（默认 512MB）：按 mtime 从旧到新删除缓存产物，
 * 直到总量不超过上限。只删本服务生成的文件（32 位 hex 的 png/fail/src）。
 */
export function pruneThumbCache(dir: string, maxBytes = 512 * 1024 * 1024): number {
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return 0
  }
  const files: { path: string; size: number; mtime: number }[] = []
  let total = 0
  for (const n of names) {
    if (!/^[0-9a-f]{32}\.(png|fail|src[A-Za-z0-9.]*)$/.test(n)) continue
    const p = join(dir, n)
    try {
      const st = statSync(p)
      if (!st.isFile()) continue
      files.push({ path: p, size: st.size, mtime: st.mtimeMs })
      total += st.size
    } catch {
      /* 已被并发删除 */
    }
  }
  if (total <= maxBytes) return 0
  files.sort((a, b) => a.mtime - b.mtime)
  let removed = 0
  for (const f of files) {
    if (total <= maxBytes) break
    try {
      unlinkSync(f.path)
      total -= f.size
      removed++
    } catch {
      /* ignore */
    }
  }
  return removed
}

let lastPrune = 0
function maybePrune(dir: string): void {
  const now = Date.now()
  if (now - lastPrune < 60 * 60_000) return
  lastPrune = now
  try {
    pruneThumbCache(dir)
  } catch {
    /* 清理失败不影响生成 */
  }
}

function resolvePortOf(server: Server): number {
  return server.port && server.port > 0 ? server.port : 22
}

/** 远端 stat（mtime 秒 + size），QuickLook/预览缓存键使用 */
export async function remoteStat(
  server: Server,
  path: string
): Promise<{ mtime: number; size: number }> {
  const sftp = await getSftp(server)
  return new Promise((res, rej) => {
    sftp.stat(path, (err, st) => {
      if (err) rej(err)
      else res({ mtime: Number(st?.mtime || 0), size: Number(st?.size || 0) })
    })
  })
}

function pngDataUrl(buf: Buffer): string {
  return `data:image/png;base64,${buf.toString('base64')}`
}

/**
 * 读缓存（纯函数，供单测）：命中 png → ok；命中失败标记 → fail；都没有 → null（需生成）。
 * 损坏的 png 视为未命中（重新生成）。
 */
export function readThumbCache(dir: string, key: string): ThumbCacheHit | null {
  if (!isThumbKey(key)) return { status: 'fail', reason: '无效缓存键' }
  const { png, fail } = thumbPathsFor(dir, key)
  if (existsSync(png)) {
    try {
      return { status: 'ok', dataUrl: pngDataUrl(readFileSync(png)) }
    } catch {
      try {
        unlinkSync(png)
      } catch {
        /* 重新生成 */
      }
    }
  }
  if (existsSync(fail)) return { status: 'fail' }
  return null
}

export type ThumbCacheHit =
  | { status: 'ok'; dataUrl: string }
  | { status: 'fail'; reason?: string }

export function writeThumbFail(dir: string, key: string): void {
  if (!isThumbKey(key)) return
  try {
    writeFileSync(thumbPathsFor(dir, key).fail, '')
  } catch {
    /* 标记失败不影响返回 */
  }
}

/** sips 缩放并转 png（execFile 参数数组，不经 shell） */
export function runSips(src: string, out: string, maxDim: number): Promise<void> {
  return new Promise((res, rej) => {
    execFile(
      '/usr/bin/sips',
      ['-Z', String(maxDim), src, '--out', out, '-s', 'format', 'png'],
      (err) => (err ? rej(err) : res())
    )
  })
}

export async function localThumb(
  path: string,
  mtime: number,
  size: number
): Promise<ThumbCacheHit> {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('无效路径')
  const dir = thumbCacheDir()
  const key = thumbKeyOf(path, mtime, size)
  const cached = readThumbCache(dir, key)
  if (cached) return cached
  try {
    if (!existsSync(path)) throw new Error('文件不存在')
    const { png } = thumbPathsFor(dir, key)
    await runSips(path, png, THUMB_MAX_DIM)
    maybePrune(dir)
    return { status: 'ok', dataUrl: pngDataUrl(readFileSync(png)) }
  } catch (err) {
    writeThumbFail(dir, key)
    return { status: 'fail', reason: err instanceof Error ? err.message : String(err) }
  }
}

/** 流式读远端文件到本地临时文件，超过 maxBytes 即中止 */
async function sftpReadToFile(
  server: Server,
  remote: string,
  local: string,
  maxBytes: number
): Promise<void> {
  const sftp = await getSftp(server)
  mkdirSync(dirname(local), { recursive: true })
  await new Promise<void>((res, rej) => {
    const rs = sftp.createReadStream(remote)
    const ws = createWriteStream(local)
    let bytes = 0
    let settled = false
    const fail = (e: unknown) => {
      if (settled) return
      settled = true
      rs.destroy()
      ws.destroy()
      rej(e instanceof Error ? e : new Error(String(e)))
    }
    const ok = () => {
      if (settled) return
      settled = true
      res()
    }
    rs.on('data', (b: Buffer) => {
      bytes += b.length
      if (bytes > maxBytes) {
        rs.destroy()
        ws.destroy()
        if (!settled) {
          settled = true
          try {
            unlinkSync(local)
          } catch {
            /* ignore */
          }
          rej(new Error('文件过大'))
        }
      }
    })
    rs.on('error', fail)
    ws.on('error', fail)
    ws.on('close', ok)
    rs.pipe(ws)
  })
}

export async function remoteThumb(
  server: Server,
  remotePath: string,
  mtime: number,
  size: number
): Promise<ThumbCacheHit> {
  if (typeof remotePath !== 'string' || !remotePath.startsWith('/')) {
    throw new Error('无效路径')
  }
  const dir = thumbCacheDir()
  const key = thumbKeyOf(`sftp://${server.host}:${remotePath}`, mtime, size)
  const cached = readThumbCache(dir, key)
  if (cached) return cached
  if (size > REMOTE_THUMB_MAX_BYTES) {
    writeThumbFail(dir, key)
    return { status: 'fail', reason: '文件过大' }
  }
  const ext = extname(remotePath) || '.img'
  const tmp = join(dir, `${key}${ext}`)
  try {
    await sftpReadToFile(server, remotePath, tmp, REMOTE_THUMB_MAX_BYTES)
    const { png } = thumbPathsFor(dir, key)
    await runSips(tmp, png, THUMB_MAX_DIM)
    maybePrune(dir)
    return { status: 'ok', dataUrl: pngDataUrl(readFileSync(png)) }
  } catch (err) {
    writeThumbFail(dir, key)
    return { status: 'fail', reason: err instanceof Error ? err.message : String(err) }
  } finally {
    try {
      unlinkSync(tmp)
    } catch {
      /* ignore */
    }
  }
}

/**
 * 系统 QuickLook（qlmanage -p）。execFile 参数数组不经 shell；
 * 远端文件先限量下载到缓存目录再预览。
 */
export async function quicklookOpen(server: Server | null, path: string): Promise<void> {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('无效路径')
  let target = path
  if (server) {
    if (!path.startsWith('/')) throw new Error('无效远端路径')
    const dir = thumbCacheDir()
    // 缓存键包含远端 mtime/size：文件更新后会重新下载，避免一直预览旧内容
    const { mtime, size } = await remoteStat(server, path)
    const key = thumbKeyOf(`ql://${server.host}:${resolvePortOf(server)}${path}`, mtime, size)
    const cached = join(dir, `${key}.src${extname(path) || '.bin'}`)
    if (!existsSync(cached)) {
      const part = `${cached}.part`
      await sftpReadToFile(server, path, part, 50 * 1024 * 1024)
      try {
        renameSync(part, cached)
      } catch (err) {
        try {
          unlinkSync(part)
        } catch {
          /* ignore */
        }
        throw err
      }
      maybePrune(dir)
    }
    target = cached
  }
  await new Promise<void>((res, rej) => {
    execFile('/usr/bin/qlmanage', ['-p', target], (err) => (err ? rej(err) : res()))
  })
}
