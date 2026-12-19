import { spawn } from 'child_process'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { log } from './logger'
import { shellQuote } from './shell-quote'
import { commitLocalPart, partPathFor } from './transfer/staging'
import { remotePartPathFor } from './transfer/remote-stage'
import { writeCliKnownHostsFile } from './known-hosts'
import type { FileEntry, Server } from '../../src/types'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function assertMacCli(): void {
  if (process.platform !== 'darwin') {
    throw new Error('系统 SSH 兜底通道仅 macOS 可用，当前平台请使用内置 SFTP 连接')
  }
}

function askpassDir(): string {
  const dir = join(homedir(), '.shelflux')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function resolvePort(server: Server): number {
  if (server.port && server.port > 0) return server.port
  return 22
}

function writeAskpass(server: Server): string | null {
  if (!server.password) return null
  const id = (server.id || `${server.username}@${server.host}`).replace(/[^\w.-]/g, '_')
  const passFile = join(askpassDir(), `pass-${id}`)
  const sh = join(askpassDir(), `askpass-${id}.sh`)
  writeFileSync(passFile, server.password, { mode: 0o600 })
  writeFileSync(sh, `#!/bin/sh\ncat ${shellQuote(passFile)}\n`, { mode: 0o700 })
  return sh
}

function sshBaseArgs(server: Server): string[] {
  assertMacCli()
  const port = resolvePort(server)
  const knownHosts = writeCliKnownHostsFile(server, askpassDir())
  const args = [
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'UserKnownHostsFile=' + knownHosts,
    '-o',
    'GlobalKnownHostsFile=/dev/null',
    '-o',
    'UpdateHostKeys=no',
    '-o',
    'PreferredAuthentications=password,keyboard-interactive,publickey',
    '-o',
    'ConnectTimeout=12',
    '-p',
    String(port)
  ]
  if (server.privateKey) {
    const kp = join(askpassDir(), `key-${(server.id || 'id').replace(/[^\w.-]/g, '_')}`)
    writeFileSync(kp, server.privateKey, { mode: 0o600 })
    args.push('-i', kp)
  }
  return args
}

function envLines(server: Server): string {
  const ask = writeAskpass(server)
  return ask
    ? `export SSH_ASKPASS=${shellQuote(ask)}\nexport SSH_ASKPASS_REQUIRE=force\nexport DISPLAY=shelflux\nexport PATH=/usr/bin:/bin:/usr/sbin:/sbin\n`
    : `export PATH=/usr/bin:/bin:/usr/sbin:/sbin\n`
}

function userHost(server: Server): string {
  return `${server.username || 'root'}@${server.host}`
}

interface Job {
  sh: string
  lbl: string
  out: string
  err: string
  code: string
}

function newJob(prefix: string): Job {
  const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const dir = askpassDir()
  return {
    sh: join(dir, `${prefix}-${tag}.sh`),
    lbl: `com.shelflux.cli.${prefix}.${tag}`,
    out: join(dir, `${prefix}-${tag}.out`),
    err: join(dir, `${prefix}-${tag}.err`),
    code: join(dir, `${prefix}-${tag}.code`)
  }
}

/** 脚本体末尾追加退出码标记；调用方据此判断命令真正完成（submit 本身立即返回）。 */
function writeScript(job: Job, server: Server, body: string): void {
  writeFileSync(job.out, '')
  writeFileSync(job.err, '')
  try {
    unlinkSync(job.code)
  } catch {
    /* 首次不存在 */
  }
  writeFileSync(
    job.sh,
    `#!/bin/sh\n${envLines(server)}${body}\nprintf '%s' "$?" > ${shellQuote(job.code)}\n`,
    { mode: 0o700 }
  )
}

function removeJob(lbl: string): void {
  try {
    spawn('/bin/launchctl', ['remove', lbl], { stdio: 'ignore' })
  } catch {
    /* ignore */
  }
}

function cleanupJob(job: Job): void {
  for (const f of [job.sh, job.code, job.out, job.err]) {
    try {
      unlinkSync(f)
    } catch {
      /* ignore */
    }
  }
}

/**
 * 通过 launchd 运行脚本并等待其真正完成。
 * stdout 写入 job.out（二进制下载时即目标文件），退出码取自标记文件而非 submit。
 * 超时返回 code=124，绝不把未完成当成功。
 */
async function runJob(job: Job, waitMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
  await new Promise<void>((resolve) => {
    const c = spawn('/bin/launchctl', ['remove', job.lbl], { stdio: 'ignore' })
    c.on('close', () => resolve())
    c.on('error', () => resolve())
  })

  const submitted = await new Promise<boolean>((resolve) => {
    let done = false
    const settle = (v: boolean) => {
      if (!done) {
        done = true
        resolve(v)
      }
    }
    const c = spawn(
      '/bin/launchctl',
      ['submit', '-l', job.lbl, '-o', job.out, '-e', job.err, '--', '/bin/sh', job.sh],
      { stdio: 'ignore' }
    )
    c.on('error', () => settle(false))
    c.on('close', (code) => settle(code === 0))
    setTimeout(() => settle(true), 2000)
  })

  let code: number | null = null
  if (!submitted) {
    // launchctl 不可用：直接运行脚本，读真实退出码
    code = await new Promise<number>((resolve) => {
      const child = spawn('/bin/sh', [job.sh], { stdio: ['ignore', 'pipe', 'pipe'] })
      let so = ''
      let se = ''
      child.stdout?.on('data', (d) => (so += d.toString()))
      child.stderr?.on('data', (d) => (se += d.toString()))
      let done = false
      const finish = (c: number) => {
        if (done) return
        done = true
        clearTimeout(t)
        writeFileSync(job.out, so)
        writeFileSync(job.err, se)
        resolve(c)
      }
      const t = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        finish(124)
      }, waitMs)
      child.on('close', (c) => finish(c ?? 1))
      child.on('error', () => finish(1))
    })
  } else {
    const deadline = Date.now() + waitMs
    while (Date.now() < deadline) {
      if (existsSync(job.code)) {
        const raw = readFileSync(job.code, 'utf8').trim()
        code = Number.isFinite(parseInt(raw, 10)) ? parseInt(raw, 10) : 1
        break
      }
      await sleep(80)
    }
    if (code === null) code = 124
  }

  const stdout = existsSync(job.out) ? readFileSync(job.out, 'utf8') : ''
  const stderr = existsSync(job.err) ? readFileSync(job.err, 'utf8') : ''
  removeJob(job.lbl)
  log('sftp-cli', job.lbl, 'code', code, { stdout: stdout.slice(0, 200), stderr: stderr.slice(0, 200) })
  return { code, stdout, stderr }
}

