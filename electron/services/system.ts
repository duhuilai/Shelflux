import { clipboard, dialog, shell, app, BrowserWindow } from 'electron'
import { execFile, spawn } from 'child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { homedir } from 'os'
import type { OpenWithApp } from '../../src/types'
import { log } from './logger'
import { isLocalAbsolutePath } from '../../src/lib/local-path'

export function copyToClipboard(text: string): void {
  clipboard.writeText(text)
}

/**
 * 对外发布版本名。发布名为 0.01，但 SemVer 不允许前导零，
 * 因此 package.json 中记为等价的 0.1.0，仅在展示时还原成 0.01。
 */
export const APP_DISPLAY_VERSION = app.getVersion() === '0.1.0' ? '0.01' : app.getVersion()

export function readFromClipboard(): string {
  return clipboard.readText()
}

const WINDOWS_PROGRAM_EXTS = new Set(['.exe', '.com'])

/** Windows「打开方式」只允许原生可执行程序，禁止脚本与未知扩展名。 */
export function isAllowedWindowsProgramPath(pathValue: string): boolean {
  if (!isLocalAbsolutePath(pathValue)) return false
  const ext = pathValue.slice(pathValue.lastIndexOf('.')).toLowerCase()
  return WINDOWS_PROGRAM_EXTS.has(ext)
}

export function expandWindowsEnvironment(
  value: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => {
    const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())
    const replacement = key ? env[key] : undefined
    return replacement && !/[\0\r\n%]/.test(replacement) ? replacement : whole
  })
}

/** 从注册表 open command 中提取程序路径；仅做字符串解析，绝不执行命令。 */
export function parseWindowsCommandExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const raw = typeof command === 'string' ? command.trim() : ''
  if (!raw) return null
  let executable = ''
  if (raw.startsWith('"')) {
    const end = raw.indexOf('"', 1)
    if (end < 0) return null
    executable = raw.slice(1, end)
  } else {
    const match = /^((?:[A-Za-z]:\\|\\\\)[^\r\n"<>|?*]+?\.(?:exe|com))(?=\s|$)/i.exec(raw)
    if (!match) return null
    executable = match[1]
  }
  const expanded = expandWindowsEnvironment(executable.trim(), env)
  return isAllowedWindowsProgramPath(expanded) ? expanded : null
}

export function parseRegQueryStringValues(output: string): string[] {
  const values: string[] = []
  for (const line of String(output || '').split(/\r?\n/)) {
    const m = /\bREG_(?:EXPAND_)?SZ\b\s+(.+?)\s*$/.exec(line)
    if (m && m[1]) values.push(m[1].trim())
  }
  return values
}

export function parseRegQueryDefaultValue(output: string): string | null {
  for (const line of String(output || '').split(/\r?\n/)) {
    if (!/\(Default\)|\bREG_(?:EXPAND_)?SZ\b/.test(line)) continue
    const m = /\bREG_(?:EXPAND_)?SZ\b\s+(.+?)\s*$/.exec(line)
    if (m && m[1]) return m[1].trim()
  }
  return null
}

function queryRegistry(args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      args,
      { encoding: 'utf8', timeout: 3500, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err) resolve(null)
        else resolve(String(stdout || ''))
      }
    )
  })
}

async function registryDefault(key: string): Promise<string | null> {
  const out = await queryRegistry(['query', key, '/ve'])
  return out ? parseRegQueryDefaultValue(out) : null
}

