import { clipboard, dialog, shell, app, BrowserWindow } from 'electron'
import { execFile, spawn } from 'child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { homedir } from 'os'
import type { OpenWithApp } from '../../src/types'
import { log } from './logger'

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

export async function openWithDefaultApp(path: string): Promise<{ ok: boolean; message?: string }> {
  if (!path) return { ok: false, message: '文件路径为空' }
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

export function openWithProgram(filePath: string, programPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    log('openWithProgram', { filePath, programPath, platform: process.platform })
    // 应用被卸载/移动后给出可执行文案，而不是 spawn ENOENT
    if (!programPath || !existsSync(programPath)) {
      reject(new Error(`应用不存在或已被移动：${programPath || '（空路径）'}`))
      return
    }
    if (process.platform === 'darwin') {
      const isApp = programPath.endsWith('.app') || programPath.includes('.app/')
      if (isApp) {
        const appBundle = programPath.includes('.app/')
          ? programPath.slice(0, programPath.indexOf('.app') + 4)
          : programPath
        const child = spawn('open', ['-a', appBundle, filePath], { detached: true, stdio: 'ignore' })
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
        const child = spawn(programPath, [filePath], { detached: true, stdio: 'ignore' })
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
    const child = spawn(programPath, [filePath], { detached: true, stdio: 'ignore' })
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
  if (!p) return { ok: false, message: '路径为空，无法定位文件' }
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
    filters: [{ name: '可执行文件', extensions: ['exe', 'bat', 'cmd', 'com'] }],
    properties: ['openFile' as const]
  }
  const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (result.canceled || !result.filePaths[0]) return null
  return result.filePaths[0]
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

function windowsApps(ext: string): string[] {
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
  return common.filter((p) => existsSync(p))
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
    paths = windowsApps(ext)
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