/**
 * List remote directory using system ssh + python3 via launchd.
 * Works when SFTP port-forward is disabled (ForceCommand internal-sftp).
 */
export async function cliList(server: Server, path: string): Promise<FileEntry[]> {
  assertMacCli()
  // 路径在 python 字符串字面量内（再 base64），不受远端 shell 展开影响
  const py = `import os,json,stat
p=${JSON.stringify(path)}
out=[]
try:
  for n in os.listdir(p):
    fp=p.rstrip("/")+"/"+n
    try:
      st=os.lstat(fp); mode=st.st_mode
      out.append({"name":n,"path":fp,"size":0 if stat.S_ISDIR(mode) else int(st.st_size),"mode":int(mode&0o7777),"mtime":int(st.st_mtime),"uid":int(st.st_uid),"gid":int(st.st_gid),"symlink":bool(stat.S_ISLNK(mode)),"dir":bool(stat.S_ISDIR(mode))})
    except Exception:
      pass
except Exception:
  out=[]
print(json.dumps(out))
`
  const b64 = Buffer.from(py, 'utf8').toString('base64')
  const remote = `python3 -c "import base64,sys;exec(base64.b64decode('${b64}'))"`
  const job = newJob('list')
  const body = `/usr/bin/ssh ${sshBaseArgs(server).map(shellQuote).join(' ')} ${shellQuote(userHost(server))} ${shellQuote(remote)}`
  writeScript(job, server, body)
  const { stdout } = await runJob(job, 15000)
  cleanupJob(job)
  const jsonLine =
    stdout
      .trim()
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('[') || l.startsWith('{'))
      .pop() || '[]'
  let arr: {
    name: string
    path: string
    size: number
    mode: number
    mtime: number
    uid: number
    gid: number
    symlink: boolean
    dir: boolean
  }[]
  try {
    arr = JSON.parse(jsonLine)
  } catch (e) {
    throw new Error(`CLI 列目录失败: ${stdout.slice(0, 240) || String(e)}`)
  }
  return arr.map((r) => ({
    name: r.name,
    path: r.path,
    kind: r.symlink ? 'symlink' : r.dir ? 'dir' : 'file',
    size: r.size,
    modified: r.mtime,
    permissions: r.mode,
    uid: r.uid,
    gid: r.gid,
    isSymlink: r.symlink
  }))
}