/** 从 .lnk 二进制中提取可能的可执行文件路径；只读解析，不调用 shell 或 COM。 */
export function extractExecutablePathsFromShellLink(buffer: Buffer): string[] {
  const strings = [buffer.toString('utf16le'), buffer.toString('latin1')]
  const found = new Set<string>()
  const re = /(?:[A-Za-z]:\\|\\\\[^\\\0\r\n]+\\[^\\\0\r\n]+)(?:(?![<>:"|?*\0\r\n]).)*?\.(?:exe|com)(?=$|[\s,;"'\0\r\n])/gi
  for (const part of strings) {
    for (const chunk of part.split(/[\0\r\n]+/)) {
      const matches = chunk.match(re)
      if (!matches) continue
      for (const candidate of matches) {
        const cleaned = candidate.replace(/^[^A-Za-z\\]+/, '').trim()
        if (isAllowedWindowsProgramPath(cleaned)) found.add(cleaned)
      }
    }
  }
  return [...found]
}

function scanStartMenuExecutables(dirs: string[]): string[] {
  const found = new Set<string>()
  const visit = (dir: string, depth: number): void => {
    if (depth > 3) return
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names.slice(0, 500)) {
      const full = join(dir, name)
      try {
        const st = statSync(full)
        if (st.isDirectory()) {
          visit(full, depth + 1)
          continue
        }
        if (!/\.lnk$/i.test(name) || st.size > 1024 * 1024) continue
        const candidates = extractExecutablePathsFromShellLink(readFileSync(full))
        for (const p of candidates) if (existsSync(p)) found.add(p)
      } catch {
        /* 无权读取或快捷方式损坏时跳过 */
      }
    }
  }
  for (const dir of dirs) visit(dir, 0)
  return [...found]
}

export async function openWithDefaultApp(path: string): Promise<{ ok: boolean; message?: string }> {
  if (!isLocalAbsolutePath(path)) return { ok: false, message: '无效本地文件路径' }
  if (!existsSync(path)) {
    return { ok: false, message: `文件不存在或已被移动：${path}` }
  }
  try {
    // shell.openPath 成功时返回空字符串，失败时返回系统错误说明
    const err = await shell.openPath(path)
    return err ? { ok: false, message: err } : { ok: true }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) }
  }
}

const PROGRAM_SPAWN_OPTIONS = {
  detached: true,
  stdio: 'ignore' as const,
  shell: false,
  windowsHide: true
}

export const programSpawnOptions = Object.freeze(PROGRAM_SPAWN_OPTIONS)

export function validateOpenWithProgram(
  filePath: string,
  programPath: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (!isLocalAbsolutePath(filePath)) return '无效本地文件路径'
  if (!isLocalAbsolutePath(programPath)) return '无效本地应用程序路径'
  if (platform === 'win32' && !isAllowedWindowsProgramPath(programPath)) {
    return 'Windows 仅支持使用 .exe 或 .com 程序打开文件'
  }
  return null
}

