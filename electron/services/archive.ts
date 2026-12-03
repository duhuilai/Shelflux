import { execFile } from 'child_process'
import { promisify } from 'util'
import { existsSync, mkdirSync } from 'fs'
import { basename, isAbsolute, join } from 'path'
import { shellQuote } from './shell-quote'
import { archiveFormatOf, isArchiveName } from '../../src/lib/archive-name'
import type { Server } from '../../src/types'

const run = promisify(execFile)
const ARCHIVE_TIMEOUT = 5 * 60_000

export { archiveFormatOf, isArchiveName }

function assertEntryName(n: string): string {
  if (!n || n === '.' || n === '..' || n.includes('/') || n.includes('\\') || n.includes('\0')) {
    throw new Error(`归档条目名无效: ${String(n).slice(0, 64)}`)
  }
  return n
}

function assertAbsolute(p: string, label: string): string {
  if (typeof p !== 'string' || !isAbsolute(p) || p.includes('\0')) {
    throw new Error(`${label}必须是绝对路径`)
  }
  return p
}

/**
 * Windows 没有 /usr/bin/zip 与 /usr/bin/unzip，改用系统自带的 bsdtar
 * （C:\Windows\System32\tar.exe，Win10 1803+），它同时支持 zip 与 tar.gz。
 */
function winTar(): string {
  const p = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  return existsSync(p) ? p : 'tar'
}

function failWith(r: { code: number; stderr: string }): never {
  const msg = (r.stderr || '').trim().split('\n').slice(-3).join(' ').slice(0, 400)
  throw new Error(msg || `命令退出码 ${r.code}`)
}

/** 本地压缩：zip 或 tar.gz，cwd = 父目录，条目名不含路径分隔符 */
export async function archiveLocalCreate(
  parentDir: string,
  names: string[],
  destPath: string
): Promise<void> {
  assertAbsolute(parentDir, '源目录')
  assertAbsolute(destPath, '归档路径')
  if (!names.length) throw new Error('未选择要压缩的内容')
  const clean = names.map(assertEntryName)
  const fmt = archiveFormatOf(destPath)
  if (!fmt) throw new Error('仅支持 .zip / .tar.gz / .tgz')
  for (const n of clean) {
    if (!existsSync(join(parentDir, n))) throw new Error(`文件不存在: ${n}`)
  }
  try {
    if (process.platform === 'win32') {
      const args = fmt === 'zip' ? ['-a', '-c', '-f', destPath, ...clean] : ['-cz', '-f', destPath, ...clean]
      await run(winTar(), args, { cwd: parentDir, timeout: ARCHIVE_TIMEOUT })
    } else if (fmt === 'zip') {
      await run('/usr/bin/zip', ['-r', '-q', destPath, ...clean], { cwd: parentDir, timeout: ARCHIVE_TIMEOUT })
    } else {
      await run('/usr/bin/tar', ['czf', destPath, ...clean], { cwd: parentDir, timeout: ARCHIVE_TIMEOUT })
    }
  } catch (err) {
    throw new Error(`压缩失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 本地解压到目标目录（不存在则创建） */
export async function archiveLocalExtract(archivePath: string, destDir: string): Promise<void> {
  assertAbsolute(archivePath, '归档路径')
  assertAbsolute(destDir, '目标目录')
  const fmt = archiveFormatOf(archivePath)
  if (!fmt) throw new Error('仅支持 .zip / .tar.gz / .tgz')
  try {
    if (process.platform === 'win32') {
      if (!existsSync(destDir)) mkdirSync(destDir, { recursive: true })
      await run(winTar(), ['-x', '-f', archivePath, '-C', destDir], { timeout: ARCHIVE_TIMEOUT })
    } else if (fmt === 'zip') {
      await run('/usr/bin/unzip', ['-o', '-q', archivePath, '-d', destDir], { timeout: ARCHIVE_TIMEOUT })
    } else {
      await run('/usr/bin/tar', ['xzf', archivePath, '-C', destDir], { timeout: ARCHIVE_TIMEOUT })
    }
  } catch (err) {
    throw new Error(`解压失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 远端压缩：cd 源目录后打包；依赖远端 zip/tar（缺失时给出可读错误） */
export async function archiveRemoteCreate(
  server: Server,
  parentDir: string,
  names: string[],
  destPath: string
): Promise<void> {
  assertAbsolute(parentDir, '源目录')
  assertAbsolute(destPath, '归档路径')
  if (!names.length) throw new Error('未选择要压缩的内容')
  const clean = names.map(assertEntryName)
  const fmt = archiveFormatOf(destPath)
  if (!fmt) throw new Error('仅支持 .zip / .tar.gz / .tgz')
  const list = clean.map(shellQuote).join(' ')
  const cmd =
    fmt === 'zip'
      ? `cd ${shellQuote(parentDir)} && zip -qr ${shellQuote(destPath)} ${list} && echo ARCHIVE_OK`
      : `cd ${shellQuote(parentDir)} && tar czf ${shellQuote(destPath)} ${list} && echo ARCHIVE_OK`
  const { sshExec } = await import('./ssh-pool')
  let r: Awaited<ReturnType<typeof sshExec>>
  try {
    r = await sshExec(server, cmd, ARCHIVE_TIMEOUT)
  } catch (err) {
    throw new Error(`远端压缩失败：${err instanceof Error ? err.message : String(err)}`)
  }
  if (r.code !== 0 || !r.stdout.includes('ARCHIVE_OK')) {
    const hint = /command not found|not found/i.test(r.stderr) ? '（远端缺少 zip/tar 命令）' : ''
    throw new Error(`远端压缩失败${hint}：${(r.stderr || '').trim().slice(0, 300) || `退出码 ${r.code}`}`)
  }
}

/** 远端解压到目标目录 */
export async function archiveRemoteExtract(
  server: Server,
  archivePath: string,
  destDir: string
): Promise<void> {
  assertAbsolute(archivePath, '归档路径')
  assertAbsolute(destDir, '目标目录')
  const fmt = archiveFormatOf(archivePath)
  if (!fmt) throw new Error('仅支持 .zip / .tar.gz / .tgz')
  const name = basename(archivePath)
  const cmd =
    fmt === 'zip'
      ? `mkdir -p ${shellQuote(destDir)} && unzip -o -q ${shellQuote(archivePath)} -d ${shellQuote(destDir)} && echo ARCHIVE_OK`
      : `mkdir -p ${shellQuote(destDir)} && tar xzf ${shellQuote(archivePath)} -C ${shellQuote(destDir)} && echo ARCHIVE_OK`
  const { sshExec } = await import('./ssh-pool')
  let r: Awaited<ReturnType<typeof sshExec>>
  try {
    r = await sshExec(server, cmd, ARCHIVE_TIMEOUT)
  } catch (err) {
    throw new Error(`远端解压失败：${err instanceof Error ? err.message : String(err)}`)
  }
  if (r.code !== 0 || !r.stdout.includes('ARCHIVE_OK')) {
    const hint = /command not found|not found/i.test(r.stderr) ? '（远端缺少 unzip/tar 命令）' : ''
    throw new Error(`远端解压 ${name} 失败${hint}：${(r.stderr || '').trim().slice(0, 300) || `退出码 ${r.code}`}`)
  }
}