/** Simple connectivity probe via launchd ssh */
export async function cliProbe(server: Server): Promise<string> {
  assertMacCli()
  const job = newJob('probe')
  const body = `/usr/bin/ssh ${sshBaseArgs(server).map(shellQuote).join(' ')} ${shellQuote(userHost(server))} ${shellQuote('echo CLI_OK')}`
  writeScript(job, server, body)
  const { stdout } = await runJob(job, 10000)
  cleanupJob(job)
  return stdout
}

/** Download one file via system ssh + cat through launchd（stdout 直接落 binOut） */
export async function cliDownload(
  server: Server,
  remote: string,
  local: string,
  overwrite = false
): Promise<void> {
  assertMacCli()
  if (!overwrite && existsSync(local)) throw new Error(`目标文件已存在，未覆盖：${local}`)
  const { dirname } = await import('path')
  mkdirSync(dirname(local), { recursive: true })
  const job = newJob('dl')
  // cat 的远端路径用单引号转义，防止 $ / 反引号被远端 shell 展开
  const body = `/usr/bin/ssh ${sshBaseArgs(server).map(shellQuote).join(' ')} ${shellQuote(userHost(server))} ${shellQuote(`cat ${shellQuote(remote)}`)}`
  writeScript(job, server, body)
  const { code, stderr } = await runJob(job, 120000)
  const binOut = job.out
  // 空文件（0 字节）是合法结果；只有非零退出码才算失败，否则空文件永远下载不下来
  if (code !== 0 || !existsSync(binOut)) {
    cleanupJob(job)
    throw new Error(`CLI 下载失败: ${stderr.slice(0, 200) || (code === 124 ? '超时' : '无输出')}`)
  }
  // 与原生链路一致：先落同目录隐藏暂存，再改名替换，中断不会留下半截目标
  const part = partPathFor(local)
  copyFileSync(binOut, part)
  commitLocalPart(part, local, overwrite)
  cleanupJob(job)
  log('cliDownload ok', remote, 'bytes', lstatSync(local).size)
}

/** 远端路径是否为目录（CLI 通道，用 [ -d ] 测试） */
export async function cliIsDir(server: Server, remote: string): Promise<boolean> {
  assertMacCli()
  const job = newJob('isdir')
  const test = `[ -d ${shellQuote(remote)} ] && echo DIR_YES || echo DIR_NO`
  const body = `/usr/bin/ssh ${sshBaseArgs(server).map(shellQuote).join(' ')} ${shellQuote(userHost(server))} ${shellQuote(test)}`
  writeScript(job, server, body)
  const { stdout } = await runJob(job, 12000)
  cleanupJob(job)
  return stdout.includes('DIR_YES')
}

/** 下载整个目录：远端 tar czf - → 本地解压（保留目录结构） */
function relativeExists(root: string, rel: string): boolean {
  try {
    lstatSync(join(root, rel))
    return true
  } catch {
    return false
  }
}

function treeConflicts(source: string, target: string, rel = ''): string[] {
  const conflicts: string[] = []
  for (const entry of readdirSync(join(source, rel), { withFileTypes: true })) {
    const next = rel ? join(rel, entry.name) : entry.name
    if (!relativeExists(target, next)) continue
    if (entry.isDirectory()) conflicts.push(...treeConflicts(source, target, next))
    else conflicts.push(next)
  }
  return conflicts
}