export function openWithProgram(
  filePath: string,
  programPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  return new Promise((resolve, reject) => {
    log('openWithProgram', { filePath, programPath, platform })
    const invalid = validateOpenWithProgram(filePath, programPath, platform)
    if (invalid) {
      reject(new Error(invalid))
      return
    }
    if (!existsSync(filePath)) {
      reject(new Error(`文件不存在或已被移动：${filePath}`))
      return
    }
    // 应用被卸载/移动后给出可执行文案，而不是 spawn ENOENT
    if (!programPath || !existsSync(programPath)) {
      reject(new Error(`应用不存在或已被移动：${programPath || '（空路径）'}`))
      return
    }
    if (platform === 'darwin') {
      const isApp = programPath.endsWith('.app') || programPath.includes('.app/')
      if (isApp) {
        const appBundle = programPath.includes('.app/')
          ? programPath.slice(0, programPath.indexOf('.app') + 4)
          : programPath
        const child = spawn('open', ['-a', appBundle, filePath], PROGRAM_SPAWN_OPTIONS)
        child.on('error', (err) => {
          log('openWithProgram error', err)
          reject(err)
        })
        child.on('spawn', () => {
          child.unref()
          log('openWithProgram spawned ok')
          resolve()
        })
      } else {
        const child = spawn(programPath, [filePath], PROGRAM_SPAWN_OPTIONS)
        child.on('error', (err) => {
          log('openWithProgram error', err)
          reject(err)
        })
        child.on('spawn', () => {
          child.unref()
          resolve()
        })
      }
      return
    }
    const child = spawn(programPath, [filePath], PROGRAM_SPAWN_OPTIONS)
    child.on('error', reject)
    child.on('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

export type RevealResult = { ok: boolean; message?: string }

/**
 * 在系统文件管理器中定位本地文件。
 * 文件已被移动时退一步打开父目录；父目录也不存在才返回可执行错误，
 * 避免用户只看到“没反应”。
 */
export async function revealInFolder(targetPath: string): Promise<RevealResult> {
  const p = typeof targetPath === 'string' ? targetPath.trim() : ''
  if (!isLocalAbsolutePath(p)) return { ok: false, message: '无效本地路径，无法定位文件' }
  try {
    if (existsSync(p)) {
      shell.showItemInFolder(p)
      return { ok: true }
    }
    const parent = dirname(p)
    if (parent && parent !== p && existsSync(parent)) {
      const err = await shell.openPath(parent)
      if (err) return { ok: false, message: err }
      return { ok: true }
    }
    return { ok: false, message: '文件与所在目录都不存在，可能已被移动或删除' }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

type AppPick = { status: 'picked'; path: string } | { status: 'cancelled' } | { status: 'failed' }

function osascriptChooseApp(fileName?: string): Promise<AppPick> {
  return new Promise((resolve) => {
    log('osascriptChooseApp start')
    const prompt = fileName
      ? `选取一个应用程序以打开「${fileName.replace(/["\\]/g, ' ').slice(0, 80)}」`
      : '选取一个应用程序以打开选定的文稿'
    execFile(
      'osascript',
      [
        '-e',
        `POSIX path of (choose application with prompt "${prompt}" default location (path to applications folder))`
      ],
      { timeout: 180000, encoding: 'utf8' },
      (err, stdout, stderr) => {
        log('osascriptChooseApp result', {
          err: err ? String(err.message) : null,
          stdout,
          stderr
        })
        if (err) {
          // AppleScript 用户取消返回 -128；其余才是真正失败（才允许回退到 Electron 对话框）
          const cancelled = /-128|User canceled|用户已取消/i.test(`${err.message} ${stderr || ''}`)
          resolve(cancelled ? { status: 'cancelled' } : { status: 'failed' })
          return
        }
        const p = (stdout || '').trim().replace(/\/+$/, '')
        resolve(p ? { status: 'picked', path: p } : { status: 'cancelled' })
      }
    )
  })
}

export async function openWithDialog(targetPath?: string): Promise<string | null> {
  log('openWithDialog called', targetPath || '')
  try {
    const win0 = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    win0?.show()
    win0?.focus()
    if (process.platform === 'darwin') {
      try {
        app.focus({ steal: true })
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }

  if (process.platform === 'darwin') {
    // osascript is the only reliable way to pick a .app bundle on macOS
    const fileName = targetPath ? basename(targetPath) : undefined
    const pick = await osascriptChooseApp(fileName)
    if (pick.status === 'picked') {
      log('openWithDialog picked', pick.path)
      return pick.path
    }
    if (pick.status === 'cancelled') return null
    // Fallback: Electron dialog into /Applications (may not select .app as a package)
    try {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const opts = {
        title: '选取应用程序',
        defaultPath: '/Applications',
        buttonLabel: '打开',
        properties: ['openFile' as const, 'showHiddenFiles' as const]
      }
      const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (!result.canceled && result.filePaths[0]) {
        log('openWithDialog electron fallback', result.filePaths[0])
        return result.filePaths[0].replace(/\/+$/, '')
      }
      log('openWithDialog electron fallback canceled')
    } catch (err) {
      log('openWithDialog electron fallback error', err)
    }
    return null
  }

  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const opts = {
    title: '选择程序',
    message: '选择用来打开该文件的程序',
    filters: [{ name: 'Windows 应用程序', extensions: ['exe', 'com'] }],
    properties: ['openFile' as const]
  }
  const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (result.canceled || !result.filePaths[0]) return null
  const picked = result.filePaths[0]
  if (!isAllowedWindowsProgramPath(picked)) {
    throw new Error('请选择 .exe 或 .com 应用程序')
  }
  return picked
}

const APP_LIST_TTL = 5 * 60 * 1000
const appListCache = new Map<string, { at: number; apps: OpenWithApp[] }>()
const appIconCache = new Map<string, string | null>()

function extKey(extension: string): string {
  return extension.replace(/^\./, '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16)
}

/** LaunchServices 需要真实文件才能推断处理程序；用空探针文件即可，不必触碰用户数据 */
function probeFile(ext: string): string {
  const dir = join(app.getPath('temp'), 'shelflux-app-probe')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const p = join(dir, ext ? `probe.${ext}` : 'probe')
  if (!existsSync(p)) {
    try {
      writeFileSync(p, '')
    } catch {
      /* ignore */
    }
  }
  return p
}

/** 通过 NSWorkspace 查询 LaunchServices 的「打开方式」列表，顺序与 Finder 一致 */
function launchServicesApps(probe: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    const script = [
      "ObjC.import('AppKit');",
      `var u=$.NSURL.fileURLWithPath(${JSON.stringify(probe)});`,
      'var a=$.NSWorkspace.sharedWorkspace.URLsForApplicationsToOpenURL(u);',
      'JSON.stringify(a.js ? a.js.map(function(x){return ObjC.unwrap(x.path);}) : [])'
    ].join('\n')
    execFile('osascript', ['-l', 'JavaScript', '-e', script], { timeout: 5000, encoding: 'utf8' }, (err, stdout) => {
      if (err) {
        log('launchServicesApps error', err.message)
        resolve(null)
        return
      }
      try {
        const arr: unknown = JSON.parse((stdout || '').trim())
        resolve(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : null)
      } catch {
        resolve(null)
      }
    })
  })
}

function appDisplayName(appPath: string): string {
  const cut = appPath.includes('.app/') ? appPath.slice(0, appPath.indexOf('.app') + 4) : appPath
  return basename(cut).replace(/\.app$/i, '')
}

async function iconForApp(appPath: string): Promise<string | undefined> {
  if (appIconCache.has(appPath)) return appIconCache.get(appPath) || undefined
  try {
    const icon = await app.getFileIcon(appPath, { size: 'normal' })
    const url = icon.isEmpty() ? null : icon.toDataURL()
    appIconCache.set(appPath, url)
    return url || undefined
  } catch {
    appIconCache.set(appPath, null)
    return undefined
  }
}

function scanApplicationsFallback(ext: string): string[] {
  const dirs = ['/Applications', join(homedir(), 'Applications'), '/System/Applications'].filter((d) => existsSync(d))
  const preferred = /Visual Studio Code|Sublime Text|TextEdit|Preview|Pages|Numbers|Keynote|Terminal|iTerm|BBEdit|Cursor|WebStorm|IntelliJ|Xcode/i
  const found: string[] = []
  for (const dir of dirs) {
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!name.endsWith('.app')) continue
      const appPath = join(dir, name)
      const displayName = name.replace(/\.app$/, '')
      try {
        const plist = join(appPath, 'Contents', 'Info.plist')
        if (ext && existsSync(plist)) {
          const content = readFileSync(plist, 'utf8').toLowerCase()
          if (content.includes(`<string>${ext}</string>`) && content.includes('cfbundledocumenttypes')) {
            found.push(appPath)
            continue
          }
        }
      } catch {
        /* binary plist / unreadable */
      }
      if (preferred.test(displayName)) found.push(appPath)
    }
  }
  return found
}

async function windowsApps(ext: string): Promise<string[]> {
  const candidates: string[] = []
  const add = (p: string): void => {
    if (!isAllowedWindowsProgramPath(p) || !existsSync(p)) return
    candidates.push(p)
  }

  // 1) 当前扩展名的系统关联命令（只解析字符串，绝不通过 shell 执行）
  const progId = await registryDefault(`HKCR\\.${ext}`)
  if (progId) {
    const command = await registryDefault(`HKCR\\${progId}\\shell\\open\\command`)
    if (command) {
      const exe = parseWindowsCommandExecutable(command)
      if (exe) add(exe)
    }
  }

  // 2) 注册表 App Paths + OpenWithList
  const appPathRoots = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths'
  ]
  const registered: string[] = []
  for (const key of appPathRoots) {
    const out = await queryRegistry(['query', key, '/s', '/ve'])
    if (out) registered.push(...parseRegQueryStringValues(out))
  }
  for (const p of registered) add(p)

  const byBasename = new Map<string, string>()
  for (const p of registered) {
    if (!isAllowedWindowsProgramPath(p)) continue
    byBasename.set(basename(p).toLowerCase(), p)
  }
  if (ext) {
    const listOut = await queryRegistry([
      'query',
      `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.${ext}\\OpenWithList`,
      '/s'
    ])
    if (listOut) {
      for (const value of parseRegQueryStringValues(listOut)) {
        const name = basename(value).toLowerCase()
        const resolved = byBasename.get(name)
        if (resolved) add(resolved)
      }
    }
  }

  // 3) 开始菜单快捷方式（只读解析 .lnk，不执行快捷方式）
  const startMenus = [
    join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    process.env.ProgramData
      ? join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      : ''
  ].filter(Boolean)
  const linked = scanStartMenuExecutables(startMenus)
  const useful = /visual studio code|notepad\+\+|sublime|firefox|chrome|edge|winword|excel|powerpnt|photos|paint|7-?zip|winrar|vlc/i
  for (const p of linked) {
    if (useful.test(basename(p))) add(p)
  }

  // 4) 固定路径回退，保证新安装或注册表缺项时仍可用
  const common = [
    'C:\\Program Files\\Microsoft VS Code\\Code.exe',
    'C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe',
    'C:\\Program Files\\Notepad++\\notepad++.exe',
    'C:\\Program Files\\Sublime Text\\sublime_text.exe',
    'C:\\Windows\\System32\\notepad.exe',
    'C:\\Windows\\notepad.exe'
  ]
  if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'gif' || ext === 'webp' || ext === 'svg') {
    common.unshift('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
    common.unshift('C:\\Program Files\\Microsoft Edge\\Application\\msedge.exe')
  }
  for (const p of common) add(p)

  const unique: string[] = []
  const seen = new Set<string>()
  for (const p of candidates) {
    const key = p.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(p)
    if (unique.length >= 8) break
  }
  return unique
}

/**
 * 返回该扩展名可用的「打开方式」应用列表（含图标），最多 8 个。
 * macOS 优先走 LaunchServices（与 Finder 一致），失败再回退目录扫描。
 */
export async function getOpenWithApps(extension: string, force = false): Promise<OpenWithApp[]> {
  const ext = extKey(extension)
  const cached = appListCache.get(ext)
  if (!force && cached && Date.now() - cached.at < APP_LIST_TTL) return cached.apps

  let paths: string[] = []
  if (process.platform === 'darwin') {
    const found = await launchServicesApps(probeFile(ext))
    paths = (found || []).filter(
      (p) =>
        p.endsWith('.app') &&
        existsSync(p) &&
        !p.includes('/Contents/') &&
        !p.includes('/Library/Application Support/') &&
        !p.includes('/Applications (Parallels)/')
    )
    if (paths.length === 0) paths = scanApplicationsFallback(ext)
  } else if (process.platform === 'win32') {
    paths = await windowsApps(ext)
  } else {
    paths = ['/usr/bin/xdg-open'].filter((p) => existsSync(p))
  }

  const apps: OpenWithApp[] = []
  const seen = new Set<string>()
  for (const appPath of paths.slice(0, 8)) {
    const name = appDisplayName(appPath)
    if (!name || seen.has(name)) continue
    seen.add(name)
    apps.push({
      name,
      path: appPath,
      iconDataUrl: await iconForApp(appPath),
      isSuggestedDefault: apps.length === 0
    })
  }

  appListCache.set(ext, { at: Date.now(), apps })
  log('getOpenWithApps', ext, apps.map((a) => a.name))
  return apps
}

export function getAppInfo() {
  return {
    version: APP_DISPLAY_VERSION,
    dataDir: app.getPath('userData'),
    homeDir: homedir()
  }
}

export async function selectImportFile(): Promise<string | null> {
  const win = BrowserWindow.getFocusedWindow()
  const result = await dialog.showOpenDialog(win!, {
    title: '导入服务器配置',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile']
  })
  if (result.canceled || !result.filePaths[0]) return null
  return result.filePaths[0]
}

export async function selectDirectory(): Promise<string | null> {
  const win = BrowserWindow.getFocusedWindow()
  const opts = {
    title: '选择目录',
    properties: ['openDirectory' as const, 'createDirectory' as const]
  }
  const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (result.canceled || !result.filePaths[0]) return null
  return result.filePaths[0]
}

/** Save dialog for plain-text exports (session scrollback). */
export async function saveTextFile(defaultName: string): Promise<string | null> {
  const win = BrowserWindow.getFocusedWindow()
  const result = await dialog.showSaveDialog(win!, {
    title: '导出为文本',
    defaultPath: join(app.getPath('downloads') || homedir(), defaultName),
    filters: [{ name: '文本文件', extensions: ['txt'] }]
  })
  if (result.canceled || !result.filePath) return null
  return result.filePath
}

export async function saveExportFile(defaultName: string): Promise<string | null> {
  const win = BrowserWindow.getFocusedWindow()
  const result = await dialog.showSaveDialog(win!, {
    title: '导出服务器配置',
    defaultPath: join(app.getPath('downloads') || homedir(), defaultName),
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (result.canceled || !result.filePath) return null
  return result.filePath
}