export async function cliDownloadDir(
  server: Server,
  remote: string,
  local: string,
  overwrite = false
): Promise<void> {
  assertMacCli()
  const fs = await import('fs')
  const { tmpdir } = await import('os')
  const { spawnSync } = require('child_process') as typeof import('child_process')
  fs.mkdirSync(local, { recursive: true })
  const parent = remote.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/'
  const base = remote.replace(/\/+$/, '').split('/').pop() || '.'
  const job = newJob('dldir')
  const tarCmd = `tar czf - -C ${shellQuote(parent)} ${shellQuote(base)}`
  const body = `/usr/bin/ssh ${sshBaseArgs(server).map(shellQuote).join(' ')} ${shellQuote(userHost(server))} ${shellQuote(tarCmd)}`
  writeScript(job, server, body)
  const { code, stderr } = await runJob(job, 120000)
  const binOut = job.out
  if (code !== 0 || !existsSync(binOut) || fs.statSync(binOut).size === 0) {
    cleanupJob(job)
    throw new Error(`CLI 目录下载失败: ${stderr.slice(0, 200) || '空输出'}`)
  }
  // 先解到临时目录再合并：解包失败不会把半个目录混进用户目标
  const staging = fs.mkdtempSync(join(tmpdir(), 'shelflux-dldir-'))
  // 归档内是 “<目录名>/…”：用 --strip-components=1，避免出现 local/<目录名>/… 的重复层级
  const r = spawnSync('/usr/bin/tar', ['xzf', binOut, '-C', staging, '--strip-components=1'], {
    encoding: 'utf8'
  })
  const okExtract = r.status === 0
  if (okExtract) {
    const conflicts = overwrite ? [] : treeConflicts(staging, local)
    if (conflicts.length) {
      fs.rmSync(staging, { recursive: true, force: true })
      cleanupJob(job)
      throw new Error(`目标目录中已有同名文件，未覆盖：${conflicts.slice(0, 3).join('、')}`)
    }
    fs.cpSync(staging, local, { recursive: true })
  }
  fs.rmSync(staging, { recursive: true, force: true })
  cleanupJob(job)
  if (!okExtract) throw new Error(`CLI 解压失败: ${(r.stderr || '').slice(0, 200)}`)
  log('cliDownloadDir ok', remote, '->', local)
}

/** 上传整个目录：本地 tar czf → 远端 tar xzf */
export async function cliUploadDir(
  server: Server,
  local: string,
  remote: string,
  overwrite = true
): Promise<void> {
  assertMacCli()
  const fs = await import('fs')
  const { spawnSync } = require('child_process') as typeof import('child_process')
  const tmpTgz = join(askpassDir(), `uldir-${Date.now().toString(36)}.tgz`)
  const base = local.replace(/\/+$/, '').split('/').pop() || '.'
  const parent = local.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/'
  const r0 = spawnSync('/usr/bin/tar', ['czf', tmpTgz, '-C', parent, base], { encoding: 'utf8' })
  if (r0.status !== 0 || !fs.existsSync(tmpTgz)) {
    throw new Error(`CLI 打包失败: ${(r0.stderr || '').slice(0, 200) || '无输出'}`)
  }
  const remoteTmp = `/tmp/shelflux-uldir-${Date.now().toString(36)}.tgz`
  await cliUploadFileRaw(server, tmpTgz, remoteTmp)
  // 先解到远端临时目录，成功后再合并进目标：解包失败不会污染既有目录
  const staging = `/tmp/shelflux-uldir-${Date.now().toString(36)}`
  const qRemote = shellQuote(remote)
  const noOverwriteGuard = overwrite
    ? ''
    : `if [ -e ${qRemote} ] || [ -L ${qRemote} ]; then ` +
      `conflict=$(cd ${shellQuote(staging)} && find . -type f -o -type l | while IFS= read -r f; do ` +
      `if [ -e ${qRemote}/"$f" ] || [ -L ${qRemote}/"$f" ]; then printf '%s' "$f"; break; fi; done); ` +
      `if [ -n "$conflict" ]; then rm -rf ${shellQuote(staging)} ${shellQuote(remoteTmp)}; ` +
      `echo "SHELFLUX_ULDIR_EXISTS $conflict"; exit 43; fi; fi; `
  const extractCmd =
    `rm -rf ${shellQuote(staging)} && mkdir -p ${shellQuote(staging)} && ` +
    `tar xzf ${shellQuote(remoteTmp)} -C ${shellQuote(staging)} --strip-components=1 && ` +
    noOverwriteGuard +
    `mkdir -p ${qRemote} && cp -a ${shellQuote(staging)}/. ${qRemote}/ && ` +
    `rm -rf ${shellQuote(staging)} ${shellQuote(remoteTmp)} && echo ULDIR_OK`
  const job = newJob('uldir')
  const body = `/usr/bin/ssh ${sshBaseArgs(server).map(shellQuote).join(' ')} ${shellQuote(userHost(server))} ${shellQuote(extractCmd)}`
  writeScript(job, server, body)
  const { stdout, stderr } = await runJob(job, 120000)
  try {
    fs.unlinkSync(tmpTgz)
  } catch {
    /* ignore */
  }
  cleanupJob(job)
  if (stdout.includes('SHELFLUX_ULDIR_EXISTS')) {
    throw new Error(`远端目录中已有同名文件，未覆盖：${stdout.trim().slice(0, 200)}`)
  }
  if (!stdout.includes('ULDIR_OK')) {
    throw new Error(`CLI 目录上传失败: ${(stderr || stdout).slice(0, 200) || '无确认输出'}`)
  }
  log('cliUploadDir ok', local, '->', remote)
}

/**
 * 原始文件上传：base64 写入本地临时文件，经 ssh stdin 传给远端 python 解码。
 * 用文件而非 printf argv，避免大文件 base64 超出 ARG_MAX（E2BIG）。
 */
async function cliUploadFileRaw(server: Server, localPath: string, remotePath: string): Promise<void> {
  await cliUploadStream(server, localPath, remotePath, 'raw', true)
}

/**
 * CLI 通道单文件上传：ssh stdin 流式写入远端隐藏暂存 → 校验字节数 → mv 原子替换。
 * 旧实现把整个文件读进内存再 base64，且直接覆盖目标；大文件会爆内存，失败还会清空旧文件。
 */
async function cliUploadStream(
  server: Server,
  localPath: string,
  remotePath: string,
  tag: 'raw' | 'ul' = 'ul',
  overwrite = true
): Promise<void> {
  const fs = await import('fs')
  const size = fs.statSync(localPath).size
  const part = remotePartPathFor(remotePath)
  const qPart = shellQuote(part)
  const qRemote = shellQuote(remotePath)
  const existingGuard = overwrite ? '' : `if [ -e ${qRemote} ] || [ -L ${qRemote} ]; then echo SHELFLUX_UP_EXISTS; exit 43; fi; `
  const commit = overwrite
    ? `mv -f ${qPart} ${qRemote} && echo SHELFLUX_UP_OK`
    : `if [ -e ${qRemote} ] || [ -L ${qRemote} ]; then rm -f ${qPart}; echo SHELFLUX_UP_EXISTS; ` +
      `elif ln ${qPart} ${qRemote} 2>/dev/null; then rm -f ${qPart} && echo SHELFLUX_UP_OK; ` +
      `else rm -f ${qPart}; echo SHELFLUX_UP_RACE; fi`
  const finish =
    `s=$(wc -c < ${qPart} | tr -d ' '); ` +
    `if [ "$s" = "${size}" ]; then ${commit}; ` +
    `else rm -f ${qPart}; echo "SHELFLUX_UP_SIZE $s/${size}"; fi`
  const remoteCmd = `${existingGuard}cat > ${qPart} && ${finish}`
  const job = newJob(tag)
  const body = `/usr/bin/ssh ${sshBaseArgs(server).map(shellQuote).join(' ')} ${shellQuote(userHost(server))} ${shellQuote(remoteCmd)} < ${shellQuote(localPath)}`
  writeScript(job, server, body)
  const { code, stdout, stderr } = await runJob(job, 120000)
  cleanupJob(job)
  if (stdout.includes('SHELFLUX_UP_EXISTS') || stdout.includes('SHELFLUX_UP_RACE')) {
    throw new Error(`远端目标文件已存在，未覆盖：${remotePath}`)
  }
  if (code !== 0 || !stdout.includes('SHELFLUX_UP_OK')) {
    const detail = stderr.trim() || stdout.trim()
    throw new Error(`CLI 传输文件失败: ${detail.slice(0, 240) || `退出码 ${code}`}`)
  }
  log('cliUpload ok', remotePath, 'bytes', size)
}

/** Upload one file through the CLI channel (no SFTP port-forward) */
export async function cliUpload(
  server: Server,
  local: string,
  remote: string,
  overwrite = false
): Promise<void> {
  assertMacCli()
  await cliUploadStream(server, local, remote, 'ul', overwrite)
}
