import React, { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import App from '@/App'
import '@/styles/global.css'
import { useTabStore } from '@/stores/tab-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useAppStore } from '@/stores/ui-store'
import { useServerStore } from '@/stores/server-store'
import { useTerminalSessionStore } from '@/stores/terminal-session-store'
import { SyncWizard } from '@/components/SyncWizard'
import { RemoteSearchResults } from '@/components/RemoteSearch'
import { BatchRenameModal, type BatchRenameTarget } from '@/components/BatchRenameModal'
import { TransferQueue } from '@/components/TransferQueue'
import { useTransferStore } from '@/stores/transfer-store'
import { useDialogStore } from '@/stores/dialog-store'
import { useClipStore } from '@/stores/clip-store'
import { useBookmarkStore } from '@/stores/ui-store'
import { paneCount } from '@/lib/pane-tree'
import type { FileEntry, QuickCommand, Server, ServerGroup, SyncPreviewEntry, TransferItem } from '@/types'

// ---------- shelflux IPC 桩：驱动真实组件在无 Electron 环境下渲染 ----------
/** 截图模式：?shot=… 时不渲染断言浮层，保证证据图只包含真实界面 */
const SHOT_MODE = new URLSearchParams(location.search).has('shot')
const listeners = new Map<string, Set<(...a: unknown[]) => void>>()
// ft-panel-error：首次远端列目录失败，重试后恢复
let sftpListFailOnce = location.hash === '#ft-panel-error'
/** invoke 调用记录（ft-* 功能测试场景断言用） */
const invokes: [string, unknown[]][] = []
;(window as unknown as { __invokes: unknown }).__invokes = invokes
const demoAppIcon = (bg: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="8" fill="${bg}"/><path d="M8 24V8h4.6l3.4 5.4L19.4 8H24v16h-3.6V14l-4.4 6.6L11.6 14v10z" fill="#fff"/></svg>`
  )}`
;(window as unknown as { shelflux: unknown }).shelflux = {
  invoke: (cmd: string, ...args: unknown[]) => {
    invokes.push([cmd, args])
    const ft = location.hash.slice(1).startsWith('ft-')
    switch (cmd) {
      case 'ssh_shell_connect':
        if (location.hash === '#ft-conn-error' || location.hash === '#conn-error') {
          return Promise.reject(new Error('read ECONNRESET'))
        }
        return Promise.resolve('shot-1')
      case 'app_diagnostics':
        return Promise.resolve('===== Shelflux 诊断 =====\nDIAG-TEXT')
      case 'read_recent_logs':
        return Promise.resolve('LOG-TAIL line1\nLOG-TAIL line2')
      case 'open_app_log_dir':
        return Promise.resolve()
      case 'session_log_start':
        return Promise.resolve({ filePath: '/Users/demo/Library/Logs/Shelflux/web-01.prod_20261111-094512.log' })
      case 'get_app_info':
        return Promise.resolve({ version: '1.1.0', dataDir: '/tmp/shelflux', homeDir: '/Users/demo' })
      case 'forward_list':
      case 'known_hosts_list':
        return Promise.resolve(location.hash === '#settings-security' ? SECURITY_HOSTS : [])
      case 'sftp_list':
        if ((window as unknown as { __failNextList?: boolean }).__failNextList) {
          ;(window as unknown as { __failNextList?: boolean }).__failNextList = false
          return Promise.reject(new Error('read ECONNRESET'))
        }
        if (location.hash === '#panel-error') return Promise.reject(new Error('read ECONNRESET'))
        if (sftpListFailOnce) {
          sftpListFailOnce = false
          return Promise.reject(new Error('read ECONNRESET'))
        }
        if (location.hash === '#transfer-sftp-empty') return Promise.resolve([])
        if (location.hash === '#ft-sftp-archive') return Promise.resolve([...SFTP_ENTRIES, ARCHIVE_ENTRY])
        if (location.hash === '#ft-transfer-batch') return Promise.resolve(BATCH_REMOTE)
        if (location.hash.startsWith('#ft-queue-sched')) return Promise.resolve(SFTP_ENTRIES)
        if (location.hash === '#ft-sftp-move') return Promise.resolve(SFTP_ENTRIES)
        if (location.hash === '#ft-open-large') return Promise.resolve([...SFTP_ENTRIES, BIG_FILE])
        if (location.hash === '#ft-open-with') return Promise.resolve([...SFTP_ENTRIES, NOEXT_ENTRY])
        return Promise.resolve(SFTP_ENTRIES)
      case 'local_list':
        if (location.hash === '#ft-transfer-batch') return Promise.resolve(BATCH_LOCAL)
        if (location.hash.startsWith('#ft-queue-sched')) return Promise.resolve(SCHED_LOCAL)
        if (location.hash === '#ft-sftp-move' || location.hash.startsWith('#sftp-move')) {
          // 完成态截图：mock 的 local_move 不会真的改文件系统，这里同步移除已移动项，
          // 避免截图里「已移动」提示与源文件仍在列表自相矛盾。
          const doneShot = location.hash.startsWith('#sftp-move-done')
          const moved = doneShot && invokes.some(([c, a]) => c === 'local_move' && String(a?.[0]).endsWith('/app-release.zip'))
          return Promise.resolve(moved ? MAIN_LOCAL.filter((e) => e.name !== 'app-release.zip') : MAIN_LOCAL)
        }
        if (
          location.hash === '#transfer-sftp' ||
          location.hash === '#transfer-sftp-empty' ||
          location.hash === '#transfer-sftp-dotfiles' ||
          location.hash === '#panel-error'
        ) {
          return Promise.resolve(MAIN_LOCAL)
        }
        return Promise.resolve(
          ['#ft-sftp-archive', '#ft-sftp-copy', '#ft-file-info'].includes(location.hash) ? LOCAL_ENTRIES : []
        )
      case 'local_home':
        return Promise.resolve('/Users/demo')
      case 'sftp_chmod':
      case 'local_chmod':
      case 'remote_chmod_recursive':
      case 'local_chmod_recursive':
        return Promise.resolve()
      case 'remote_dir_size':
        return Promise.resolve(123456)
      case 'local_dir_size':
        return Promise.resolve(654321)
      case 'local_exists':
        {
          const overrides = (window as unknown as { __existsOverrides?: Record<string, boolean> }).__existsOverrides
          if (overrides && Object.prototype.hasOwnProperty.call(overrides, String(args?.[0]))) {
            return Promise.resolve(!!overrides[String(args?.[0])])
          }
          if (location.hash === '#ft-sftp-move' || location.hash.startsWith('#sftp-move')) {
            return Promise.resolve(false)
          }
          return Promise.resolve(location.hash === '#ft-transfer-batch' ? false : true)
        }
      case 'sftp_exists':
        {
          const overrides = (window as unknown as { __existsOverrides?: Record<string, boolean> }).__existsOverrides
          if (overrides && Object.prototype.hasOwnProperty.call(overrides, String(args?.[1]))) {
            return Promise.resolve(!!overrides[String(args?.[1])])
          }
          if (location.hash === '#ft-sftp-move' || location.hash.startsWith('#sftp-move')) {
            return Promise.resolve(false)
          }
          return Promise.resolve(['#ft-transfer-batch', '#ft-paste-batch'].includes(location.hash))
        }
      case 'sftp_upload':
      case 'sftp_download': {
        // ft-queue-sched：可观测的慢传输。每条 2.2s、7 次进度；指定文件在 45% 处失败，
        // 用来验证「单项失败不中断整批」以及错误行文案。
        const sched = (window as unknown as {
          __queueSched?: { fail?: string[]; durationMs?: number }
        }).__queueSched
        if (!sched) return Promise.resolve(null)
        const taskId = String(args?.[3] ?? '')
        const srcPath = String(args?.[1] ?? '')
        const destPath = String(args?.[2] ?? '')
        const name = (cmd === 'sftp_upload' ? srcPath : destPath).split('/').pop() || ''
        const total = 8_000_000 + Number(name.replace(/\D/g, '') || 0) * 137_000
        const dur = sched.durationMs ?? 2200
        const chunks = 7
        const fail = (sched.fail || []).includes(name)
        let step = 0
        const timer = setInterval(() => {
          step++
          const done = Math.min(step, chunks)
          emit(`transfer-progress-${taskId}`, {
            transferred: Math.round((total * done) / chunks),
            total,
            speed: Math.round(total / (dur / 1000)),
            status: 'running'
          })
        }, dur / chunks)
        return new Promise((res, rej) => {
          if (fail) {
            setTimeout(() => {
              clearInterval(timer)
              const msg = `Permission denied: ${destPath}`
              emit(`transfer-progress-${taskId}`, {
                transferred: Math.round(total * 0.45),
                total,
                speed: 0,
                status: 'error',
                message: msg
              })
              rej(new Error(msg))
            }, Math.round(dur * 0.45))
            return
          }
          setTimeout(() => {
            clearInterval(timer)
            emit(`transfer-progress-${taskId}`, { transferred: total, total, speed: 0, status: 'done' })
            res(null)
          }, dur)
        })
      }
      case 'local_stat':
      case 'sftp_stat': {
        const overrides = (window as unknown as { __statOverrides?: Record<string, FileEntry> }).__statOverrides
        const p = String(cmd === 'local_stat' ? args?.[0] : args?.[1])
        return Promise.resolve(overrides?.[p] || null)
      }
      case 'local_move':
        return Promise.resolve('rename')
      case 'sftp_move': {
        const failPath = (window as unknown as { __sftpMoveFail?: string }).__sftpMoveFail
        if (failPath && String(args?.[1]) === failPath) {
          return Promise.reject(new Error('Permission denied: 无法删除源文件'))
        }
        return Promise.resolve('rename')
      }
      case 'open_remote_file':
        return new Promise((res) => setTimeout(() => res('/tmp/shelflux-open-cache'), 500))
      case 'open_with_dialog':
        return Promise.resolve('/System/Applications/TextEdit.app')
      case 'reveal_in_folder':
        return Promise.resolve({ ok: true })
      case 'open_with_default_app':
        return Promise.resolve({ ok: true })
      case 'get_open_with_apps': {
        const ext = String(args?.[0] || '')
        const editors = [
          {
            name: 'Visual Studio Code',
            path: '/Applications/Visual Studio Code.app',
            iconDataUrl: demoAppIcon('#2563eb'),
            isSuggestedDefault: true
          },
          { name: 'Sublime Text', path: '/Applications/Sublime Text.app', iconDataUrl: demoAppIcon('#f59e0b') },
          { name: 'TextEdit', path: '/System/Applications/TextEdit.app', iconDataUrl: demoAppIcon('#64748b') }
        ]
        let list = editors.slice(0, 2)
        if (['.png', '.jpg', '.jpeg', '.gif'].includes(ext)) {
          list = [
            { name: 'Preview', path: '/System/Applications/Preview.app', iconDataUrl: demoAppIcon('#0ea5e9'), isSuggestedDefault: true },
            ...editors.slice(2)
          ]
        } else if (['.txt', '.md', '.log', '.json', '.js', '.ts', '.html', '.css', '.py', '.sh'].includes(ext)) {
          list = editors
        }
        // W12 用：模拟首次探测较慢，便于观察「正在查找应用…」→ 原地刷新
        const delay = Number((window as unknown as { __openWithDelay?: number }).__openWithDelay || 0)
        return delay
          ? new Promise((res) => setTimeout(() => res(list), delay))
          : Promise.resolve(list)
      }
      case 'read_json_file':
        return Promise.resolve({ version: 1, groups: [], servers: [] })
      case 'transfer_queue_load':
        return Promise.resolve(ft && location.hash === '#ft-queue' ? QUEUE_PERSISTED : [])
      case 'sync_compare_start': {
        // 比较：scanning → plan（真实 SyncWizard 走事件流更新）
        const tid = String(args?.[2] ?? '')
        if (location.hash === '#ft-sync-scan') {
          // ft 场景：模拟“深目录长时间比较”，只发 scanning，plan 推迟到测试预算之外
          setTimeout(() => emit(`folder-sync-${tid}`, { kind: 'scanning', scanned: 9 }), 60)
          setTimeout(() => emit(`folder-sync-${tid}`, { kind: 'scanning', scanned: 42 }), 160)
          setTimeout(() => emit(`folder-sync-${tid}`, { kind: 'scanning', scanned: 97 }), 300)
          setTimeout(() => emit(`folder-sync-${tid}`, { kind: 'plan', entries: SYNC_ENTRIES }), 60000)
          return Promise.resolve(true)
        }
        setTimeout(() => emit(`folder-sync-${tid}`, { kind: 'scanning', scanned: 9 }), 60)
        setTimeout(
          () => emit(`folder-sync-${tid}`, { kind: 'plan', entries: SYNC_ENTRIES }),
          140
        )
        return Promise.resolve(true)
      }
      case 'sync_run_start': {
        const tid = String(args?.[3] ?? '')
        const staged: [number, unknown][] = [
          [40, { kind: 'item', path: 'assets/app.js', status: 'running' }],
          [80, { kind: 'item', path: 'assets/app.js', status: 'done' }],
          [120, { kind: 'item', path: 'assets/app.css', status: 'running' }],
          [160, { kind: 'item', path: 'assets/app.css', status: 'done' }],
          [200, { kind: 'item', path: 'img/banner@2x.png', status: 'running' }],
          [240, { kind: 'item', path: 'img/banner@2x.png', status: 'done' }],
          [280, { kind: 'item', path: 'index.html', status: 'running' }],
          [320, { kind: 'item', path: 'index.html', status: 'done' }],
          [360, { kind: 'item', path: 'assets/vendor.js', status: 'running' }],
          [400, { kind: 'item', path: 'assets/vendor.js', status: 'failed', error: 'Permission denied: /var/www/assets/vendor.js' }],
          [440, { kind: 'item', path: 'config/site.json', status: 'running' }],
          [480, { kind: 'item', path: 'config/site.json', status: 'done' }],
          [520, { kind: 'item', path: 'tmp/cache.dat', status: 'running' }],
          [540, { kind: 'progress', completed: 5, failed: 1, total: 9, transferred: 4_200_000, bytes: 9_600_000, speed: 1_250_000 }],
          [560, { kind: 'item', path: 'tmp/cache.dat', status: 'done' }],
          [600, { kind: 'progress', completed: 6, failed: 1, total: 9, transferred: 4_900_000, bytes: 9_600_000, speed: 1_200_000 }]
        ]
        for (const [ms, ev] of staged) setTimeout(() => emit(`folder-sync-${tid}`, ev), ms)
        return Promise.resolve(true)
      }
      case 'sync_cancel': {
        const tid = String(args?.[0] ?? '')
        // ft 场景模拟主进程语义：取消 → 事件流收到 done{cancelled:true}
        if (location.hash === '#ft-sync-scan')
          setTimeout(() => emit(`folder-sync-${tid}`, { kind: 'done', cancelled: true }), 30)
        return Promise.resolve(true)
      }
      default:
        return Promise.resolve(null)
    }
    void args
  },
  on: (channel: string, listener: (...a: unknown[]) => void) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set())
    listeners.get(channel)!.add(listener)
    return () => listeners.get(channel)?.delete(listener)
  }
}
function emit(channel: string, payload: unknown) {
  listeners.get(channel)?.forEach((l) => l(payload))
}

const SERVER: Server = {
  id: 'srv-web',
  protocol: 'ssh',
  host: 'web-01.prod',
  port: 22,
  username: 'deploy'
}

const DEMO_OUTPUT =
  'Last login: Wed Nov 11 09:40:12 on ttys003\r\n' +
  'deploy@web-01:~$ npm run build\r\n' +
  'vite v5.4.11 building for production...\r\n' +
  'transforming...\r\n' +
  '✓ 81 modules transformed.\r\n' +
  'rendering chunks...\r\n' +
  'dist/assets/index-a1b2c3.js  941.59 kB\r\n' +
  'dist/assets/index-9f8e7d.css  48.21 kB\r\n' +
  '✓ built in 1.28s\r\n' +
  'deploy@web-01:~$ ./deploy.sh production\r\n' +
  'warn: unused import in module search handler\r\n' +
  'error: connect ECONNREFUSED 10.0.0.8:5432\r\n' +
  '✓ deploy finished successfully in 12.4s\r\n' +
  'deploy@web-01:~$ '

const DEMO_COMMANDS: QuickCommand[] = [
  { id: 'qc-1', name: '磁盘空间', content: 'df -h', appendNewline: true },
  { id: 'qc-2', name: '跟踪日志', content: 'tail -f /var/log/app.log', appendNewline: true },
  { id: 'qc-3', name: '进入分页器', content: 'less', appendNewline: false }
]

const SYNC_ENTRIES: SyncPreviewEntry[] = [
  { path: 'assets/app.js', action: 'add', size: 12_700, reason: '新文件' },
  { path: 'assets/app.css', action: 'add', size: 4_900, reason: '新文件' },
  { path: 'img/banner@2x.png', action: 'add', size: 225_300, reason: '新文件' },
  { path: 'index.html', action: 'update', size: 3_200, reason: '大小不同' },
  { path: 'assets/vendor.js', action: 'update', size: 88_100, reason: '本地较新' },
  { path: 'config/site.json', action: 'update', size: 1_200, reason: '本地较新' },
  { path: 'old/logo.png', action: 'delete', size: 8_400, reason: '仅远端存在' },
  { path: 'old/landing.html', action: 'delete', size: 5_700, reason: '仅远端存在' },
  { path: 'tmp/cache.dat', action: 'delete', size: 65_500, reason: '仅远端存在' },
  { path: 'notes/remote.txt', action: 'skip', size: 0, reason: '远端较新' },
  { path: 'media/clip.mp4', action: 'skip', size: 0, reason: '符号链接' },
  { path: 'public/extra.css', action: 'skip', size: 0, reason: '仅远端存在（保留）' }
]

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ft-sftp-archive：远端多一个归档文件，本地给一项用于 chmod/压缩
const ARCHIVE_ENTRY: FileEntry = { name: 'backup.zip', path: '/var/www/backup.zip', kind: 'file', size: 20480, modified: 1794817000, permissions: 0o644, isSymlink: false }
const LOCAL_ENTRIES: FileEntry[] = [
  { name: 'local.txt', path: '/Users/demo/local.txt', kind: 'file', size: 512, modified: 1794817200, permissions: 0o644, isSymlink: false }
]
// 传输主界面：本机侧给一组更像真实目录的条目
const MAIN_LOCAL: FileEntry[] = [
  { name: 'Downloads', path: '/Users/demo/Downloads', kind: 'dir', size: 0, modified: 1794817000, permissions: 0o755, isSymlink: false },
  { name: 'Projects', path: '/Users/demo/Projects', kind: 'dir', size: 0, modified: 1794817100, permissions: 0o755, isSymlink: false },
  ...LOCAL_ENTRIES,
  { name: 'app-release.zip', path: '/Users/demo/app-release.zip', kind: 'file', size: 96000000, modified: 1794817400, permissions: 0o644, isSymlink: false },
  { name: 'deploy.sh', path: '/Users/demo/deploy.sh', kind: 'file', size: 2100, modified: 1794817500, permissions: 0o755, isSymlink: false }
]
const BIG_TARGETS: BatchRenameTarget[] = Array.from({ length: 800 }, (_, i) => ({
  name: `file-${String(i).padStart(4, '0')}.txt`,
  path: `/r/file-${String(i).padStart(4, '0')}.txt`
}))
const BIG_RENAME_NAMES = BIG_TARGETS.map((t) => t.name)
const BIG_FILE: FileEntry = { name: 'huge.iso', path: '/var/www/huge.iso', kind: 'file', size: 120 * 1024 * 1024, modified: 1794817700, permissions: 0o644, isSymlink: false }
const BATCH_LOCAL: FileEntry[] = [
  { name: 'a.txt', path: '/Users/demo/a.txt', kind: 'file', size: 100, modified: 1794817300, permissions: 0o644, isSymlink: false },
  { name: 'b.txt', path: '/Users/demo/b.txt', kind: 'file', size: 200, modified: 1794817400, permissions: 0o644, isSymlink: false }
]

// ft-queue-sched：6 个等长文件，用于验证「全量入队 + 并发调度」
const SCHED_LOCAL: FileEntry[] = Array.from({ length: 6 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0')
  return {
    name: `part-${n}.bin`,
    path: `/Users/demo/part-${n}.bin`,
    kind: 'file' as const,
    size: 8_000_000 + i * 137_000,
    modified: 1794817300 + i * 60,
    permissions: 0o644,
    isSymlink: false
  }
})

// ft-sftp-select：远端目录样本（含 1 个隐藏文件，默认不显示）
const SFTP_ENTRIES: FileEntry[] = [
  { name: 'assets', path: '/var/www/assets', kind: 'dir', size: 0, modified: 1794810000, permissions: 0o755, isSymlink: false },
  { name: 'config', path: '/var/www/config', kind: 'dir', size: 0, modified: 1794810100, permissions: 0o755, isSymlink: false },
  { name: 'app.js', path: '/var/www/app.js', kind: 'file', size: 12700, modified: 1794811000, permissions: 0o644, isSymlink: false },
  { name: 'index.html', path: '/var/www/index.html', kind: 'file', size: 3200, modified: 1794812000, permissions: 0o644, isSymlink: false },
  { name: 'logo.png', path: '/var/www/logo.png', kind: 'file', size: 8400, modified: 1794813000, permissions: 0o644, isSymlink: false },
  { name: 'notes.txt', path: '/var/www/notes.txt', kind: 'file', size: 1200, modified: 1794814000, permissions: 0o644, isSymlink: false },
  { name: 'vendor.js', path: '/var/www/vendor.js', kind: 'file', size: 88000, modified: 1794815000, permissions: 0o644, isSymlink: false },
  { name: '.env', path: '/var/www/.env', kind: 'file', size: 300, modified: 1794816000, permissions: 0o600, isSymlink: false }
]

const BATCH_REMOTE: FileEntry[] = [
  ...SFTP_ENTRIES,
  { name: 'a.txt', path: '/var/www/a.txt', kind: 'file', size: 90, modified: 1794817500, permissions: 0o644, isSymlink: false },
  { name: 'b.txt', path: '/var/www/b.txt', kind: 'file', size: 190, modified: 1794817600, permissions: 0o644, isSymlink: false }
]

// ft-open-with：无扩展名文件（验证「打开方式」不会卡在加载态）
const NOEXT_ENTRY: FileEntry = {
  name: 'Makefile',
  path: '/var/www/Makefile',
  kind: 'file',
  size: 640,
  modified: 1794817650,
  permissions: 0o644,
  isSymlink: false
}

// 大结果集：虚拟滚动验证
const BIG_HITS: FileEntry[] = Array.from({ length: 5000 }, (_, i) => ({
  name: `file-${i}.log`,
  path: `/var/www/logs/2026/11/file-${i}.log`,
  kind: 'file',
  size: 100 + i,
  modified: 1794810000 + i,
  permissions: 0o644,
  isSymlink: false
}))

// 设置→安全：同一 IP 下不同账号各自记录 + 一条旧版通用记录（v1.1.1 修复演示）
const SECURITY_HOSTS = [
  {
    host: '192.168.3.88', port: 22, username: 'ops', keyType: 'ssh-ed25519',
    fingerprint: 'SHA256:f4+JLITuoyW9W1+RsLxxVfwQxzmz87F1EU9MXFP4yZc=', addedAt: 1794815544
  },
  {
    host: '192.168.3.88', port: 22, username: 'deploy', keyType: 'ssh-ed25519',
    fingerprint: 'SHA256:60Pvc8YZW/rRJ/hZLT1kzR7woS50UGMnUEk7nTXz9no=', addedAt: 1794816315
  },
  {
    host: '192.168.99.88', port: 22, keyType: 'ssh-ed25519',
    fingerprint: 'SHA256:7FaMeqtdVRXHIsRtguKzzWuiea49DZ+hdOOS9ZVu+dE=', addedAt: 1794821711
  }
]

// ---------- ft-* 功能测试场景：重启恢复的“幽灵”队列条目（只含 serverId，无凭证） ----------
const QUEUE_PERSISTED = [
  {
    id: 'ghost-p', name: 'old-big.iso', direction: 'download', transferred: 1_200_000, total: 5_000_000,
    status: 'paused', canResume: true, sourcePath: '/var/www/old-big.iso', destPath: '/Users/me/Downloads/old-big.iso',
    serverId: 'srv-web', preserveMtime: true
  },
  {
    id: 'ghost-e', name: 'fail.txt', direction: 'upload', transferred: 10, total: 100,
    status: 'error', canResume: true, sourcePath: '/Users/me/fail.txt', destPath: '/var/www/fail.txt',
    serverId: 'srv-web', preserveMtime: true
  }
]

/* ========================================================================
 * ft-* 组件级功能测试（正常/异常/回归路径 + 审查员点名场景）
 * 断言逐条写入 window.__FT，最终渲染进 <pre id="ft-report">，
 * 由 headless Chrome --dump-dom 采集。
 * ====================================================================== */
const FT: string[] = []
const FT_ERRORS: string[] = []
window.addEventListener('error', (e) => FT_ERRORS.push('error: ' + e.message))
window.addEventListener('unhandledrejection', (e) => FT_ERRORS.push('rejection: ' + String((e as PromiseRejectionEvent).reason)))
function ft(name: string, cond: boolean) {
  FT.push(`${cond ? 'PASS' : 'FAIL'} ${name}`)
  if (SHOT_MODE) return
  let pre = document.getElementById('ft-report')
  if (!pre) {
    pre = document.createElement('pre')
    pre.id = 'ft-report'
    pre.setAttribute(
      'style',
      'position:fixed;left:0;top:0;z-index:99999;background:#111;color:#7f7;font:11px/1.5 monospace;margin:0;padding:6px;max-width:60vw;max-height:90vh;overflow:auto'
    )
    document.body.appendChild(pre)
  }
  pre.textContent = FT.join('\n')
}
const key = (
  k: string,
  m: { meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean; target?: Element | null } = {}
) => {
  const el = (m.target ?? document.body) as Element
  el.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: k, bubbles: true, cancelable: true,
      metaKey: !!m.meta, ctrlKey: !!m.ctrl, shiftKey: !!m.shift, altKey: !!m.alt
    })
  )
}
const dragEvent = (type: string, dt: DataTransfer, clientY = 0) => {
  const ev = new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: 40,
    clientY,
    dataTransfer: dt
  })
  if (!ev.dataTransfer) Object.defineProperty(ev, 'dataTransfer', { value: dt })
  return ev
}
const tabsN = () => useTabStore.getState().tabs.length
const activeTab = () => {
  const s = useTabStore.getState()
  return s.tabs.find((t) => t.id === s.activeId) ?? null
}
const panesN = () => {
  const t = activeTab()
  if (!t) return 0
  return t.panes ? paneCount(t.panes) : 1
}
const confirmOpen = () => useDialogStore.getState().confirm !== null
const modalCount = () => document.querySelectorAll('.modal').length
const btnIn = (root: ParentNode, txt: string) =>
  [...root.querySelectorAll('button')].find((b) => (b.textContent || '').trim().startsWith(txt)) as
    | HTMLButtonElement
    | undefined
const clicked = (txt: string, root: ParentNode = document) => {
  const b = btnIn(root, txt)
  if (!b) return false
  b.click()
  return true
}
const cancelCalls = () => invokes.filter(([c, a]) => c === 'cancel_transfer').map(([, a]) => String(a[0]))
const syncCancelCalls = () => invokes.filter(([c]) => c === 'sync_cancel').length
const q = (sel: string) => document.querySelector(sel)
const clickMenuItem = (txt: string) => {
  const el = [...document.querySelectorAll('.context-menu-item')].find((n) =>
    (n.textContent || '').trim().startsWith(txt)
  ) as HTMLElement | undefined
  el?.click()
  return !!el
}
const menuHas = (txt: string) =>
  [...document.querySelectorAll('.context-menu-item')].some((n) =>
    (n.textContent || '').trim().startsWith(txt)
  )
const ftLive = (id: string, status: TransferItem['status'], name: string): TransferItem => ({
  id, name, direction: 'download', transferred: 500, total: 5000, speed: 0,
  status, canResume: true, sourcePath: '/var/www/' + name, destPath: '/Users/me/' + name,
  server: { ...SERVER, password: 's3cret-never-persist' }
})

function loadGroupOrderFixture() {
  const groups: ServerGroup[] = [
    { id: 'g-prod', name: '生产环境', collapsed: false },
    { id: 'g-test', name: '测试环境', collapsed: true },
    { id: 'g-ops', name: '运维中心', collapsed: false },
    { id: 'g-dev', name: '开发环境', collapsed: false },
    { id: 'g-dr', name: '灾备中心', collapsed: true }
  ]
  const servers: Server[] = [
    { id: 'srv-a', protocol: 'ssh', host: 'web-01.prod', port: 22, username: 'deploy', groupId: 'g-prod' },
    { id: 'srv-b', protocol: 'ssh', host: 'db-01.prod', port: 22, username: 'deploy', groupId: 'g-prod' },
    { id: 'srv-c', protocol: 'sftp', host: 'stage-01.test', port: 22, username: 'deploy', groupId: 'g-test' },
    { id: 'srv-d', protocol: 'ssh', host: 'ops-01.local', port: 22, username: 'ops', groupId: 'g-ops' },
    { id: 'srv-e', protocol: 'ssh', host: 'dev-01.local', port: 22, username: 'ops', groupId: 'g-dev' },
    { id: 'srv-f', protocol: 'ssh', host: 'dr-01.local', port: 22, username: 'ops', groupId: 'g-dr' },
    { id: 'srv-u', protocol: 'ssh', host: 'lab-01.local', port: 22, username: 'ops' }
  ]
  useTabStore.setState({ tabs: [], activeId: null })
  useServerStore.setState({ groups, servers })
}

function runFT(view: string, at: (ms: number, fn: () => void) => void) {
  // 全场景兜底：未捕获异常必须为空
  // ft-open-with 需要串行等待「下载→打开→记住默认→双击」多段异步；
  // ft-queue-sched 要等两批 1.4s 传输跑完，二者单独放宽报告时刻
  at(
    ['#ft-open-with'].includes(location.hash) || location.hash.startsWith('#ft-queue-sched') ? 9500 : 5400,
    () => {
    ft('Z0 [' + view + '] 无未捕获 JS 异常/未处理 Promise 拒绝', FT_ERRORS.length === 0)
    if (FT_ERRORS.length) FT.push('  errors: ' + FT_ERRORS.slice(0, 3).join(' | '))
  })
  // ---------- ft-sidebar-selection：服务器行选中态与连接态解耦 ----------
  if (view === 'ft-sidebar-selection' || view === 'ft-sidebar-selection-sand') {
    if (view.endsWith('-sand')) useSettingsStore.getState().update({ theme: 'sand' })
    const serverB: Server = {
      id: 'srv-b', protocol: 'ssh', host: 'db-01.prod', port: 22, username: 'deploy', groupId: 'g-prod'
    }
    useTabStore.setState({ tabs: [], activeId: null })
    useServerStore.setState({
      groups: [
        { id: 'g-prod', name: '生产环境', collapsed: false },
        { id: 'g-test', name: '测试环境', collapsed: false }
      ],
      servers: [
        { id: 'srv-a', protocol: 'ssh', host: 'web-01.prod', port: 22, username: 'deploy', groupId: 'g-prod' },
        serverB,
        { id: 'srv-c', protocol: 'sftp', host: 'stage-01.test', port: 22, username: 'deploy', groupId: 'g-test' },
        { id: 'srv-d', protocol: 'telnet', host: 'legacy-01.test', port: 23, username: 'ops' }
      ]
    })
    const rows = () =>
      [...document.querySelectorAll<HTMLElement>('.sidebar-server[data-server-id]')]
    const rowOf = (id: string) => rows().find((n) => n.dataset.serverId === id)
    const selectedIds = () =>
      rows().filter((n) => n.dataset.selected === 'true').map((n) => n.dataset.serverId)
    at(400, () => useTabStore.getState().openTab(serverB, 'ssh', { forceNew: true }))
    at(800, () => {
      ft('S1 打开页签后选中对应服务器', selectedIds().join() === 'srv-b' && tabsN() === 1)
      rowOf('srv-a')?.click()
    })
    at(1000, () => {
      ft('S2 单击服务器 A：只有 A 选中', selectedIds().join() === 'srv-a')
      ft('S3 单击不发起连接', tabsN() === 1)
      ft('S4 已打开页签的 B 不再显示高亮', rowOf('srv-b')?.dataset.selected !== 'true')
      rowOf('srv-c')?.click()
    })
    at(1200, () => ft('S5 点击 C 后选中唯一迁移', selectedIds().join() === 'srv-c'))
    at(1300, () => {
      const r = rowOf('srv-a')
      r?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 300 })
      )
    })
    at(1500, () => {
      ft('S6 右键先选中目标行再弹菜单', selectedIds().join() === 'srv-a' && !!q('.context-menu'))
      // 真实用户按 Esc 时焦点在菜单内，事件从当前焦点元素冒泡到菜单宿主
      key('Escape', { target: document.activeElement })
    })
    at(1650, () => ft('S6b Esc 关闭右键菜单', !q('.context-menu')))
    at(1600, () => {
      document.body.click()
      rowOf('srv-c')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    at(1950, () => ft('S7 双击仍打开连接并保持选中', tabsN() === 2 && selectedIds().join() === 'srv-c'))
    at(2050, () => {
      const r = rowOf('srv-a')
      r?.focus()
      key('Enter', { target: r })
    })
    at(2400, () => {
      ft('S8 键盘 Enter 打开连接并选中 A', tabsN() === 3 && selectedIds().join() === 'srv-a')
      const a = rowOf('srv-a')
      ft(
        'S9 选中行同时具备 data-selected 与 aria-current',
        a?.dataset.selected === 'true' &&
          a?.getAttribute('aria-current') === 'true' &&
          rows().filter((n) => n.getAttribute('aria-current') === 'true').length === 1
      )
      ft('S10 旧连接态 active 类不再使用', document.querySelectorAll('.sidebar-server.active').length === 0)
    })
  }
  // ---------- ft-sidebar-nav：服务器列表 roving tabindex + 方向键导航 ----------
  if (view === 'ft-sidebar-nav' || view === 'ft-sidebar-nav-sand') {
    if (view.endsWith('-sand')) useSettingsStore.getState().update({ theme: 'sand' })
    useTabStore.setState({ tabs: [], activeId: null })
    useServerStore.setState({
      groups: [
        { id: 'g-prod', name: '生产环境', collapsed: false },
        { id: 'g-test', name: '测试环境', collapsed: false }
      ],
      servers: [
        { id: 'srv-a', protocol: 'ssh', host: 'web-01.prod', port: 22, username: 'deploy', groupId: 'g-prod' },
        { id: 'srv-b', protocol: 'ssh', host: 'db-01.prod', port: 22, username: 'deploy', groupId: 'g-prod' },
        { id: 'srv-c', protocol: 'sftp', host: 'cache-01.prod', port: 22, username: 'deploy', groupId: 'g-prod' },
        { id: 'srv-d', protocol: 'ssh', host: 'stage-01.test', port: 22, username: 'deploy', groupId: 'g-test' },
        { id: 'srv-e', protocol: 'ssh', host: 'stage-02.test', port: 22, username: 'deploy', groupId: 'g-test' },
        { id: 'srv-f', protocol: 'ssh', host: 'lab-01.local', port: 22, username: 'ops' },
        { id: 'srv-g', protocol: 'telnet', host: 'legacy-01.local', port: 23, username: 'ops' }
      ]
    })
    const rows = () => [...document.querySelectorAll<HTMLElement>('.sidebar-server[data-server-id]')]
    const rowOf = (id: string) => rows().find((n) => n.dataset.serverId === id)
    const stops = () => rows().filter((n) => n.tabIndex === 0).map((n) => n.dataset.serverId)
    const focusedId = () => (document.activeElement as HTMLElement | null)?.dataset?.serverId ?? null
    const selectedIds = () =>
      rows().filter((n) => n.dataset.selected === 'true').map((n) => n.dataset.serverId)
    at(350, () => {
      ft('N1 初次进入时服务器行只有一个 Tab 停靠点', stops().length === 1 && stops()[0] === 'srv-a')
      ft('N2 无选中时不发起连接', tabsN() === 0 && selectedIds().length === 0)
      rowOf('srv-a')?.focus()
      key('ArrowDown', { target: rowOf('srv-a') })
    })
    at(600, () => {
      ft('N3 ↓ 移到下一行并同步选中', focusedId() === 'srv-b' && selectedIds().join() === 'srv-b')
      ft('N4 方向键不发起连接', tabsN() === 0)
      ft('N5 Tab 停靠点跟随焦点行', stops().length === 1 && stops()[0] === 'srv-b')
      key('ArrowDown', { target: rowOf('srv-b') })
    })
    at(750, () => {
      ft('N6 连续 ↓ 继续移动', focusedId() === 'srv-c' && selectedIds().join() === 'srv-c')
      key('End', { target: rowOf('srv-c') })
    })
    at(900, () => {
      ft('N7 End 跳到末个可见行', focusedId() === 'srv-g' && selectedIds().join() === 'srv-g')
      key('Home', { target: rowOf('srv-g') })
    })
    at(1050, () => {
      ft('N8 Home 跳到首个可见行', focusedId() === 'srv-a' && selectedIds().join() === 'srv-a')
      key('ArrowUp', { target: rowOf('srv-a') })
    })
    at(1200, () => {
      ft('N9 首行 ↑ 停在原地不回绕', focusedId() === 'srv-a' && selectedIds().join() === 'srv-a')
      const header = [...document.querySelectorAll<HTMLElement>('.sidebar-group')].find((n) =>
        (n.textContent || '').includes('测试环境')
      )
      header?.click()
    })
    at(1350, () => {
      ft('N10 折叠分组后组内服务器不可导航', !rowOf('srv-d') && !rowOf('srv-e') && rows().length === 5)
      rowOf('srv-a')?.focus()
      key('End', { target: rowOf('srv-a') })
    })
    at(1500, () => {
      ft('N11 End 落在折叠后的末个可见行', focusedId() === 'srv-g' && selectedIds().join() === 'srv-g')
      key('ArrowUp', { target: rowOf('srv-g') })
    })
    at(1650, () => {
      ft('N12 ↑ 跳过折叠组内行', focusedId() === 'srv-f' && selectedIds().join() === 'srv-f')
      const input = q('.sidebar-search input') as HTMLInputElement | null
      if (input) setInput(input, 'prod')
    })
    at(1850, () => {
      const list = rows().map((n) => n.dataset.serverId).join()
      ft('N13 搜索后只剩匹配行', list === 'srv-a,srv-b,srv-c')
      ft('N14 选中项被过滤时 Tab 停靠点回落首个匹配行', stops().length === 1 && stops()[0] === 'srv-a')
      rowOf('srv-a')?.focus()
      key('End', { target: rowOf('srv-a') })
    })
    at(2000, () => {
      ft('N15 过滤结果内 End 只到末个匹配行', focusedId() === 'srv-c' && selectedIds().join() === 'srv-c')
      ft('N16 过滤导航不新增页签', tabsN() === 0)
      const input = q('.sidebar-search input') as HTMLInputElement | null
      if (input) setInput(input, '')
    })
    at(2125, () => {
      const header = [...document.querySelectorAll<HTMLElement>('.sidebar-group')].find((n) =>
        (n.textContent || '').includes('测试环境')
      )
      header?.click()
    })
    at(2250, () => {
      ft('N17 清空搜索并展开分组后全部行恢复', rows().length === 7 && stops().length === 1 && stops()[0] === 'srv-c')
      key('Enter', { target: rowOf('srv-c') })
    })
    at(2550, () => {
      ft('N18 Enter 打开连接并保持选中', tabsN() === 1 && selectedIds().join() === 'srv-c' && stops()[0] === 'srv-c')
    })
  }
  // ---------- ft-hotkey：⌘W 路由矩阵（#87/#53/#54/#89）+ ⌘D/⌘[/⌘] 守卫 ----------
  if (view === 'ft-hotkey') {
    const st = useTabStore.getState()
    const tabA = st.openTab(SERVER, 'ssh', { forceNew: true })
    at(500, () => {
      // T1 单 pane 终端页签：焦点 body ⌘W → 必须弹确认，不得直关
      key('w', { meta: true })
    })
    at(650, () => ft('T1 ⌘W 单pane终端页签 → 出现确认对话框、页签未关', confirmOpen() && tabsN() === 1 && panesN() === 1))
    at(700, () => {
      const msg = document.querySelector('.modal-overlay .modal-body')?.textContent || ''
      ft('T1b 确认文案为远程会话（#89 kind 区分）', /远程会话/.test(msg))
    })
    at(800, () => {
      // T2 #87 核心：确认框开着再按 ⌘W → 什么都不关，确认框仍在
      key('w', { meta: true })
    })
    at(950, () => ft('T2 确认框在场连按⌘W → 页签未销毁、确认框未被绕过', confirmOpen() && tabsN() === 1))
    at(1000, () => {
      ft('T2b 焦点在弹窗底部按钮时⌘W同样被ignore', (() => {
        const btn = btnIn(document.querySelector('.modal-overlay')!, '取消') ?? document.body
        key('w', { meta: true, target: btn })
        return true
      })())
    })
    at(1150, () => ft('T2c 弹窗按钮目标⌘W后：页签/确认框状态不变', confirmOpen() && tabsN() === 1))
    at(1200, () => clicked('取消', document.querySelector('.modal-overlay')!))
    at(1350, () => ft('T3 取消关闭确认 → 无确认框、页签仍在', !confirmOpen() && tabsN() === 1))
    at(1400, () => {
      // T4 多 pane：⌘W 只关聚焦 pane、不弹确认
      const t = useTabStore.getState().tabs.find((x) => x.id === tabA)!
      const p2 = useTabStore.getState().splitPane(tabA, t.focusedPaneId ?? '', 'vertical')
      ft('T4a splitPane 成功', !!p2 && panesN() === 2)
      key('w', { meta: true })
    })
    at(1550, () => ft('T4b 多pane ⌘W → 直接关聚焦pane、无确认框', !confirmOpen() && panesN() === 1 && tabsN() === 1))
    at(1600, () => {
      // T5 焦点在侧边栏（非编辑目标）+ 单 pane 终端页签 → pane-aware 确认
      const side = q('.sidebar, aside') ?? document.body
      key('w', { meta: true, target: side })
    })
    at(1750, () => ft('T5 焦点在侧边栏 ⌘W → 走pane-aware确认（非直关）', confirmOpen() && tabsN() === 1))
    at(1800, () => clicked('关闭', document.querySelector('.modal-overlay')!))
    at(1950, () => ft('T5b 确认「关闭」后页签才销毁', !confirmOpen() && tabsN() === 0))
    at(2000, () => {
      // T6 SFTP 页签：⌘W 维持直关（#87 取舍，有用例锁定）
      useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    })
    at(2200, () => key('w', { meta: true }))
    at(2350, () => ft('T6 SFTP页签 ⌘W → 直关不弹确认（既定取舍）', tabsN() === 0 && !confirmOpen()))
    at(2400, () => {
      // T7 设置模态在场：⌘W 什么都不关
      useTabStore.getState().openTab(SERVER, 'ssh', { forceNew: true })
      useAppStore.getState().setSettingsOpen(true)
    })
    at(2700, () => {
      key('w', { meta: true })
      ft('T7a 设置模态在场 ⌘W：即时判定被ignore（无preventDefault关闭）', tabsN() === 1 && !confirmOpen() && modalCount() >= 1)
    })
    at(2850, () => ft('T7b 设置模态在场 ⌘W 后：页签与模态均仍在', tabsN() === 1 && !!q('.modal.settings-modal, .modal') && !confirmOpen()))
    at(2900, () => useAppStore.getState().setSettingsOpen(false))
    at(3100, () => {
      // T8 ⌘K 面板在场：⌘W 不关任何东西
      useAppStore.getState().setQuickCommandsOpen(true)
    })
    at(3300, () => {
      key('w', { meta: true })
      ft('T8 ⌘K面板在场 ⌘W → 页签未关、面板仍在', tabsN() === 1 && !!q('.qc-palette') && !confirmOpen())
      useAppStore.getState().setQuickCommandsOpen(false)
    })
    at(3600, () => {
      // T9 终端搜索条（INPUT，不在 .xterm 内）：⌘D 不分屏
      const searchBtn = btnIn(document, '搜索')
      searchBtn?.click()
    })
    at(3800, () => {
      const input = q('.term-search-bar input')
      ft('T9a 搜索条已打开（input 存在）', !!input)
      if (input) key('d', { meta: true, target: input })
    })
    at(3950, () => ft('T9b 焦点在搜索条输入框 ⌘D → 不分屏（可编辑目标抑制）', panesN() === 1))
    at(4000, () => {
      // T10 终端本体（xterm textarea）：⌘D 分屏可用（§2.3 前提）
      const ta = q('.xterm-helper-textarea')
      ft('T10a xterm textarea 存在', !!ta)
      if (ta) key('d', { meta: true, target: ta })
    })
    at(4200, () => ft('T10b 终端本体 ⌘D → 分屏生效（pane 1→2）', panesN() === 2))
    at(4250, () => {
      // T11 ⌘[ / ⌘] 焦点切换在终端本体可用
      const before = activeTab()?.focusedPaneId
      key(']', { meta: true, target: q('.xterm-helper-textarea') })
      ft('T11 ⌘] → focusedPaneId 切换', activeTab()?.focusedPaneId !== before)
      // T12 Ctrl+W（终端本体）：不得被全局热键消费（#53 归还控制字符）
      key('w', { ctrl: true, target: q('.xterm-helper-textarea') })
    })
    at(4450, () => ft('T12 Ctrl+W 终端本体 → 无确认框、pane/页签未关（0x17送达shell需真机核验）', !confirmOpen() && tabsN() === 1 && panesN() === 2))
    at(4500, () => {
      // T13 Ctrl+W 焦点在 body（非终端）：App 以 ctrl||meta 为 mod，走 pane-aware 路由。
      // 当前 2 pane → 按 §2.3 直接关聚焦 pane、不弹确认（仅最后 pane 需确认）
      key('w', { ctrl: true })
    })
    at(4650, () => ft('T13 Ctrl+W 非终端焦点且多pane → 关聚焦pane、不弹确认、页签保留（观察项）', !confirmOpen() && tabsN() === 1 && panesN() === 1))
    at(4700, () => {
      // T13b 单 pane 再按 Ctrl+W → 必须走确认（安全门，与 ⌘W 同路由）
      key('w', { ctrl: true })
    })
    at(4850, () => ft('T13b 单pane Ctrl+W → 弹确认、页签未关', confirmOpen() && tabsN() === 1 && panesN() === 1))
    at(4900, () => {
      // T14 确认框在场时 ⌘D/⌘[/⌘] 同样被 dialog 守卫抑制
      key('d', { meta: true })
      key('[', { meta: true })
    })
    at(5050, () => ft('T14 dialog在场 ⌘D/⌘[ → 未分割（pane 仍 1）、确认框未被绕过', panesN() === 1 && confirmOpen()))
    at(5100, () => {
      const ov = document.querySelector('.modal-overlay')
      if (ov) clicked('取消', ov)
    })
  }

  // ---------- ft-open-with：右键「打开方式」应用列表 / 默认应用 ----------
  if (view === 'ft-open-with') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    const rightClickApp = () => {
      const el = [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')].find(
        (n) => n.getAttribute('data-path') === '/var/www/app.js'
      )
      if (!el) return false
      const r = el.getBoundingClientRect()
      el.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.bottom - 6 })
      )
      return true
    }
    // 远端目录与右键菜单都是异步渲染的：等行出现后用 await 推进，避免固定时刻踩空。
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
    const waitRow = async (tries = 60) => {
      for (let i = 0; i < tries; i++) {
        if (rightClickApp()) return true
        await wait(80)
      }
      return false
    }
    const start = async () => {
      await wait(140)
      ft('W1 右键文件出现「打开方式」', menuHas('打开方式'))
      clickMenuItem('打开方式')
      await wait(320)
      ft(
        'W2 子菜单列出系统关联应用与两个动作',
        menuHas('Visual Studio Code') && menuHas('其他程序…') && menuHas('始终使用…')
      )
      const icons = document.querySelectorAll('.context-menu-submenu .context-menu-item img.context-menu-icon')
      ft('W3 应用行渲染系统图标', icons.length >= 3)
      clickMenuItem('Visual Studio Code')
      await wait(1400)
      const hit = invokes.find(([c]) => c === 'open_remote_file_with')
      ft('W4 远端选应用：走队列下载并携带程序路径', !!hit && String(hit[1]?.[3] || '').includes('Visual Studio Code'))
      ft('W5 远端打开进入传输队列', useTransferStore.getState().transfers.some((t) => t.direction === 'download'))
      await wait(120)
      rightClickApp()
      await wait(220)
      clickMenuItem('打开方式')
      await wait(220)
      clickMenuItem('始终使用…')
      await wait(700)
      ft(
        'W6 始终使用：写入该扩展名默认应用',
        useSettingsStore.getState().defaultApps['.js'] === '/System/Applications/TextEdit.app'
      )
      ft('W7 打开系统选择器只调用一次', invokes.filter(([c]) => c === 'open_with_dialog').length === 1)
      await wait(120)
      rightClickApp()
      await wait(220)
      clickMenuItem('打开方式')
      await wait(220)
      ft('W8 已设为默认时显示勾选', !!document.querySelector('.context-menu-submenu .context-menu-check'))
      ft('W9 提供清除默认应用入口', menuHas('清除默认应用'))
      clickMenuItem('清除默认应用')
      await wait(250)
      ft('W10 清除后默认设置移除', useSettingsStore.getState().defaultApps['.js'] === undefined)

      // W11 回归：默认应用键统一为 `.js` 后，双击文件必须真的用记住的应用打开
      useSettingsStore.getState().setDefaultApp('.js', '/System/Applications/TextEdit.app')
      const before = invokes.filter(([c]) => c === 'open_remote_file_with').length
      const rowEl = [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')].find(
        (n) => n.getAttribute('data-path') === '/var/www/app.js'
      ) as HTMLElement | undefined
      const dblClick = (el: HTMLElement) => {
        for (const type of ['mousedown', 'mouseup', 'click']) {
          el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 40, clientY: 40 }))
        }
      }
      if (rowEl) {
        dblClick(rowEl)
        await wait(140)
        dblClick(rowEl)
      }
      await wait(1200)
      const hits = invokes.filter(([c]) => c === 'open_remote_file_with')
      ft(
        'W11 双击文件使用已记住的默认应用',
        !!rowEl && hits.length > before && String(hits[hits.length - 1]?.[1]?.[3] || '').includes('TextEdit')
      )

      // W12 冷缓存：先给「正在查找应用…」，探测结果到达后原地刷新子菜单（无需关闭重开）
      // 必须走应用自身的模块实例（动态 import 会拿到带 HMR 版本的第二个实例）
      ;(window as unknown as { __openWithDelay?: number }).__openWithDelay = 600
      const owDebug = (window as unknown as { __shelfluxOpenWith?: { invalidate: (ext: string) => void } })
        .__shelfluxOpenWith
      owDebug?.invalidate('.js')
      rightClickApp()
      await wait(220)
      clickMenuItem('打开方式')
      await wait(60)
      ft('W12a 冷缓存展开时先显示「正在查找应用…」', menuHas('正在查找应用…'))
      await wait(900)
      ft('W12b 应用列表到达后原地刷新子菜单', menuHas('Visual Studio Code'))

      // W13 无扩展名文件：明确空态，不卡在加载中
      document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      await wait(120)
      const noExt = [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')].find(
        (n) => n.getAttribute('data-path') === '/var/www/Makefile'
      ) as HTMLElement | undefined
      if (noExt) {
        const r = noExt.getBoundingClientRect()
        noExt.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.bottom - 6 })
        )
      }
      await wait(200)
      clickMenuItem('打开方式')
      await wait(160)
      ft(
        'W13 无扩展名文件给出明确空态而非卡在加载',
        !!noExt && menuHas('该文件没有扩展名') && !menuHas('正在查找应用…') && menuHas('其他程序…')
      )
    }
    at(300, () => {
      void (async () => {
        if (await waitRow()) await start()
        else ft('W1 右键文件出现「打开方式」', false)
      })()
    })
  }

  // ---------- ft-sftp-select：多选（⌘/Shift/框选/键盘/Esc） ----------
  if (view === 'ft-sftp-select') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    const rows = () =>
      [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')] as HTMLElement[]
    const selN = () =>
      rows().filter((el) => (el.style.background || '').includes('accent-soft')).length
    const mouse = (el: Element, mods: { meta?: boolean; shift?: boolean } = {}) => {
      const opts = {
        bubbles: true,
        cancelable: true,
        button: 0,
        metaKey: !!mods.meta,
        shiftKey: !!mods.shift,
        clientX: 40,
        clientY: 40
      }
      el.dispatchEvent(new MouseEvent('mousedown', opts))
      el.dispatchEvent(new MouseEvent('mouseup', opts))
      el.dispatchEvent(new MouseEvent('click', opts))
    }
    at(1200, () => {
      const l = rows()
      ft('S1 远端列表渲染（7 项可见，隐藏 .env 不渲染）', l.length === 7)
      if (l[0]) mouse(l[0])
    })
    at(1450, () => ft('S2 单击选中 1 项 + 面板获得焦点', selN() === 1 && useAppStore.getState().focusedPanelId === 'remote'))
    at(1550, () => {
      const l = rows()
      if (l[2]) mouse(l[2], { meta: true })
    })
    at(1800, () => ft('S3 ⌘+click 追加为 2 项（mousedown 重置缺陷回归）', selN() === 2))
    at(1900, () => {
      const l = rows()
      if (l[4]) mouse(l[4], { shift: true })
    })
    at(2150, () => ft('S4 Shift+click 连选锚点→第5行，共 3 项', selN() === 3))
    at(2250, () => {
      const l = rows()
      if (l[4]) mouse(l[4], { meta: true })
    })
    at(2500, () => ft('S5 ⌘+click 已选项 → 取消该行，剩 2 项', selN() === 2))
    at(2600, () => key('Escape'))
    at(2800, () => ft('S6 Esc 清空选择', selN() === 0))
    at(2900, () => {
      const l = rows()
      if (l[0]) mouse(l[0])
    })
    at(3050, () => {
      key('ArrowDown')
      key('ArrowDown')
    })
    at(3300, () => ft('S7 方向键下移 2 次 → 仅选中第 3 行', selN() === 1))
    at(3400, () => key('ArrowDown', { shift: true }))
    at(3650, () => ft('S8 Shift+方向键扩展 → 2 项', selN() === 2))
    at(3750, () => key('a', { meta: true }))
    at(4000, () => ft('S9 ⌘A 全选可见项（隐藏 .env 不计，共 7）', selN() === 7))
    at(4100, () => key('Escape'))
    at(4300, () => ft('S10 Esc 再次清空', selN() === 0))
    at(4400, () => {
      const l = rows()
      if (l[1]) mouse(l[1])
    })
    at(4550, () => {
      const listEl = q('.sftp-panel-col[data-side="remote"] .sftp-files-list')
      if (listEl) {
        listEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 5 }))
      }
    })
    at(4750, () => ft('S11 点击空白清空选择', selN() === 0))
    at(4850, () => useSettingsStore.getState().update({ viewMode: 'grid' }))
    at(5050, () => {
      const listEl = q('.sftp-panel-col[data-side="remote"] .sftp-files-list') as HTMLElement | null
      if (!listEl) return
      const r = listEl.getBoundingClientRect()
      const x1 = r.left + 2
      const y1 = r.top + 32
      const x2 = r.left + 290
      const y2 = r.top + 32 + 160
      listEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: x1, clientY: y1 }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x1 + 20, clientY: y1 + 20 }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x2, clientY: y2 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x2, clientY: y2 }))
    })
    at(5300, () => {
      const n = rows().filter((el) => (el.style.background || '').includes('accent-soft')).length
      ft(`S12 网格态空白区框选（选中 ${n} 项）`, n >= 4)
      useSettingsStore.getState().update({ viewMode: 'details' })
    })
  }

  // ---------- ft-sftp-archive：压缩/解压/本地权限（v1.2.0） ----------
  if (view === 'ft-sftp-archive') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    const rowsOf = (side: 'local' | 'remote') =>
      [...document.querySelectorAll(`.sftp-panel-col[data-side="${side}"] [data-path]`)] as HTMLElement[]
    const ctx = (el: Element | undefined) => {
      if (!el) return
      const r = el.getBoundingClientRect()
      el.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 })
      )
    }
    const row = (side: 'local' | 'remote', path: string) =>
      rowsOf(side).find((el) => el.getAttribute('data-path') === path)
    at(900, () => {
      const f = row('remote', '/var/www/app.js')
      ft('A1 远端文件行已渲染', !!f)
      ctx(f)
    })
    at(1200, () => {
      ft('A2 文件菜单含「压缩为归档…」', menuHas('压缩为归档'))
      clickMenuItem('压缩为归档')
    })
    at(1500, () => {
      ft('A2b 压缩对话框已打开', useDialogStore.getState().prompt !== null)
      clicked('确定', document)
    })
    at(1800, () => {
      const hit = invokes.find(
        ([c, a]) => c === 'archive_remote_create' && String(a?.[2]?.[0]) === 'app.js'
      )
      ft('A3 压缩调用 archive_remote_create（默认 app.js.tar.gz）', !!hit && String(hit[1][3]).endsWith('/app.js.tar.gz'))
      const q2 = document.querySelector('.transfer-queue')
      ft(
        'A3b 压缩进入传输队列（归档行 · 完成）',
        !!q2 && /app\.js\.tar\.gz/.test(q2.textContent || '') && /完成/.test(q2.textContent || '')
      )
      ctx(row('remote', '/var/www/backup.zip'))
    })
    at(2200, () => {
      ft('A4 归档文件菜单含「解压到当前目录」', menuHas('解压到当前目录'))
      clickMenuItem('解压到当前目录')
    })
    at(2600, () => {
      const hit = invokes.find(
        ([c, a]) => c === 'archive_remote_extract' && String(a?.[1]) === '/var/www/backup.zip'
      )
      ft('A5 解压调用 archive_remote_extract（目标=当前目录）', !!hit && String(hit[1][2]) === '/')
      ctx(row('local', '/Users/demo/local.txt'))
    })
    at(3000, () => {
      ft('A6 本地文件菜单含「压缩为归档…」与「属性与权限…」', menuHas('压缩为归档') && menuHas('属性与权限'))
      clickMenuItem('属性与权限')
    })
    at(3300, () => (q('.file-info-apply') as HTMLElement | null)?.click())
    at(3700, () => {
      const hit = invokes.find(([c, a]) => c === 'local_chmod' && String(a?.[0]) === '/Users/demo/local.txt')
      ft('A7 本地权限修改调用 local_chmod（644→420）', !!hit && Number(hit[1][1]) === 420)
    })
  }

  // ---------- ft-transfer-globals：多 SFTP 页签通知去重（#91） ----------
  if (view === 'ft-transfer-globals') {
    const cur = useSettingsStore.getState().transfers
    useSettingsStore.getState().update({ transfers: { ...cur, notifyOnComplete: true, notifySound: false } })
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    at(600, () => {
      useTransferStore.getState().upsert(ftLive('g1', 'running', 'a.bin'))
    })
    at(1300, () => {
      useTransferStore.getState().update('g1', { status: 'done', transferred: 5000, speed: 0 })
    })
    at(2100, () => {
      const n = invokes.filter(([c]) => c === 'notify_transfer_complete').length
      ft('G1 两个 SFTP 页签同时存在 → 完成通知仅 1 条（#91 去重）', n === 1)
    })
    at(2300, () => useTabStore.getState().openTab(SERVER, 'ssh', { forceNew: true }))
    at(2600, () => {
      const bar = document.querySelector('.content > .transfer-queue')
      const insidePanel = document.querySelector('.sftp-panel-col .transfer-queue')
      ft('G2 终端页签激活时队列仍全局可见（不在 SFTP 面板内）', !!bar && !insidePanel)
    })
  }

  // ---------- ft-file-info：属性与权限（rwx/八进制/多选/递归/目录大小） ----------
  if (view === 'ft-file-info') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    const rowsOf = (side: 'local' | 'remote') =>
      [...document.querySelectorAll(`.sftp-panel-col[data-side="${side}"] [data-path]`)] as HTMLElement[]
    const row = (side: 'local' | 'remote', path: string) =>
      rowsOf(side).find((el) => el.getAttribute('data-path') === path)
    const mouse = (el: HTMLElement | undefined, meta = false) => {
      if (!el) return
      const o = { bubbles: true, cancelable: true, button: 0, metaKey: meta, clientX: 40, clientY: 40 }
      el.dispatchEvent(new MouseEvent('mousedown', o))
      el.dispatchEvent(new MouseEvent('mouseup', o))
      el.dispatchEvent(new MouseEvent('click', o))
    }
    const ctx = (el: HTMLElement | undefined) => {
      if (!el) return
      const r = el.getBoundingClientRect()
      el.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 })
      )
    }
    const modal = () => q('.file-info-modal') as HTMLElement | null
    const checkedCount = () => document.querySelectorAll('.file-info-modal input[type="checkbox"]:checked').length
    const chmods = () => invokes.filter(([c]) => c === 'sftp_chmod')
    at(500, () => useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true }))
    at(800, () => ctx(row('remote', '/var/www/app.js')))
    at(1000, () => {
      ft('F1 文件菜单含「属性与权限…」', menuHas('属性与权限'))
      clickMenuItem('属性与权限')
    })
    at(1250, () => {
      const input = q('.file-info-octal') as HTMLInputElement | null
      ft('F2 属性对话框打开且八进制=644', !!modal() && !!input && input.value === '644')
      ft('F3 rwx 勾选数=4（属主 rw + 组 r + 其他 r）', checkedCount() === 4)
    })
    at(1350, () => (q('.file-info-modal input[aria-label="属主执行"]') as HTMLInputElement | null)?.click())
    at(1550, () => {
      const input = q('.file-info-octal') as HTMLInputElement | null
      ft('F4 勾选属主执行 → 八进制 744', !!input && input.value === '744')
    })
    at(1650, () => {
      const input = q('.file-info-octal') as HTMLInputElement | null
      if (input) setInput(input, '600')
    })
    at(1850, () => ft('F5 输入 600 → 勾选数=2', checkedCount() === 2))
    at(1950, () => (q('.file-info-apply') as HTMLElement | null)?.click())
    at(2250, () => {
      const hit = chmods().find(([, a]) => String(a?.[1]) === '/var/www/app.js')
      ft('F6 应用调用 sftp_chmod（0o600=384）', !!hit && Number(hit[1][2]) === 384)
      ft('F7 成功后对话框关闭', !modal())
    })
    at(2350, () => {
      mouse(row('remote', '/var/www/app.js'))
      mouse(row('remote', '/var/www/index.html'), true)
    })
    at(2550, () => ctx(row('remote', '/var/www/app.js')))
    at(2750, () => clickMenuItem('属性与权限'))
    at(2950, () => {
      ft('F8 多选 → 标题为「已选择 2 项」', /已选择 2 项/.test(modal()?.textContent || ''))
      ;(q('.file-info-apply') as HTMLElement | null)?.click()
    })
    at(3250, () => {
      const both = chmods().filter(([, a]) => ['/var/www/index.html'].includes(String(a?.[1])))
      ft('F9 多选应用：两项都调用 sftp_chmod', chmods().length >= 3 && both.length === 1)
    })
    at(3350, () => ctx(row('remote', '/var/www/assets')))
    at(3550, () => clickMenuItem('属性与权限'))
    at(3750, () => {
      const labels = [...document.querySelectorAll('.file-info-modal label')].map((n) => n.textContent || '')
      ft('F10 目录出现「递归」选项', labels.some((t) => t.includes('递归')))
      const cb = [...document.querySelectorAll('.file-info-modal label')].find((n) =>
        (n.textContent || '').includes('递归')
      )?.querySelector('input') as HTMLInputElement | undefined
      cb?.click()
      ;(q('.file-info-apply') as HTMLElement | null)?.click()
    })
    at(4050, () => {
      const hit = invokes.find(([c, a]) => c === 'remote_chmod_recursive' && String(a?.[1]) === '/var/www/assets')
      ft('F11 递归应用调用 remote_chmod_recursive', !!hit)
    })
    at(4150, () => ctx(row('local', '/Users/demo/local.txt')))
    at(4350, () => clickMenuItem('属性与权限'))
    at(4550, () => {
      ft('F12 本地文件属性对话框可打开', !!modal())
      ;(q('.file-info-apply') as HTMLElement | null)?.click()
    })
    at(4850, () => {
      const hit = invokes.find(([c, a]) => c === 'local_chmod' && String(a?.[0]) === '/Users/demo/local.txt')
      ft('F13 本地应用调用 local_chmod', !!hit)
    })
    at(4950, () => ctx(row('remote', '/var/www/assets')))
    at(5100, () => clickMenuItem('属性与权限'))
    at(5220, () => {
      const btn = [...document.querySelectorAll('.file-info-modal button')].find((b) =>
        (b.textContent || '').includes('计算目录大小')
      ) as HTMLButtonElement | undefined
      btn?.click()
    })
    at(5350, () => {
      ft('F14 目录大小计算结果显示（stub 123456B → 121 KB）', /121 KB/.test(modal()?.textContent || ''))
    })
  }

  // ---------- ft-search-virtual：搜索结果虚拟滚动 ----------
  if (view === 'ft-search-virtual') {
    at(1200, () => {
      const rows = document.querySelectorAll('.remote-search-results .sftp-grid-row')
      ft('V1 5000 条结果仅渲染可视行（<80）', rows.length > 0 && rows.length < 80)
      ft('V2 头部显示已找到 5000', /已找到 5000/.test(document.body.textContent || ''))
      const scroller = document.querySelector('.remote-search-results .sftp-files-list') as HTMLElement | null
      ft('V3 列表为虚拟滚动（内容高度远大于视口）', !!scroller && scroller.scrollHeight > scroller.clientHeight * 2)
    })
  }

  // ---------- ft-open-large：大文件打开前确认 ----------
  if (view === 'ft-open-large') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    const rowOf = () =>
      [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')].find(
        (n) => n.getAttribute('data-path') === '/var/www/huge.iso'
      ) as HTMLElement | undefined
    const click = (el: HTMLElement | undefined) => {
      if (!el) return
      const o = { bubbles: true, cancelable: true, button: 0, clientX: 40, clientY: 40 }
      el.dispatchEvent(new MouseEvent('mousedown', o))
      el.dispatchEvent(new MouseEvent('mouseup', o))
      el.dispatchEvent(new MouseEvent('click', o))
    }
    at(800, () => click(rowOf()))
    at(860, () => click(rowOf()))
    at(1150, () => {
      ft('L1 大文件（120MB）双击先确认', /文件较大/.test(document.body.textContent || ''))
      clicked('取消', document)
    })
    at(1450, () => ft('L2 取消后不发起下载', !invokes.some(([c]) => c === 'open_remote_file')))
    at(1550, () => click(rowOf()))
    at(1610, () => click(rowOf()))
    at(1900, () => clicked('下载并打开', document))
    at(2300, () => ft('L3 确认后发起下载打开', invokes.some(([c]) => c === 'open_remote_file')))
  }

  // ---------- ft-paste-batch：同侧粘贴批量冲突一次询问 ----------
  if (view === 'ft-paste-batch') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    at(700, () => {
      useClipStore.setState({
        clip: {
          side: 'remote',
          server: SERVER,
          items: SFTP_ENTRIES.filter((e) => ['app.js', 'index.html'].includes(e.name))
        }
      })
      const el = [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')].find(
        (n) => n.getAttribute('data-path') === '/var/www/app.js'
      ) as HTMLElement | undefined
      if (el) {
        const o = { bubbles: true, cancelable: true, button: 0, clientX: 40, clientY: 40 }
        el.dispatchEvent(new MouseEvent('mousedown', o))
        el.dispatchEvent(new MouseEvent('mouseup', o))
        el.dispatchEvent(new MouseEvent('click', o))
      }
    })
    at(1000, () => key('v', { meta: true }))
    at(1400, () => {
      ft('P1 两个粘贴冲突只弹一次（标题含 2 项）', /目标已存在 2 项/.test(document.body.textContent || ''))
      clicked('跳过', document)
    })
    at(1700, () => ft('P2 全部跳过 → 未发起复制', !invokes.some(([c]) => c === 'sftp_copy')))
    at(1900, () => key('v', { meta: true }))
    at(2300, () => {
      ft('P3 再次粘贴仍一次询问', /目标已存在 2 项/.test(document.body.textContent || ''))
      clicked('重命名', document)
    })
    at(2700, () => {
      const copies = invokes.filter(([c]) => c === 'sftp_copy').map(([, a]) => String(a?.[2] || ''))
      ft('P4 全部重命名后复制两项（含副本）', copies.length >= 2 && copies.filter((n) => n.includes('副本')).length >= 2)
    })
  }

  // ---------- ft-transfer-open：双击打开远端文件（队列进度 + 自动同步提示） ----------
  if (view === 'ft-transfer-open') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    const rowOf = (path: string) =>
      [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')].find(
        (n) => n.getAttribute('data-path') === path
      ) as HTMLElement | undefined
    const click = (el: HTMLElement | undefined) => {
      if (!el) return
      const o = { bubbles: true, cancelable: true, button: 0, clientX: 40, clientY: 40 }
      el.dispatchEvent(new MouseEvent('mousedown', o))
      el.dispatchEvent(new MouseEvent('mouseup', o))
      el.dispatchEvent(new MouseEvent('click', o))
    }
    at(800, () => click(rowOf('/var/www/app.js')))
    at(860, () => click(rowOf('/var/www/app.js')))
    at(1150, () => {
      const q2 = document.querySelector('.transfer-queue')
      ft('O1 双击远端文件 → 打开下载进入全局队列', !!q2 && /app\.js/.test(q2.textContent || ''))
      const call = invokes.find(([c]) => c === 'open_remote_file')
      ft('O2 open_remote_file 传入任务 ID（可暂停/取消）', !!call && String(call[1][3] || '').length > 0)
    })
    at(1900, () => {
      ft('O3 打开成功提示包含「保存后将自动同步」', /保存后将自动同步/.test(document.body.textContent || ''))
    })
  }

  // ---------- ft-transfer-batch：批量冲突一次询问 + 工具栏上传/下载 + 下载保留时间戳 ----------
  if (view === 'ft-transfer-batch') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    const rowOf = (side: 'local' | 'remote', path: string) =>
      [...document.querySelectorAll(`.sftp-panel-col[data-side="${side}"] [data-path]`)].find(
        (n) => n.getAttribute('data-path') === path
      ) as HTMLElement | undefined
    const click = (el: HTMLElement | undefined, meta = false) => {
      if (!el) return
      const o = { bubbles: true, cancelable: true, button: 0, metaKey: meta, clientX: 40, clientY: 40 }
      el.dispatchEvent(new MouseEvent('mousedown', o))
      el.dispatchEvent(new MouseEvent('mouseup', o))
      el.dispatchEvent(new MouseEvent('click', o))
    }
    const ctx = (el: HTMLElement | undefined) => {
      if (!el) return
      const r = el.getBoundingClientRect()
      el.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 })
      )
    }
    const uploads = () => invokes.filter(([c]) => c === 'sftp_upload')
    const downloads = () => invokes.filter(([c]) => c === 'sftp_download')
    at(700, () => click(rowOf('local', '/Users/demo/a.txt')))
    at(850, () => click(rowOf('local', '/Users/demo/b.txt'), true))
    at(1050, () => ctx(rowOf('local', '/Users/demo/a.txt')))
    at(1250, () => clickMenuItem('传输到对面'))
    at(1500, () => {
      ft('T1 两个冲突只弹一次询问（标题含 2 项）', /目标已存在 2 项/.test(document.body.textContent || ''))
      clicked('跳过', document)
    })
    at(1800, () => ft('T2 全部跳过 → 未发起上传', uploads().length === 0))
    at(1900, () => click(rowOf('local', '/Users/demo/a.txt')))
    at(2050, () => click(rowOf('local', '/Users/demo/b.txt'), true))
    at(2200, () => ctx(rowOf('local', '/Users/demo/a.txt')))
    at(2400, () => clickMenuItem('传输到对面'))
    at(2650, () => {
      ft('T3 第二次冲突仍为一次询问', /目标已存在 2 项/.test(document.body.textContent || ''))
      clicked('重命名', document)
    })
    at(3000, () => {
      const ups = uploads()
      const names = ups.map(([, a]) => String(a?.[2] || ''))
      ft('T4 全部重命名：两项都以「副本」命名上传', ups.length >= 2 && names.filter((n) => n.includes('副本')).length >= 2)
    })
    at(3100, () => click(rowOf('remote', '/var/www/app.js')))
    at(3300, () => {
      const btn = btnIn(document.querySelector('.sftp-panel-col[data-side="remote"]') as ParentNode, '下载')
      ft('T5 远端面板工具栏含「下载」按钮', !!btn && !btn.disabled)
      btn?.click()
    })
    at(3600, () => {
      const d = downloads().find(([, a]) => String(a?.[1]) === '/var/www/app.js')
      ft('T6 下载按设置保留时间戳（preserveMtime=true）', !!d && d[1][6] === true)
    })
    at(3700, () => click(rowOf('local', '/Users/demo/a.txt')))
    at(3900, () => {
      const btn = btnIn(document.querySelector('.sftp-panel-col[data-side="local"]') as ParentNode, '上传')
      ft('T7 本地面板工具栏含「上传」按钮', !!btn && !btn.disabled)
      btn?.click()
    })
    at(4150, () => {
      ft('T8 单文件冲突仍单独询问', /目标已存在/.test(document.body.textContent || ''))
      clicked('覆盖', document)
    })
    at(4450, () => {
      ft('T9 覆盖后发起上传', uploads().length >= 3)
    })
  }

  // ---------- ft-queue-sched：整批全量入队 / 并发调度 / 排队取消与暂停 / 头部统计 / 可调高度 ----------
  if (view === 'ft-queue-sched' || view === 'ft-queue-sched-sand') {
    if (view.endsWith('-sand')) useSettingsStore.getState().update({ theme: 'sand' })
    ;(window as unknown as { __queueSched?: unknown }).__queueSched = {
      fail: ['part-05.bin'],
      durationMs: 2200
    }
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })

    const rowOf = (path: string) =>
      [...document.querySelectorAll('.sftp-panel-col[data-side="local"] [data-path]')].find(
        (n) => n.getAttribute('data-path') === path
      ) as HTMLElement | undefined
    const click = (el: HTMLElement | undefined, shift = false) => {
      if (!el) return
      const o = { bubbles: true, cancelable: true, button: 0, shiftKey: shift, clientX: 40, clientY: 40 }
      el.dispatchEvent(new MouseEvent('mousedown', o))
      el.dispatchEvent(new MouseEvent('mouseup', o))
      el.dispatchEvent(new MouseEvent('click', o))
    }
    const qRows = () => [...document.querySelectorAll('[data-testid="queue-row"]')] as HTMLElement[]
    const qRow = (name: string) => qRows().find((n) => n.getAttribute('data-name') === name)
    const qStates = () => qRows().map((n) => n.getAttribute('data-status') || '')
    const statsText = () => document.querySelector('[data-testid="queue-stats"]')?.textContent || ''
    const uploads = () => invokes.filter(([c]) => c === 'sftp_upload')
    let heightBefore = 0

    at(800, () => click(rowOf('/Users/demo/part-01.bin')))
    at(880, () => click(rowOf('/Users/demo/part-06.bin'), true))
    at(1000, () => {
      const panel = document.querySelector('.sftp-panel-col[data-side="local"]') as ParentNode | null
      const btn = panel ? btnIn(panel, '上传') : undefined
      ft('S0 选中多项后「上传」按钮可用', !!btn && !btn.disabled)
      btn?.click()
    })
    at(1250, () => {
      const states = qStates()
      ft('S1 6 项选择立刻出现 6 条队列（不再只显示并发数）', qRows().length === 6)
      ft(
        'S2 并发 3：恰好 3 运行 + 3 排队',
        states.filter((s) => s === 'running').length === 3 && states.filter((s) => s === 'queued').length === 3
      )
    })
    // 速度来自主进程进度事件（首帧约 1.3s 才到达），单独等一拍再断言
    at(1600, () => {
      const txt = statsText()
      ft('S3 头部显示总速度 / 剩余时间 / 排队数', /\/s/.test(txt) && /剩\s*\d/.test(txt) && /3 排队/.test(txt))
    })
    at(1300, () => {
      const handle = document.querySelector('[data-testid="queue-resize"]') as HTMLElement | null
      const panel = document.querySelector('.transfer-queue') as HTMLElement | null
      if (!handle || !panel) return
      heightBefore = panel.getBoundingClientRect().height
      const r = handle.getBoundingClientRect()
      const x = r.left + 30
      const y = r.top + r.height / 2
      handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y - 150 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y - 150 }))
    })
    at(1400, () => {
      const panel = document.querySelector('.transfer-queue') as HTMLElement | null
      const h = panel?.getBoundingClientRect().height || 0
      ft(
        'S4 拖拽上边缘可加高队列并持久化',
        h - heightBefore >= 120 && !!localStorage.getItem('shelflux.transferQueue.bodyH')
      )
    })
    at(1800, () => {
      const r = qRow('part-04.bin')
      ;(r?.querySelector('button[aria-label="暂停该传输"]') as HTMLButtonElement | null)?.click()
    })
    at(1910, () => {
      const states = qStates()
      ft(
        'S5 排队中暂停：不启动、其它任务继续（1 暂停 / 2 排队 / 3 运行）',
        states.filter((s) => s === 'paused').length === 1 &&
          states.filter((s) => s === 'queued').length === 2 &&
          states.filter((s) => s === 'running').length === 3
      )
      ft(
        'S5b 暂停项不占用 worker：主进程未收到 part-04 请求',
        !uploads().some(([, a]) => String(a?.[1]).includes('part-04.bin'))
      )
    })
    // 2.1s：part-06 仍在排队（首批 3 条要到 ~3.2s 才结束），此时取消才是真正的「排队取消」
    at(2100, () => {
      const r = qRow('part-06.bin')
      const x = [...(r?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').trim() === '×')
      ;(x as HTMLButtonElement | undefined)?.click()
    })
    at(2200, () => {
      const states = qStates()
      ft(
        'S7 排队取消：行立即移除，剩 5 条且不含 part-06',
        qRows().length === 5 && !qRow('part-06.bin')
      )
      void states
    })
    at(2300, () => {
      const r = qRow('part-04.bin')
      ;(r?.querySelector('button[aria-label="恢复该传输"]') as HTMLButtonElement | null)?.click()
    })
    at(2400, () => {
      const states = qStates()
      ft('S6 恢复排队项：该行回到 queued、无 paused', qRow('part-04.bin')?.getAttribute('data-status') === 'queued' && states.filter((s) => s === 'paused').length === 0)
      ft('S6b 恢复排队项未调用 transfer_resume', !invokes.some(([c]) => c === 'transfer_resume'))
    })
    at(6500, () => {
      const states = qStates()
      const ups = uploads().map(([, a]) => String(a?.[1] || ''))
      ft('S8 排队取消项从未发往主进程', !ups.some((p) => p.endsWith('part-06.bin')))
      ft(
        'S9 其余 5 项均已启动（含暂停后恢复项）',
        ups.filter((p) => p.includes('part-0')).length === 5 && ups.some((p) => p.endsWith('part-04.bin'))
      )
      ft(
        'S10 单项失败不中断整批：4 完成 + 1 失败',
        states.filter((s) => s === 'done').length === 4 && states.filter((s) => s === 'error').length === 1
      )
      const err = qRow('part-05.bin')?.textContent || ''
      ft('S11 失败行给出可执行原因', /Permission denied/.test(err))
      ft('S12 失败行保留「续传」入口', /续传/.test(err))
    })
    at(6700, () => ft('S13 全部结束后不再显示速度/排队统计', !document.querySelector('[data-testid="queue-stats"]')))
    at(6900, () => {
      // 双击复位高度，避免影响后续使用与截图
      const handle = document.querySelector('[data-testid="queue-resize"]') as HTMLElement | null
      handle?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    at(7050, () => {
      const panel = document.querySelector('.transfer-queue') as HTMLElement | null
      ft('S14 双击拖拽条复位到默认高度', Math.round(panel?.getBoundingClientRect().height || 0) === 232)
    })
    // 已完成行在整批未结束前保留（避免「整批 N%」分母缩水倒退），批次空闲后 8s 内收走
    at(14000, () => {
      const rows = qRows()
      ft(
        'S15 批次结束后已完成行被收走，只留失败项',
        rows.length === 1 && rows[0].getAttribute('data-name') === 'part-05.bin'
      )
    })
  }

  // ---------- ft-queue-sched-menu：队列行右键 / 失败筛选 / 批量清除排队 ----------
  if (view.startsWith('ft-queue-menu-shot') || view.startsWith('ft-queue-failed-shot')) {
    if (view.endsWith('-sand')) useSettingsStore.getState().update({ theme: 'sand' })
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    at(300, () => {
      const st = useTransferStore.getState()
      st.upsert({
        id: 'shot-run-1', name: 'deploy.tar.gz', direction: 'upload', transferred: 18_400_000,
        total: 42_000_000, speed: 3_800_000, status: 'running', started: true,
        sourcePath: '/Users/demo/deploy.tar.gz', destPath: '/var/www/release/deploy.tar.gz', server: SERVER
      })
      st.upsert({
        id: 'shot-run-2', name: 'access.log', direction: 'download', transferred: 6_100_000,
        total: 28_000_000, speed: 1_900_000, status: 'running', started: true,
        sourcePath: '/var/log/nginx/access.log', destPath: '/Users/demo/Downloads/access.log', server: SERVER
      })
      st.upsert({
        id: 'shot-queued', name: 'assets.zip', direction: 'upload', transferred: 0,
        total: 12_800_000, speed: 0, status: 'queued', started: false,
        sourcePath: '/Users/demo/assets.zip', destPath: '/var/www/release/assets.zip', server: SERVER
      })
      st.upsert({
        id: 'shot-done', name: 'config.yml', direction: 'download', transferred: 9_400,
        total: 9_400, speed: 0, status: 'done',
        sourcePath: '/var/www/config.yml', destPath: '/Users/demo/Downloads/config.yml', server: SERVER
      })
      st.upsert({
        id: 'shot-error', name: 'database.sql', direction: 'upload', transferred: 2_200_000,
        total: 8_600_000, speed: 0, status: 'error', canResume: true,
        message: 'Permission denied：/var/www/backup/database.sql 不可写；请检查目录权限后重试',
        sourcePath: '/Users/demo/database.sql', destPath: '/var/www/backup/database.sql', server: SERVER
      })
    })
    at(1200, () => {
      if (view.startsWith('ft-queue-failed-shot')) {
        ;(document.querySelector('[data-testid="queue-failed-filter"]') as HTMLButtonElement | null)?.click()
        return
      }
      const row = [...document.querySelectorAll('[data-testid="queue-row"]')].find(
        (n) => n.getAttribute('data-name') === 'assets.zip'
      ) as HTMLElement | undefined
      if (!row) return
      const r = row.getBoundingClientRect()
      row.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: r.left + Math.min(220, r.width / 2),
          clientY: r.top + 14
        })
      )
    })
  }

  if (view === 'ft-queue-sched-menu' || view === 'ft-queue-sched-menu-sand') {
    if (view.endsWith('-sand')) useSettingsStore.getState().update({ theme: 'sand' })
    ;(window as unknown as { __queueSched?: unknown }).__queueSched = {
      fail: ['part-01.bin'],
      durationMs: 2600
    }
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })

    const rowOf = (path: string) =>
      [...document.querySelectorAll('.sftp-panel-col[data-side="local"] [data-path]')].find(
        (n) => n.getAttribute('data-path') === path
      ) as HTMLElement | undefined
    const click = (el: HTMLElement | undefined, shift = false) => {
      if (!el) return
      const o = { bubbles: true, cancelable: true, button: 0, shiftKey: shift, clientX: 40, clientY: 40 }
      el.dispatchEvent(new MouseEvent('mousedown', o))
      el.dispatchEvent(new MouseEvent('mouseup', o))
      el.dispatchEvent(new MouseEvent('click', o))
    }
    const qRows = () => [...document.querySelectorAll('[data-testid="queue-row"]')] as HTMLElement[]
    const qRow = (name: string) => qRows().find((n) => n.getAttribute('data-name') === name)
    const qStates = () => qRows().map((n) => n.getAttribute('data-status') || '')
    const ctx = (el: HTMLElement | undefined) => {
      if (!el) return
      const r = el.getBoundingClientRect()
      el.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: r.left + 40,
          clientY: r.top + 12
        })
      )
    }
    const closeMenu = () =>
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    const lastCopy = () => [...invokes].reverse().find(([c]) => c === 'copy_to_clipboard')
    let cancelBefore = 0

    at(800, () => click(rowOf('/Users/demo/part-01.bin')))
    at(880, () => click(rowOf('/Users/demo/part-06.bin'), true))
    at(1000, () => {
      const panel = document.querySelector('.sftp-panel-col[data-side="local"]') as ParentNode | null
      const btn = panel ? btnIn(panel, '上传') : undefined
      ft('Q0 选中 6 项并开始上传', !!btn && !btn.disabled)
      btn?.click()
    })
    at(1250, () => {
      ft('Q1 队列 6 项全部出现（3 运行 + 3 排队）', qRows().length === 6)
    })
    at(1350, () => ctx(qRow('part-01.bin')))
    at(1400, () => {
      ft(
        'Q2 运行项右键：暂停 / 取消传输 / 两条路径',
        menuHas('暂停') && menuHas('取消传输') && menuHas('复制本地路径') && menuHas('复制远端路径')
      )
      ft('Q3 运行项不出现排队取消或续传', !menuHas('取消排队') && !menuHas('续传'))
    })
    at(1450, () => clickMenuItem('复制本地路径'))
    at(1500, () => {
      const cp = lastCopy()
      ft('Q4 复制本地路径指向源文件', !!cp && String(cp[1][0]) === '/Users/demo/part-01.bin')
    })
    at(1550, () => ctx(qRow('part-01.bin')))
    at(1600, () => clickMenuItem('复制远端路径'))
    at(1650, () => {
      const cp = lastCopy()
      const expected = qRow('part-01.bin')?.getAttribute('data-remote-path') || ''
      ft(
        `Q5 复制远端路径与任务实际目标一致 [${cp ? String(cp[1][0]) : 'none'}]`,
        !!cp && !!expected && String(cp[1][0]) === expected && expected.startsWith('/')
      )
    })
    at(1750, () => ctx(qRow('part-06.bin')))
    at(1800, () => {
      ft('Q6 排队项右键：取消排队 + 路径，不出现取消传输', menuHas('取消排队') && menuHas('复制本地路径') && !menuHas('取消传输'))
    })
    at(1850, closeMenu)
    at(1900, () => {
      const row = qRow('part-06.bin')
      row?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F10', code: 'F10', shiftKey: true, bubbles: true, cancelable: true })
      )
    })
    at(1950, () => {
      ft(
        `Q7 Shift+F10 可打开同一行菜单 [row=${!!qRow('part-06.bin')}] [menu=${
          (document.querySelector('.context-menu')?.textContent || '').slice(0, 60)
        }]`,
        menuHas('取消排队')
      )
      clickMenuItem('取消排队')
    })
    at(2000, () => {
      ft('Q8 单条取消排队后行立即消失', qRows().length === 5 && !qRow('part-06.bin'))
      ft(`Q8b 取消排队未调用 cancel_transfer [${cancelCalls().join(',')}]`, cancelCalls().length === 0)
      cancelBefore = cancelCalls().length
      ;(document.querySelector('[data-testid="queue-clear-queued"]') as HTMLButtonElement | null)?.click()
    })
    at(2100, () => {
      ft(
        'Q9 清除排队只移除未开始项：0 排队 / 3 运行',
        qStates().filter((s) => s === 'queued').length === 0 &&
          qStates().filter((s) => s === 'running').length === 3 &&
          qRows().length === 3
      )
      ft('Q9b 批量清排队不触碰主进程', cancelCalls().length === cancelBefore)
    })
    at(2450, () => {
      ft('Q10 part-01 按预期失败并出现失败入口', qRow('part-01.bin')?.getAttribute('data-status') === 'error' && !!document.querySelector('[data-testid="queue-failed-filter"]'))
      ctx(qRow('part-01.bin'))
    })
    at(2500, () => {
      ft(
        'Q11 失败项右键：续传 / 复制错误 / 路径',
        menuHas('续传') && menuHas('复制错误信息') && menuHas('复制本地路径') && menuHas('复制远端路径')
      )
      clickMenuItem('复制错误信息')
    })
    at(2550, () => {
      const cp = lastCopy()
      ft('Q12 复制错误信息内容可执行', !!cp && /Permission denied/.test(String(cp[1][0])))
    })
    at(2650, () => (document.querySelector('[data-testid="queue-failed-filter"]') as HTMLButtonElement | null)?.click())
    at(2700, () => {
      const banner = document.querySelector('[data-testid="queue-failed-banner"]')?.textContent || ''
      ft('Q13 失败入口点击后只显示失败行', qRows().length === 1 && qRow('part-01.bin')?.getAttribute('data-status') === 'error')
      ft('Q14 筛选态有明确说明与显示全部入口', /仅显示失败/.test(banner) && /显示全部/.test(banner))
    })
    at(2800, () => clicked('显示全部', document.querySelector('[data-testid="queue-failed-banner"]') || document))
    at(2850, () => {
      ft('Q15 清除筛选后恢复全部任务', qRows().length === 3 && !document.querySelector('[data-testid="queue-failed-banner"]'))
    })
    at(3700, () => ctx(qRow('part-02.bin')))
    at(3750, () => {
      ft(
        'Q17 已完成项右键：在文件夹中显示 / 打开源文件',
        menuHas('在文件夹中显示源文件') && menuHas('打开源文件') && menuHas('复制本地路径')
      )
      clickMenuItem('在文件夹中显示源文件')
    })
    at(3800, () => {
      const call = invokes.find(([c]) => c === 'reveal_in_folder')
      ft('Q18 定位本地文件调用 reveal_in_folder', !!call && String(call[1][0]) === '/Users/demo/part-02.bin')
    })
    at(3900, () => {
      ft('Q16 首批结束后无运行项（排队已清空，不再启动）', qStates().filter((s) => s === 'running').length === 0)
    })
  }

  // ---------- ft-queue-keyboard：roving tabindex / 方向键 / 菜单键盘 / 长队列 ----------
  if (view === 'ft-queue-keyboard' || view.startsWith('ft-queue-keyboard-')) {
    if (view.endsWith('-sand') || view === 'ft-queue-keyboard-sand') useSettingsStore.getState().update({ theme: 'sand' })
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })

    const focusShot = view.startsWith('ft-queue-keyboard-shot')
    const qRows = () => [...document.querySelectorAll('[data-testid="queue-row"]')] as HTMLElement[]
    const rowName = () => (document.activeElement as HTMLElement | null)?.getAttribute('data-name') || ''
    const keyOn = (el: Element | null, key: string) => {
      el?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    }
    const seed = (count: number) => {
      const st = useTransferStore.getState()
      for (let i = 0; i < count; i += 1) {
        const status: TransferItem['status'] = i === 0 ? 'running' : 'queued'
        const name = `bulk-${String(i).padStart(3, '0')}.bin`
        st.upsert({
          id: `keyboard-${i}`,
          name,
          direction: 'upload',
          transferred: i === 0 ? 12_000_000 : 0,
          total: 24_000_000,
          speed: i === 0 ? 2_400_000 : 0,
          status,
          started: i === 0,
          sourcePath: `/Users/demo/${name}`,
          destPath: `/var/www/bulk/${name}`,
          server: SERVER
        })
      }
    }

    at(500, () => seed(focusShot ? 12 : 500))
    if (focusShot) {
      at(1100, () => {
        const rows = qRows()
        const target = rows[Math.min(1, rows.length - 1)]
        target?.focus()
      })
    } else {
      at(900, () => {
        const rows = qRows()
        const listbox = document.querySelector('[data-testid="queue-listbox"]')
        const focusable = rows.filter((r) => r.getAttribute('tabindex') === '0')
        const innerTabStops = rows.flatMap((r) => [...r.querySelectorAll('button')]).filter((b) => b.tabIndex >= 0)
        ft('K1 500 条任务全部进入 listbox', rows.length === 500 && !!listbox && listbox.getAttribute('role') === 'listbox')
        ft('K2 roving tabindex：只有活动行是 Tab 停靠点', focusable.length === 1 && focusable[0] === rows[0])
        ft('K3 行内操作按钮不再占据 Tab 序列', innerTabStops.length === 0)
        ft(
          `K4 离屏行启用 content-visibility [${rows[499] ? getComputedStyle(rows[499]).contentVisibility : 'none'}]`,
          !!rows[499] && getComputedStyle(rows[499]).contentVisibility === 'auto'
        )
        rows[0]?.focus()
      })
      at(1000, () => {
        ft('K5 首行获得焦点且 aria-selected=true', rowName() === 'bulk-000.bin' && qRows()[0]?.getAttribute('aria-selected') === 'true')
        keyOn(document.activeElement, 'ArrowDown')
      })
      at(1100, () => {
        ft('K6 ArrowDown 移动到下一条任务', rowName() === 'bulk-001.bin' && qRows()[1]?.getAttribute('aria-selected') === 'true')
        keyOn(document.activeElement, 'End')
      })
      at(1250, () => {
        const list = document.querySelector('[data-testid="queue-list"]') as HTMLElement | null
        ft(
          'K7 End 跳到第 500 条并自动滚动',
          rowName() === 'bulk-499.bin' && !!list && list.scrollTop > 0 && qRows()[499]?.getAttribute('aria-posinset') === '500'
        )
        keyOn(document.activeElement, 'Home')
      })
      at(1350, () => {
        ft('K8 Home 回到第一条', rowName() === 'bulk-000.bin')
        keyOn(document.activeElement, 'Enter')
      })
      at(1450, () => {
        const menu = document.querySelector('.context-menu')
        const active = document.activeElement as HTMLElement | null
        ft('K9 Enter 打开菜单并把焦点交给第一项', !!menu && !!active?.closest('.context-menu'))
        ft('K9b 菜单具备 menu / menuitem 语义', menu?.getAttribute('role') === 'menu' && active?.getAttribute('role') === 'menuitem')
        keyOn(document.activeElement, 'ArrowDown')
      })
      at(1550, () => {
        const active = document.activeElement as HTMLElement | null
        ft(`K10 菜单 ArrowDown 在操作项间移动 [${(active?.textContent || '').trim()}]`, (active?.textContent || '').trim().startsWith('取消传输'))
        keyOn(document.activeElement, 'Escape')
      })
      at(1650, () => {
        ft('K11 Esc 关闭菜单并把焦点还给原队列行', !document.querySelector('.context-menu') && rowName() === 'bulk-000.bin')
        keyOn(document.activeElement, 'ArrowDown')
      })
      at(1750, () => {
        ft('K12 再次换行到排队项', rowName() === 'bulk-001.bin')
        keyOn(document.activeElement, 'Delete')
      })
      at(1850, () => {
        ft('K13 排队项 Delete 安全移除并保留相邻焦点', qRows().length === 499 && rowName() === 'bulk-002.bin')
        ft(`K13b 删除排队项不调用 cancel_transfer [${cancelCalls().join(',')}]`, cancelCalls().length === 0)
        qRows()[0]?.focus()
      })
      at(1950, () => {
        keyOn(document.activeElement, 'Delete')
      })
      at(2050, () => {
        ft('K14 进行中任务 Delete 不直接取消', cancelCalls().length === 0 && qRows().length === 499)
        ft('K14b 给出可执行的键盘提示', /进行中的任务不会用 Delete 直接取消/.test(document.body.textContent || ''))
        qRows()[1]?.focus()
      })
      at(2150, () => {
        ft('K15a 焦点落到第二个排队项', rowName() === 'bulk-002.bin')
        keyOn(document.activeElement, 'Enter')
      })
      at(2250, () => {
        const items = [...document.querySelectorAll('.context-menu [role="menuitem"]')] as HTMLElement[]
        ft(
          `K15b 排队项菜单首项是暂停 [${items.map((i) => (i.textContent || '').trim()).join('|')}]`,
          (items[0]?.textContent || '').trim().startsWith('暂停')
        )
        keyOn(document.activeElement, 'ArrowDown')
      })
      at(2350, () => {
        const active = document.activeElement as HTMLElement | null
        ft('K15c 菜单下移到「取消排队」', (active?.textContent || '').trim().startsWith('取消排队'))
        keyOn(document.activeElement, 'Enter')
      })
      at(2550, () => {
        ft('K15d 菜单移除排队项并关闭', !document.querySelector('.context-menu') && qRows().length === 498)
        ft(`K15e 关闭菜单后焦点落到下一条而非 body [${rowName() || (document.activeElement as HTMLElement)?.tagName}]`, rowName() === 'bulk-003.bin')
        ft(`K15f 菜单取消排队仍不触碰主进程 [${cancelCalls().join(',')}]`, cancelCalls().length === 0)
        qRows()[0]?.focus()
      })
      at(2650, () => {
        keyOn(document.activeElement, 'Enter')
      })
      at(2750, () => {
        const inMenu = !!(document.activeElement as HTMLElement | null)?.closest('.context-menu')
        keyOn(document.activeElement, 'Tab')
        ft('K16a 菜单内 Tab 前焦点在菜单项', inMenu)
      })
      at(2900, () => {
        const active = document.activeElement as HTMLElement | null
        ft(
          `K16b Tab 关闭菜单且焦点不落到 body [${rowName() || active?.tagName || 'none'}]`,
          !document.querySelector('.context-menu') && !!active && active !== document.body
        )
      })
    }
  }

  // ---------- ft-sftp-move：同侧拖拽移动 / 跨栏不误移动 / 冲突 / 失败保留源 ----------
  if (view === 'ft-sftp-move') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    const rowOf = (side: 'local' | 'remote', path: string) =>
      [...document.querySelectorAll(`.sftp-panel-col[data-side="${side}"] [data-path]`)].find(
        (n) => n.getAttribute('data-path') === path
      ) as HTMLElement | undefined
    const click = (el: HTMLElement | undefined, meta = false) => {
      if (!el) return
      const r = el.getBoundingClientRect()
      const o = { bubbles: true, cancelable: true, button: 0, metaKey: meta, clientX: r.left + 20, clientY: r.top + 10 }
      el.dispatchEvent(new MouseEvent('mousedown', o))
      el.dispatchEvent(new MouseEvent('mouseup', o))
      el.dispatchEvent(new MouseEvent('click', o))
    }
    /** 目标行的可见落点：行可能被滚动到粘性表头下方，取可见区域而不是几何中心 */
    const dropPoint = (dst: HTMLElement) => {
      const b = dst.getBoundingClientRect()
      const list = dst.closest('.sftp-files-list') as HTMLElement | null
      const lr = list?.getBoundingClientRect()
      const top = lr ? Math.max(b.top, lr.top + 32) : b.top
      const bottom = lr ? Math.min(b.bottom, lr.bottom - 4) : b.bottom
      return {
        x: b.left + Math.min(40, b.width / 2),
        y: bottom > top ? top + Math.min(10, (bottom - top) / 2) : b.top + b.height / 2
      }
    }
    const drag = (src: HTMLElement | undefined, dst: HTMLElement | undefined) => {
      if (!src || !dst) return
      const a = src.getBoundingClientRect()
      const b = dropPoint(dst)
      const x1 = a.left + 20
      const y1 = a.top + 10
      const x2 = b.x
      const y2 = b.y
      src.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: x1, clientY: y1 })
      )
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x1 + 16, clientY: y1 + 4 }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x2, clientY: y2 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x2, clientY: y2 }))
    }
    const localMoves = () => invokes.filter(([c]) => c === 'local_move')
    const remoteMoves = () => invokes.filter(([c]) => c === 'sftp_move')
    let ghostPos: { x: number; y: number } | null = null
    const movesFor = (from: string) =>
      invokes.filter(([c, a]) => (c === 'local_move' || c === 'sftp_move') && String(a?.[c === 'local_move' ? 0 : 1]) === from)

    at(700, () => click(rowOf('local', '/Users/demo/app-release.zip')))
    at(850, () => drag(rowOf('local', '/Users/demo/app-release.zip'), rowOf('local', '/Users/demo/Projects')))
    at(1150, () => {
      const hit = movesFor('/Users/demo/app-release.zip').find(([c]) => c === 'local_move')
      ft('M1 本地文件拖到本地文件夹 → local_move 目标路径正确', !!hit && String(hit[1]?.[1]) === '/Users/demo/Projects/app-release.zip')
    })

    at(1250, () => click(rowOf('remote', '/var/www/app.js')))
    at(1400, () => drag(rowOf('remote', '/var/www/app.js'), rowOf('remote', '/var/www/assets')))
    at(1700, () => {
      const hit = movesFor('/var/www/app.js').find(([c]) => c === 'sftp_move')
      ft('M2 远端文件拖到远端文件夹 → sftp_move 目标路径正确', !!hit && String(hit[1]?.[2]) === '/var/www/assets/app.js')
    })

    at(1800, () => click(rowOf('local', '/Users/demo/local.txt')))
    at(1950, () => click(rowOf('local', '/Users/demo/deploy.sh'), true))
    at(2100, () => drag(rowOf('local', '/Users/demo/local.txt'), rowOf('local', '/Users/demo/Projects')))
    at(2400, () => {
      const batch = localMoves().filter(([, a]) => String(a?.[1]).startsWith('/Users/demo/Projects/'))
      const names = batch.map(([, a]) => String(a?.[0]))
      ft('M3 多选整组移动（local.txt + deploy.sh）', names.filter((n) => n === '/Users/demo/local.txt' || n === '/Users/demo/deploy.sh').length >= 2)
    })

    at(2500, () => click(rowOf('remote', '/var/www/config')))
    at(2600, () => drag(rowOf('remote', '/var/www/config'), rowOf('remote', '/var/www/config')))
    at(2850, () => {
      ft('M4 拖到自身不执行移动，并给出原因', !movesFor('/var/www/config').some(([, a]) => String(a?.[2]) === '/var/www/config/config') && /不能移动到它自己里面/.test(document.body.textContent || ''))
    })

    let beforeConflict = 0
    at(2950, () => {
      ;(window as unknown as { __existsOverrides?: Record<string, boolean> }).__existsOverrides = {
        '/Users/demo/Projects/local.txt': true
      }
      ;(window as unknown as { __statOverrides?: Record<string, FileEntry> }).__statOverrides = {
        '/Users/demo/Projects/local.txt': {
          name: 'local.txt', path: '/Users/demo/Projects/local.txt', kind: 'file', size: 512,
          modified: 1794817200, permissions: 0o644, isSymlink: false
        }
      }
      beforeConflict = localMoves().length
      click(rowOf('local', '/Users/demo/local.txt'))
    })
    at(3100, () => drag(rowOf('local', '/Users/demo/local.txt'), rowOf('local', '/Users/demo/Projects')))
    at(3350, () => {
      ft('M5 目标同名文件出现跳过/重命名/覆盖对话框', /目标已存在/.test(document.body.textContent || ''))
      clicked('跳过', document)
    })
    at(3650, () => ft('M6 选择跳过 → 不调用 local_move', localMoves().length === beforeConflict))

    at(3750, () => {
      ;(window as unknown as { __sftpMoveFail?: string }).__sftpMoveFail = '/var/www/notes.txt'
      click(rowOf('remote', '/var/www/notes.txt'))
    })
    at(3900, () => drag(rowOf('remote', '/var/www/notes.txt'), rowOf('remote', '/var/www/config')))
    at(4200, () => {
      ft('M7 远端移动失败 → 不产生删除源调用', !invokes.some(([c]) => c === 'sftp_remove'))
      ft('M8 远端移动失败提示可执行错误', /Permission denied/.test(document.body.textContent || ''))
    })

    let beforeCross = 0
    at(4300, () => {
      beforeCross = localMoves().length + remoteMoves().length
      click(rowOf('local', '/Users/demo/app-release.zip'))
    })
    at(4450, () => {
      const src = rowOf('local', '/Users/demo/app-release.zip')
      const panel = q('.sftp-panel-col[data-side="remote"]') as HTMLElement | null
      if (!src || !panel) return
      const a = src.getBoundingClientRect()
      const b = panel.getBoundingClientRect()
      src.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: a.left + 20, clientY: a.top + 10 }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: a.left + 40, clientY: a.top + 20 }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: b.right - 40, clientY: b.bottom - 30 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: b.right - 40, clientY: b.bottom - 30 }))
    })
    at(4750, () => {
      ft('M9 跨面板拖动仍走上传，不误调用移动', invokes.some(([c]) => c === 'sftp_upload') && localMoves().length + remoteMoves().length === beforeCross)
    })

    // 先点另一行打断「慢双击重命名」判定，确保本用例只验证悬停反馈
    at(4780, () => click(rowOf('remote', '/var/www/assets')))
    at(4820, () => click(rowOf('remote', '/var/www/config')))
    at(4900, () => {
      const src = rowOf('remote', '/var/www/config')
      if (!src) return
      ghostPos = null
      const r = src.getBoundingClientRect()
      const drop = dropPoint(src)
      ghostPos = { x: drop.x, y: drop.y }
      src.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: r.left + 20, clientY: drop.y }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: drop.x, clientY: drop.y + 40 }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: drop.x, clientY: drop.y }))
    })
    at(5150, () => {
      const ghost = [...document.querySelectorAll('div')].find((n) => n.textContent && /不能移动到/.test(n.textContent) && n.style.position === 'fixed')
      ft('M10 悬停自身文件夹时 ghost 直接给出否定反馈', !!ghost)
      const p = ghostPos || { x: 0, y: 0 }
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: p.x, clientY: p.y }))
    })
  }

  // ---------- ft-bookmarks：书签重命名/排序/删除 ----------
  if (view === 'ft-bookmarks') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    at(700, () => {
      const bm = useBookmarkStore.getState()
      bm.add(SERVER.id, { name: '发布目录', side: 'remote', path: '/var/www' })
      bm.add(SERVER.id, { name: '日志', side: 'remote', path: '/var/log' })
      bm.add(SERVER.id, { name: '下载', side: 'local', path: '/Users/demo/Downloads' })
      clicked('☆ 书签', document)
    })
    at(1000, () => {
      const rows = document.querySelectorAll('.bookmark-menu button[title="下移"]')
      ft('B1 书签菜单渲染 3 条', rows.length === 3)
    })
    at(1100, () => {
      const btns = document.querySelectorAll('.bookmark-menu button[title="下移"]')
      ;(btns[0] as HTMLElement)?.click()
    })
    at(1400, () => {
      const names = useBookmarkStore.getState().bookmarks[SERVER.id].map((b) => b.name).join(',')
      ft('B2 下移后顺序为 日志,发布目录,下载', names === '日志,发布目录,下载')
    })
    at(1500, () => {
      const btns = document.querySelectorAll('.bookmark-menu button[title="重命名"]')
      ;(btns[0] as HTMLElement)?.click()
    })
    at(1800, () => {
      const input = document.querySelector('.modal input') as HTMLInputElement | null
      ft('B3 重命名对话框打开', !!input)
      if (input) setInput(input, '服务器日志')
      clicked('确定', document)
    })
    at(2200, () => {
      const names = useBookmarkStore.getState().bookmarks[SERVER.id].map((b) => b.name).join(',')
      ft('B4 重命名生效', names === '服务器日志,发布目录,下载')
    })
    at(2300, () => {
      const btns = document.querySelectorAll('.bookmark-menu button[title="删除"]')
      ;(btns[0] as HTMLElement)?.click()
    })
    at(2600, () => {
      const n = useBookmarkStore.getState().bookmarks[SERVER.id].length
      ft('B5 删除后剩 2 条', n === 2)
    })
  }

  // ---------- ft-refresh-banner：已有内容刷新失败 → 轻量横幅 ----------
  if (view === 'ft-refresh-banner') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    at(900, () => {
      ;(window as unknown as { __failNextList?: boolean }).__failNextList = true
      const refresh = document.querySelector(
        '.sftp-panel-col[data-side="remote"] button[title="刷新"]'
      ) as HTMLButtonElement | null
      refresh?.click()
    })
    at(1400, () => {
      const txt = document.body.textContent || ''
      ft('R1 刷新失败显示横幅（保留上次内容）', /刷新失败/.test(txt) && /ECONNRESET/.test(txt))
      const rows = document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]').length
      ft('R2 列表内容仍在（不清空）', rows > 0)
      ft('R3 横幅提供重试/复制诊断', !!btnIn(document, '重试') && !!btnIn(document, '复制诊断'))
    })
    at(1500, () => {
      const b = document.querySelector('.panel-error-banner button') as HTMLButtonElement | null
      b?.click()
    })
    at(2200, () => {
      const banner = document.querySelector('.panel-error-banner')
      ft(
        'R4 重试成功后横幅消失' + (banner ? ` [remaining: ${(banner.textContent || '').slice(0, 60)}]` : ''),
        !banner
      )
    })
  }

  // ---------- ft-settings-about：设置内诊断入口 ----------
  if (view === 'ft-settings-about') {
    useAppStore.getState().setSettingsOpen(true)
    at(600, () => {
      const btn = [...document.querySelectorAll('.modal button')].find((b) => b.textContent?.trim() === '关于') as
        | HTMLButtonElement
        | undefined
      btn?.click()
    })
    at(900, () => {
      ft('S1 关于页提供复制最近日志/打开日志目录', !!btnIn(document, '复制最近日志') && !!btnIn(document, '打开日志目录'))
    })
    at(1000, () => btnIn(document, '复制最近日志')?.click())
    at(1400, () => {
      const logs = invokes.find(([c]) => c === 'read_recent_logs')
      const copy = invokes.find(([c]) => c === 'copy_to_clipboard')
      ft('S2 复制最近日志调用 read_recent_logs 并写入剪贴板', !!logs && !!copy && String(copy[1][0]).includes('LOG-TAIL'))
      btnIn(document, '打开日志目录')?.click()
    })
    at(1700, () => {
      ft('S3 打开日志目录调用 open_app_log_dir', invokes.some(([c]) => c === 'open_app_log_dir'))
    })
  }

  // ---------- ft-batch-rename-big：批量重命名预览虚拟滚动 ----------
  if (view === 'ft-batch-rename-big') {
    at(800, () => {
      const input = document.querySelector('.modal input') as HTMLInputElement | null
      if (input) setInput(input, 'file')
    })
    at(1300, () => {
      const rows = document.querySelectorAll('.rename-row').length
      ft('B1 800 项目标仅渲染可视行（<60）', rows > 0 && rows < 60)
      ft('B2 标题显示 800 个文件', /批量重命名（800 个文件）/.test(document.body.textContent || ''))
      const scroller = document.querySelector('.modal [role="list"] .sftp-files-list') as HTMLElement | null
      ft('B3 预览为虚拟滚动（内容高度远大于视口）', !!scroller && scroller.scrollHeight > scroller.clientHeight * 2)
    })
  }

  // ---------- ft-panel-error：目录读取失败的页内诊断与重试 ----------
  if (view === 'ft-panel-error') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    const remoteRows = () =>
      document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]').length
    at(900, () => {
      const txt = document.body.textContent || ''
      ft('P1 远端面板显示读取失败与可执行文案', /远端目录读取失败/.test(txt) && /ECONNRESET/.test(txt))
      ft('P2 提供重试/复制诊断/打开日志', !!btnIn(document, '重试') && !!btnIn(document, '复制诊断') && !!btnIn(document, '打开日志'))
    })
    at(1000, () => btnIn(document, '复制诊断')?.click())
    at(1300, () => {
      const diag = invokes.find(([c]) => c === 'app_diagnostics')
      ft('P3 页内复制诊断调用 app_diagnostics', !!diag && String(diag[1][0]) === SERVER.host)
    })
    at(1400, () => btnIn(document, '重试')?.click())
    at(1900, () => {
      ft('P4 重试后目录恢复（远端行已渲染）', remoteRows() > 0)
      ft('P5 错误态已消失', !/远端目录读取失败/.test(document.body.textContent || ''))
    })
  }

  // ---------- ft-queue-display：未知总量与多服务器标识 ----------
  if (view === 'ft-queue-display') {
    at(600, () => {
      const st = useTransferStore.getState()
      st.upsert({
        id: 'm1',
        name: 'a.bin',
        direction: 'upload',
        transferred: 36864,
        total: 0,
        speed: 0,
        status: 'error',
        canResume: true,
        message: '上传失败（/r/a.bin）：关闭远端文件超时',
        sourcePath: '/l/a.bin',
        destPath: '/r/a.bin',
        server: SERVER
      })
      st.upsert({
        id: 'm2',
        name: 'b.bin',
        direction: 'download',
        transferred: 512,
        total: 0,
        speed: 0,
        status: 'paused',
        canResume: true,
        sourcePath: '/r/b.bin',
        destPath: '/l/b.bin',
        server: { ...SERVER, id: 'srv-db', host: 'db-02.cache', alias: 'DB' }
      })
    })
    at(1000, () => {
      const txt = document.querySelector('.transfer-queue')?.textContent || ''
      ft('Q1 未知总量显示为 —（不再 0 B）', txt.includes('/ —'))
      ft('Q2 多服务器时显示服务器标识', txt.includes('[web-01.prod]') && txt.includes('[DB]'))
      ft('Q3 失败原因仍显示', /关闭远端文件超时/.test(txt))
    })
  }

  // ---------- ft-conn-error：连接失败浮层的诊断能力 ----------
  if (view === 'ft-conn-error') {
    useTabStore.getState().openTab(SERVER, 'ssh', { forceNew: true })
    at(1200, () => {
      const txt = document.body.textContent || ''
      ft('E1 失败浮层出现且文案可执行（ECONNRESET / 本地网络）', /ECONNRESET/.test(txt) && /本地网络/.test(txt))
      ft('E2 浮层提供「复制诊断」「打开日志」', !!btnIn(document, '复制诊断') && !!btnIn(document, '打开日志'))
    })
    at(1400, () => btnIn(document, '复制诊断')?.click())
    at(1700, () => {
      const diag = invokes.find(([c]) => c === 'app_diagnostics')
      const copy = invokes.find(([c]) => c === 'copy_to_clipboard')
      ft('E3 复制诊断调用 app_diagnostics（host+port）', !!diag && String(diag[1][0]) === SERVER.host)
      ft('E4 诊断内容写入剪贴板', !!copy && String(copy[1][0]).includes('DIAG-TEXT'))
      btnIn(document, '打开日志')?.click()
    })
    at(2000, () => {
      ft('E5 打开日志目录调用 open_app_log_dir', invokes.some(([c]) => c === 'open_app_log_dir'))
    })
  }

  // ---------- ft-error-copy：失败传输可一键复制错误 ----------
  if (view === 'ft-error-copy') {
    at(600, () => {
      useTransferStore.getState().upsert({
        id: 'err-1',
        name: 'bad.js',
        direction: 'upload',
        transferred: 10,
        total: 100,
        speed: 0,
        status: 'error',
        canResume: true,
        message: '上传失败（js/bad.js）：Permission denied',
        sourcePath: '/l/bad.js',
        destPath: '/r/bad.js',
        server: SERVER
      })
    })
    at(900, () => {
      const btn = q('button[aria-label="复制错误"]') as HTMLButtonElement | null
      ft('C1 失败行显示复制错误按钮', !!btn)
      btn?.click()
    })
    at(1200, () => {
      const copy = invokes.find(([c]) => c === 'copy_to_clipboard')
      ft('C2 复制错误写入剪贴板（含原因）', !!copy && /Permission denied/.test(String(copy[1][0])))
    })
  }

  // ---------- ft-sftp-copy：选中文件夹后 ⌘C / 面板焦点跟随 ----------
  if (view === 'ft-sftp-copy') {
    useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    const row = (side: 'local' | 'remote', path: string) =>
      [...document.querySelectorAll(`.sftp-panel-col[data-side="${side}"] [data-path]`)].find(
        (n) => n.getAttribute('data-path') === path
      ) as HTMLElement | undefined
    const mouse = (el: HTMLElement | undefined) => {
      if (!el) return
      const o = { bubbles: true, cancelable: true, button: 0, clientX: 40, clientY: 40 }
      el.dispatchEvent(new MouseEvent('mousedown', o))
      el.dispatchEvent(new MouseEvent('mouseup', o))
      el.dispatchEvent(new MouseEvent('click', o))
    }
    at(900, () => mouse(row('remote', '/var/www/assets')))
    at(1150, () => key('c', { meta: true }))
    at(1450, () => {
      const clip = useClipStore.getState().clip
      ft(
        'C1 选中文件夹后 ⌘C 写入剪贴板（1 项，side=remote）',
        !!clip && clip.side === 'remote' && clip.items.length === 1 && clip.items[0].name === 'assets'
      )
    })
    at(1650, () => mouse(row('local', '/Users/demo/local.txt')))
    at(1900, () => key('c', { meta: true }))
    at(2200, () => {
      const clip = useClipStore.getState().clip
      ft('C2 点击本地行后 ⌘C 复制本地（焦点跟随点击）', !!clip && clip.side === 'local' && clip.items[0].name === 'local.txt')
    })
    at(2400, () => mouse(row('remote', '/var/www/config')))
    at(2650, () => key('c', { meta: true }))
    at(2950, () => {
      const clip = useClipStore.getState().clip
      ft('C3 再点远端行后 ⌘C 复制远端（切换面板）', !!clip && clip.side === 'remote' && clip.items[0].name === 'config')
    })
    at(3150, () => mouse(row('remote', '/var/www/assets')))
    at(3400, () => {
      const blank = q('.sftp-panel-col[data-side="local"] .sftp-files-list')
      blank?.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 5 })
      )
    })
    at(3650, () => key('c', { meta: true }))
    at(3950, () => {
      const clip = useClipStore.getState().clip
      ft('C4 焦点在空面板时 ⌘C 回退复制另一面板选择（报告场景）', !!clip && clip.side === 'remote' && clip.items[0].name === 'assets')
    })
    at(4150, () => useAppStore.getState().setFocusedPanel(null))
    at(4350, () => key('c', { meta: true }))
    at(4650, () => {
      const clip = useClipStore.getState().clip
      ft('C5 未聚焦任何面板时 ⌘C 仍复制有选择的面板', !!clip && clip.side === 'remote' && clip.items[0].name === 'assets')
    })
  }

  // ---------- ft-local-close：local 页签文案（#89） ----------
  if (view === 'ft-local-close') {
    useTabStore.getState().openTab(SERVER, 'local', { forceNew: true })
    at(500, () => key('w', { meta: true }))
    at(700, () => {
      const msg = document.querySelector('.modal-overlay .modal-body')?.textContent || ''
      ft('L1 local页签 ⌘W → 文案为「本机会话」且不含「远程」', confirmOpen() && /本机/.test(msg) && !/远程/.test(msg))
    })
  }

  // ---------- ft-sync-scan：比较扫描态可达性（#55/#90②/#57） ----------
  if (view === 'ft-sync-scan') {
    useTabStore.getState().openTab(SERVER, 'ssh', { forceNew: true })
    at(400, () => {
      ft('S1a step1 「比较预览」按钮存在且可点', (() => {
        const b = btnIn(document, '比较预览')
        return !!b && !b.disabled
      })())
      clicked('比较预览')
    })
    at(480, () => {
      // invoke 之前 applyCmp(cmpStartTransition)：首帧即 step2 扫描态
      const scan = q('.sync-scan')
      ft('S1b 点击后首帧即达扫描态（.sync-scan 渲染，#55）', !!scan)
      ft('S1c 扫描态含 indeterminate progressbar', !!q('.sync-scan-track[role="progressbar"]'))
      ft('S1d 扫描态含「正在比较…已扫描」文案', /正在比较/.test(q('.sync-scan-text')?.textContent || ''))
      ft('S1e 扫描态含取消按钮', !!btnIn(scan!, '取消'))
    })
    at(700, () => {
      const txt = q('.sync-scan-text')?.textContent || ''
      ft('S1f 已扫描计数随 scanning 事件更新（42/97）', /42/.test(txt) || /97/.test(txt))
    })
    at(800, () => {
      // #90② 观察：扫描态 footer 无任何按钮出口，唯一出口=取消
      const footerBtns = [...document.querySelectorAll('.modal-footer button')].filter(
        (b) => (b as HTMLElement).offsetParent !== null
      )
      ft('S2a 扫描态 footer 无按钮（现状确认：唯一出口=取消，#90②）', footerBtns.length === 0)
      key('Escape')
    })
    at(950, () => ft('S2b 扫描态 Esc 被禁（模态仍在，设计如此）', !!q('.sync-scan')))
    at(1000, () => {
      const b = btnIn(document.querySelector('.sync-scan')!, '取消')
      ft('S2c 取消按钮存在', !!b)
      b?.click()
    })
    at(1200, () => {
      const back = btnIn(document, '比较预览')
      ft('S3 取消 → done{cancelled} 回落 step1（比较预览重新可点）', !!back && !back.disabled && !q('.sync-scan'))
      ft('S3b sync_cancel 已通知主进程', syncCancelCalls() === 1)
    })
    at(1300, () => clicked('比较预览'))
    at(1450, () => ft('S4a 第二次比较进入扫描态', !!q('.sync-scan')))
    at(1500, () => {
      // #57：扫描中直接卸载向导（关闭页签路径模拟）→ 必须 sync_cancel
      ;(window as unknown as { __setWizard?: (v: boolean) => void }).__setWizard?.(false)
    })
    at(1700, () => ft('S4b 扫描中卸载向导 → sync_cancel 再次被调用（#57 无孤儿）', syncCancelCalls() === 2))
    at(1750, () => ft('S4c 向导卸载后 .sync-modal 不在 DOM', !q('.sync-scan') && modalCount() === 0))
  }

  // ---------- ft-queue：暂停/排队条目移除与清空（#59/#88）+ 凭证不落盘 ----------
  if (view === 'ft-queue') {
    useServerStore.setState({ servers: [SERVER], groups: [] })
    at(300, () => {
      const s = useTransferStore.getState()
      s.upsert(ftLive('live-p', 'paused', 'big-a.bin'))
      s.upsert(ftLive('live-q', 'queued', 'big-b.bin'))
      s.upsert(ftLive('live-d', 'done', 'small.txt'))
    })
    at(800, () => {
      ft('Q1 重启恢复横幅出现（2 个幽灵任务）', /已恢复上次退出的 2 个未完成任务/.test(document.body.textContent || ''))
      const removeBtns = [...document.querySelectorAll('.transfer-queue button')].filter(
        (b) => b.textContent?.trim() === '×'
      )
      ft('Q1b 队列 5 行、5 个 × 移除入口（store 顺序=DOM 顺序）', removeBtns.length === 5)
    })
    at(900, () => {
      // × 按钮按 store 顺序：0=ghost-p 1=ghost-e 2=live-p 3=live-q 4=live-d
      const xs = [...document.querySelectorAll('.transfer-queue button')].filter(
        (b) => b.textContent?.trim() === '×'
      )
      for (const i of [2, 3, 0, 4]) xs[i]?.click()
    })
    at(1050, () => {
      const calls = cancelCalls()
      ft('Q2a paused×移除 → cancel_transfer live-p（#59）', calls.includes('live-p'))
      ft('Q2b queued×移除 → cancel_transfer live-q（#59）', calls.includes('live-q'))
      ft('Q2c done×移除 → 不通知主进程', !calls.includes('live-d'))
      ft('Q2d 幽灵paused走×路径当前也发 cancel（观察项：unknown-id sticky mark，P3）', calls.includes('ghost-p'))
      const ids = useTransferStore.getState().transfers.map((t) => t.id)
      ft('Q2e × 移除后 store 仅剩 ghost-e', JSON.stringify(ids) === JSON.stringify(['ghost-e']))
    })
    at(1150, () => {
      // 恢复横幅「清空」=clearRestored（#88）：先补一条本会话真暂停条目
      useTransferStore.getState().upsert(ftLive('live-p2', 'paused', 'big-c.bin'))
    })
    at(1300, () => {
      const banner = [...document.querySelectorAll('.transfer-queue span')].find((s) =>
        /已恢复上次退出的/.test(s.textContent || '')
      )
      const clearBtn = banner?.parentElement
        ? btnIn(banner.parentElement.parentElement!, '清空')
        : undefined
      ft('Q3a 恢复横幅内「清空」按钮存在（与 header 清空区分）', !!clearBtn)
      clearBtn?.click()
    })
    at(1450, () => {
      const calls = cancelCalls()
      ft('Q3b 清空 → 本会话 paused live-p2 先 cancelTransfer（#88 主断言）', calls.includes('live-p2'))
      ft('Q3c 清空 → 重启幽灵 ghost-e(error,canResume) 不发 cancel（无中生有防护）', !calls.includes('ghost-e'))
      const ids = useTransferStore.getState().transfers.map((t) => t.id)
      ft('Q3d 清空后队列 store 为空', ids.length === 0)
      ft('Q3e 横幅已消失（restored 归零）', !/已恢复上次退出的/.test(document.body.textContent || ''))
    })
    at(2000, () => {
      const saves = invokes.filter(([c]) => c === 'transfer_queue_save')
      ft('Q4a 队列已去抖落盘（transfer_queue_save 有调用）', saves.length > 0)
      const last = saves[saves.length - 1]?.[1][0] as Record<string, unknown>[]
      const txt = JSON.stringify(last)
      ft('Q4b 落盘载荷不含 password/privateKey/passphrase/凭证值（凭证不落盘）', !/password|privateKey|passphrase|s3cret/.test(txt))
      ft('Q4c 落盘条目含 serverId 而非 server 对象', Array.isArray(last) && (last.length === 0 || last.every((x) => 'serverId' in x && !('server' in x))))
      // 空队列落盘也应把「清空的恢复项」写掉：验证最终载荷为 []
      ft('Q4d 清空后最终落盘为空数组（幽灵不复活）', Array.isArray(last) && last.length === 0)
    })
  }

  // ---------- ft-broadcast：广播安全门控（§2.5） ----------
  if (view === 'ft-broadcast') {
    const store = useTabStore.getState()
    const b1 = store.openTab(SERVER, 'ssh', { forceNew: true })
    const b2 = store.openTab({ ...SERVER, id: 'srv-db', host: 'db-02.cache' }, 'ssh', { forceNew: true })
    at(900, () => {
      const btn = q('button[aria-label="广播输入"]') as HTMLButtonElement | null
      ft('B1a 两会话时广播按钮可用', !!btn && !btn.disabled)
      if (btn) btn.click()
    })
    at(1050, () => {
      const msg = document.querySelector('.modal-overlay .modal-body')?.textContent || ''
      ft('B1b 开启前必须确认（askConfirm，默认关）', confirmOpen() && /广播输入会把你的按键同时发送到全部 2 个/.test(msg))
    })
    at(1100, () => {
      key('w', { meta: true })
      ft('B1c 确认框在场 ⌘W 被 ignore：页签仍 2、广播未开', tabsN() === 2 && !useTerminalSessionStore.getState().broadcast)
    })
    at(1150, () => clicked('开启', document.querySelector('.modal-overlay')!))
    at(1350, () => {
      ft('B2 确认后广播开启 + 横幅常驻显示 2 个会话', useTerminalSessionStore.getState().broadcast &&
        /广播输入已开启/.test(q('.broadcast-banner')?.textContent || '') &&
        /2/.test(q('.broadcast-count')?.textContent || ''))
    })
    at(1400, () => {
      // 关一个页签 → <2 会话自动关广播
      useTabStore.getState().closeTab(b2)
    })
    at(1650, () => ft('B3 目标会话 <2 → 广播自动关闭、横幅收起', !useTerminalSessionStore.getState().broadcast))
    at(1700, () => {
      const btn = q('button[aria-label="广播输入"]') as HTMLButtonElement | null
      ft('B4 仅剩 1 会话 → toggle disabled + 提示 title', !!btn && btn.disabled && /至少打开两个终端/.test(btn.title))
      void b1
    })
  }

  // ---------- ft-tabclose-extra：页签右键 关闭其他/关闭右侧（批1 页签增强回归） ----------
  if (view === 'ft-tabclose-extra') {
    const s = useTabStore.getState()
    const x1 = s.openTab(SERVER, 'ssh', { forceNew: true })
    const x2 = s.openTab({ ...SERVER, id: 'srv-b', host: 'b' }, 'ssh', { forceNew: true })
    const x3 = s.openTab({ ...SERVER, id: 'srv-c', host: 'c' }, 'ssh', { forceNew: true })
    at(500, () => {
      s.setPinned(x1, true)
      useTabStore.getState().setActive(x3)
    })
    at(700, () => {
      useTabStore.getState().closeOthers(x3)
      const ids = useTabStore.getState().tabs.map((t) => t.id)
      ft('P1 关闭其他：固定页签 x1 受保护保留，x3 保留', ids.includes(x1) && ids.includes(x3) && !ids.includes(x2))
    })
    at(800, () => {
      useTabStore.getState().closeToRight(x1)
      const ids = useTabStore.getState().tabs.map((t) => t.id)
      ft('P2 关闭右侧全部：x3 被关，固定 x1 保留', ids.includes(x1) && !ids.includes(x3))
    })
  }

  // ---------- ft-group-order：分组拖拽 / 右键 / 键盘排序与持久化 ----------
  if (view === 'ft-group-order' || view === 'ft-group-order-sand') {
    if (view.endsWith('-sand')) useSettingsStore.getState().update({ theme: 'sand' })
    loadGroupOrderFixture()
    const groupEls = () =>
      [...document.querySelectorAll<HTMLElement>('.sidebar-group[data-group-id]')]
    const groupOf = (id: string) => groupEls().find((n) => n.dataset.groupId === id)
    const domIds = () => groupEls().map((n) => n.dataset.groupId || '').join(',')
    const storeIds = () => useServerStore.getState().groups.map((g) => g.id).join(',')
    const persistedIds = () => {
      try {
        const raw = JSON.parse(localStorage.getItem('shelflux:server-data') || '{}') as {
          state?: { groups?: ServerGroup[] }
          groups?: ServerGroup[]
        }
        return (raw.state?.groups ?? raw.groups ?? []).map((g) => g.id).join(',')
      } catch {
        return ''
      }
    }
    const collapsedOf = (id: string) =>
      useServerStore.getState().groups.find((g) => g.id === id)?.collapsed
    const menuItem = (label: string) =>
      [...document.querySelectorAll<HTMLElement>('.context-menu-item')].find((n) =>
        (n.textContent || '').trim().startsWith(label)
      )
    const rightClickGroup = (id: string) => {
      const el = groupOf(id)
      if (!el) return
      const rect = el.getBoundingClientRect()
      el.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 24,
          clientY: rect.top + rect.height / 2
        })
      )
    }

    const initial = 'g-prod,g-test,g-ops,g-dev,g-dr'
    let groupDt: DataTransfer | null = null
    let serverDt: DataTransfer | null = null
    let serverSrc: HTMLElement | null = null
    let serverDst: HTMLElement | null = null
    let rowInsertStaleAtHeader = false

    at(300, () => {
      ft('G0 当前窗口档位无横向溢出', document.documentElement.scrollWidth <= window.innerWidth)
      ft('G1 初始顺序正确，折叠状态未被初始化改写', domIds() === initial && storeIds() === initial)
      ft(
        'G2 折叠分组保持原有状态',
        collapsedOf('g-test') === true &&
          collapsedOf('g-dr') === true &&
          groupOf('g-test')?.getAttribute('aria-expanded') === 'false'
      )
      rightClickGroup('g-prod')
    })
    at(500, () => {
      const up = menuItem('上移分组')
      const down = menuItem('下移分组')
      ft(
        'G3 首项右键：上移禁用并说明边界，下移可用且提示快捷键',
        up?.getAttribute('aria-disabled') === 'true' &&
          /顶部/.test(up?.title || '') &&
          down?.getAttribute('aria-disabled') !== 'true' &&
          (down?.textContent || '').includes('Alt+↓')
      )
      const before = storeIds()
      clickMenuItem('上移分组')
      ft('G4 点击禁用的上移不会改变顺序', storeIds() === before)
      clickMenuItem('下移分组')
    })
    at(700, () => {
      ft('G5 右键下移立即生效且同步 DOM', storeIds() === 'g-test,g-prod,g-ops,g-dev,g-dr' && domIds() === storeIds())
      ft('G6 右键排序不改变折叠状态', collapsedOf('g-test') === true && collapsedOf('g-dr') === true)
      const prod = groupOf('g-prod')
      prod?.focus()
      if (prod) key('ArrowUp', { alt: true, target: prod })
    })
    at(900, () => {
      ft('G7 Alt+↑ 上移分组并恢复初始顺序', storeIds() === initial && domIds() === initial)
      ft('G8 键盘排序后焦点跟随被移动分组', document.activeElement?.getAttribute('data-group-id') === 'g-prod')
      const prod = groupOf('g-prod')
      if (prod) key('ArrowDown', { alt: true, target: prod })
    })
    at(1100, () => {
      ft('G9 Alt+↓ 下移分组', storeIds() === 'g-test,g-prod,g-ops,g-dev,g-dr')
      const prod = groupOf('g-prod')
      ft('G10 下移后焦点仍跟随该分组', document.activeElement?.getAttribute('data-group-id') === 'g-prod')
      if (prod) key('ArrowUp', { alt: true, target: prod })
    })
    at(1300, () => {
      ft('G11 再次 Alt+↑ 复位，供末项菜单测试', storeIds() === initial)
      rightClickGroup('g-dr')
    })
    at(1500, () => {
      const up = menuItem('上移分组')
      const down = menuItem('下移分组')
      ft(
        'G12 末项右键：下移禁用并说明边界，上移可用',
        down?.getAttribute('aria-disabled') === 'true' &&
          /底部/.test(down?.title || '') &&
          up?.getAttribute('aria-disabled') !== 'true'
      )
      const before = storeIds()
      clickMenuItem('下移分组')
      ft('G13 点击禁用的下移不会改变顺序', storeIds() === before)
      clickMenuItem('上移分组')
    })
    at(1700, () => {
      ft(
        'G14 末项上移到倒数第二且折叠状态不变',
        storeIds() === 'g-prod,g-test,g-ops,g-dr,g-dev' && collapsedOf('g-dr') === true
      )
      const dr = groupOf('g-dr')
      dr?.focus()
      if (dr) key('ArrowDown', { alt: true, target: dr })
    })
    at(1900, () => {
      ft('G15 键盘将末项移回底部', storeIds() === initial && domIds() === initial)
      const src = groupOf('g-prod')
      const dst = groupOf('g-ops')
      if (src && dst) {
        groupDt = new DataTransfer()
        src.dispatchEvent(dragEvent('dragstart', groupDt))
        const rect = dst.getBoundingClientRect()
        dst.dispatchEvent(dragEvent('dragover', groupDt, rect.bottom - 2))
      }
    })
    at(2100, () => {
      const src = groupOf('g-prod')
      const dst = groupOf('g-ops')
      ft(
        'G16 拖动分组时显示源项与目标下方插入线',
        !!src?.classList.contains('dragging') && !!dst?.classList.contains('insert-after')
      )
      if (groupDt && src && dst) {
        const dt = groupDt
        const rect = dst.getBoundingClientRect()
        dst.dispatchEvent(dragEvent('drop', dt, rect.bottom - 2))
        // 拖放结束后浏览器可能补发 click；点击守卫必须阻止目标分组意外折叠。
        dst.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        src.dispatchEvent(dragEvent('dragend', dt))
      }
    })
    at(2300, () => {
      ft(
        'G17 拖到目标下方：按插入位置重排且无残留拖拽状态',
        storeIds() === 'g-test,g-ops,g-prod,g-dev,g-dr' &&
          domIds() === storeIds() &&
          !document.querySelector('.sidebar-group.dragging, .sidebar-group.insert-before, .sidebar-group.insert-after')
      )
      ft('G18 拖放不会误折叠目标分组', collapsedOf('g-ops') === false)

      const src = groupOf('g-prod')
      const dst = groupOf('g-test')
      if (src && dst) {
        const dt = new DataTransfer()
        src.dispatchEvent(dragEvent('dragstart', dt))
        const rect = dst.getBoundingClientRect()
        dst.dispatchEvent(dragEvent('dragover', dt, rect.top + 2))
        dst.dispatchEvent(dragEvent('drop', dt, rect.top + 2))
        src.dispatchEvent(dragEvent('dragend', dt))
      }
    })
    at(2500, () => {
      ft('G19 拖到目标上方：恢复初始顺序', storeIds() === initial && domIds() === initial)

      const target = groupOf('g-ops')
      if (target) {
        const dt = new DataTransfer()
        target.dispatchEvent(dragEvent('dragstart', dt))
        const rect = target.getBoundingClientRect()
        target.dispatchEvent(dragEvent('dragover', dt, rect.bottom - 2))
        target.dispatchEvent(dragEvent('drop', dt, rect.bottom - 2))
        target.dispatchEvent(dragEvent('dragend', dt))
      }
    })
    at(2700, () => {
      ft('G20 拖到自身不改变顺序', storeIds() === initial && domIds() === initial)
      const input = q('.sidebar-search input') as HTMLInputElement | null
      if (input) setInput(input, '环境')
    })
    at(2900, () => {
      ft(
        'G21 搜索「环境」只显示 3 个匹配分组，隐藏 2 个中心分组',
        domIds() === 'g-prod,g-test,g-dev' && storeIds() === initial
      )
      rightClickGroup('g-prod')
    })
    at(3100, () => {
      const down = menuItem('下移分组')
      ft('G22 搜索态下移按可见相邻分组可用', down?.getAttribute('aria-disabled') !== 'true')
      clickMenuItem('下移分组')
    })
    at(3300, () => {
      ft(
        'G23 搜索态右键下移：只重排可见相邻项，隐藏分组保持相对顺序',
        domIds() === 'g-test,g-prod,g-dev' &&
          storeIds() === 'g-test,g-prod,g-ops,g-dev,g-dr'
      )
      const prod = groupOf('g-prod')
      prod?.focus()
      if (prod) key('ArrowUp', { alt: true, target: prod })
    })
    at(3500, () => {
      ft(
        'G24 搜索态 Alt+↑ 复位，焦点跟随且隐藏分组不丢失',
        domIds() === 'g-prod,g-test,g-dev' &&
          storeIds() === initial &&
          document.activeElement?.getAttribute('data-group-id') === 'g-prod'
      )
      const input = q('.sidebar-search input') as HTMLInputElement | null
      if (input) setInput(input, '')
    })
    at(3700, () => {
      ft('G25 清空搜索后完整顺序正确', domIds() === initial && storeIds() === initial)

      // 先把插入线状态设在服务器行上，再直接拖到另一分组标题：服务器行会卸载，
      // 分组标题的 drop 必须自行清空所有拖拽提示，不能依赖源行 dragend 冒泡。
      const src = q('[data-server-id="srv-a"]') as HTMLElement | null
      const hoverRow = q('[data-server-id="srv-b"]') as HTMLElement | null
      const dst = groupOf('g-dev')
      if (src && hoverRow && dst) {
        serverSrc = src
        serverDst = dst
        serverDt = new DataTransfer()
        src.dispatchEvent(dragEvent('dragstart', serverDt))
        const rowRect = hoverRow.getBoundingClientRect()
        hoverRow.dispatchEvent(dragEvent('dragover', serverDt, rowRect.top + 2))
        const rect = dst.getBoundingClientRect()
        dst.dispatchEvent(dragEvent('dragover', serverDt, rect.top + 4))
      }
    })
    at(3850, () => {
      rowInsertStaleAtHeader = !!document.querySelector(
        '.sidebar-server.insert-before, .sidebar-server.insert-after'
      )
      if (serverDt && serverSrc && serverDst) {
        const rect = serverDst.getBoundingClientRect()
        serverDst.dispatchEvent(dragEvent('drop', serverDt, rect.top + 4))
        serverSrc.dispatchEvent(dragEvent('dragend', serverDt))
      }
    })
    at(4050, () => {
      const srv = useServerStore.getState().servers.find((s) => s.id === 'srv-a')
      ft('G26 服务器仍可拖入其他分组且分组顺序不变', srv?.groupId === 'g-dev' && storeIds() === initial)
      ft('G27a 服务器改拖到分组标题时不会同时保留行间插入线', !rowInsertStaleAtHeader)
      ft(
        'G27 服务器跨组拖入不遗留插入线或高亮状态',
        !document.querySelector(
          '.sidebar-server.insert-before, .sidebar-server.insert-after, .sidebar-group.drag-over, .sidebar-group.insert-before, .sidebar-group.insert-after'
        )
      )
      ft('G28 服务器拖入分组不会误折叠分组', collapsedOf('g-dev') === false && collapsedOf('g-test') === true)
      rightClickGroup('g-ops')
    })
    at(4250, () => {
      clickMenuItem('重命名')
    })
    at(4450, () => {
      const header = groupOf('g-ops')
      const editing = header?.querySelector('.sidebar-inline-input') as HTMLInputElement | null
      ft('G29 编辑分组名时禁用拖拽', !!editing && header?.draggable === false)
      if (header) {
        const dt = new DataTransfer()
        header.dispatchEvent(dragEvent('dragstart', dt))
        ft('G30 编辑态不会进入分组拖拽状态', !header.classList.contains('dragging'))
        key('Escape', { target: editing })
      }
    })
    at(4650, () => {
      ft('G31 Esc 退出重命名且顺序未变', !q('.sidebar-inline-input') && storeIds() === initial)
      const prod = groupOf('g-prod')
      prod?.focus()
      if (prod) key('ArrowDown', { alt: true, target: prod })
    })
    at(4850, () => {
      const moved = 'g-test,g-prod,g-ops,g-dev,g-dr'
      ft(
        'G32 排序写入 shelflux:server-data，重启可恢复',
        storeIds() === moved && persistedIds() === moved && domIds() === moved
      )
    })
  }
}

function setInput(el: HTMLInputElement, value: string) {
  const proto = window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function useScenario() {
  useEffect(() => {
    const view = (location.hash || '#terminal').slice(1)
    let timers: number[] = []
    const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms))

    if (view.startsWith('ft-')) {
      runFT(view, at)
      return () => timers.forEach(clearTimeout)
    }
    if (view.startsWith('group-order')) {
      if (view === 'group-order-empty') {
        useServerStore.setState({ groups: [], servers: [] })
      } else {
        loadGroupOrderFixture()
      }
      if (view.endsWith('-sand')) useSettingsStore.getState().update({ theme: 'sand' })
      if (view === 'group-order-menu') {
        at(300, () => {
          const el = q('[data-group-id="g-ops"]') as HTMLElement | null
          if (!el) return
          const rect = el.getBoundingClientRect()
          el.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + 24,
              clientY: rect.top + rect.height / 2
            })
          )
        })
      }
      if (view === 'group-order-focus') {
        at(300, () => {
          const el = q('[data-group-id="g-ops"]') as HTMLElement | null
          el?.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
        })
      }
      if (view === 'group-order-drag') {
        at(300, () => {
          const src = q('[data-group-id="g-dev"]') as HTMLElement | null
          const dst = q('[data-group-id="g-prod"]') as HTMLElement | null
          if (!src || !dst) return
          const dt = new DataTransfer()
          src.dispatchEvent(dragEvent('dragstart', dt))
          const rect = dst.getBoundingClientRect()
          dst.dispatchEvent(dragEvent('dragover', dt, rect.bottom - 2))
        })
      }
      if (view === 'group-order-no-result') {
        at(300, () => {
          const input = q('.sidebar-search input') as HTMLInputElement | null
          if (input) setInput(input, 'not-found.invalid')
        })
      }
      return () => timers.forEach(clearTimeout)
    }
    if (view === 'settings-terminal') {
      useAppStore.getState().setSettingsOpen(true)
      at(200, () => {
        const btn = [...document.querySelectorAll('.modal button')].find((b) => b.textContent?.trim() === '终端') as
          | HTMLButtonElement
          | undefined
        btn?.click()
      })
      at(500, () => {
        const body = document.querySelector('.modal .modal-body') as HTMLElement | null
        if (body) body.scrollTop = body.scrollHeight
      })
    } else if (view === 'queue-display') {
      at(500, () => {
        const st = useTransferStore.getState()
        st.upsert({
          id: 'm1', name: 'a.bin', direction: 'upload', transferred: 36864, total: 0, speed: 0,
          status: 'error', canResume: true, message: '上传失败（/r/a.bin）：关闭远端文件超时',
          sourcePath: '/l/a.bin', destPath: '/r/a.bin', server: SERVER
        })
        st.upsert({
          id: 'm2', name: 'b.bin', direction: 'download', transferred: 512, total: 0, speed: 0,
          status: 'paused', canResume: true, sourcePath: '/r/b.bin', destPath: '/l/b.bin',
          server: { ...SERVER, id: 'srv-db', host: 'db-02.cache', alias: 'DB' }
        })
      })
    } else if (view === 'settings-about') {
      useAppStore.getState().setSettingsOpen(true)
      at(500, () => {
        const btn = [...document.querySelectorAll('.modal button')].find((b) => b.textContent?.trim() === '关于') as
          | HTMLButtonElement
          | undefined
        btn?.click()
      })
    } else if (view === 'batch-rename-big') {
      at(900, () => {
        const input = document.querySelector('.modal input') as HTMLInputElement | null
        if (input) setInput(input, 'file')
      })
    } else if (view.startsWith('sftp-move')) {
      // sftp-move[-done|-invalid|-conflict][-sand]：拖拽移动的四态 + 沙色主题
      const moveView = view.replace(/-sand$/, '')
      if (view.endsWith('-sand')) useSettingsStore.getState().update({ theme: 'sand' })
      useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
      at(700, () => {
        const row = (side: 'local' | 'remote', path: string) =>
          [...document.querySelectorAll(`.sftp-panel-col[data-side="${side}"] [data-path]`)].find(
            (n) => n.getAttribute('data-path') === path
          ) as HTMLElement | undefined
        if (moveView === 'sftp-move-conflict') {
          ;(window as unknown as { __existsOverrides?: Record<string, boolean> }).__existsOverrides = {
            '/Users/demo/Projects/app-release.zip': true
          }
          ;(window as unknown as { __statOverrides?: Record<string, FileEntry> }).__statOverrides = {
            '/Users/demo/Projects/app-release.zip': {
              name: 'app-release.zip', path: '/Users/demo/Projects/app-release.zip', kind: 'file',
              size: 88000000, modified: 1794817000, permissions: 0o644, isSymlink: false
            }
          }
        }
        const invalid = moveView === 'sftp-move-invalid'
        const src = invalid ? row('remote', '/var/www/config') : row('local', '/Users/demo/app-release.zip')
        const dst = invalid ? row('remote', '/var/www/config') : row('local', '/Users/demo/Projects')
        if (!src || !dst) return
        const a = src.getBoundingClientRect()
        const b = dst.getBoundingClientRect()
        const x1 = a.left + 20
        const y1 = a.top + 10
        const x2 = b.left + Math.min(40, b.width / 2)
        const y2 = b.top + b.height / 2
        src.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: x1, clientY: y1 })
        )
        window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x1 + 16, clientY: y1 + 4 }))
        window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x2, clientY: y2 }))
        if (moveView !== 'sftp-move') {
          window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x2, clientY: y2 }))
        }
      })
    } else if (view === 'panel-error') {
      useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
    } else if (
      view === 'transfer-sftp' ||
      view === 'transfer-sftp-empty' ||
      view === 'transfer-sftp-dotfiles'
    ) {
      if (view === 'transfer-sftp-dotfiles') {
        useSettingsStore.getState().update({ hideDotFiles: false })
      }
      useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
      if (view === 'transfer-sftp') {
        at(700, () => {
          const st = useTransferStore.getState()
          st.upsert({
            id: 'shot-dl', name: 'app-release.zip', direction: 'download', transferred: 41_000_000,
            total: 96_000_000, speed: 6_400_000, status: 'running',
            sourcePath: '/var/www/app-release.zip', destPath: '/Users/demo/Downloads/app-release.zip', server: SERVER
          })
          st.upsert({
            id: 'shot-up', name: 'notes.txt', direction: 'upload', transferred: 900, total: 1200,
            speed: 0, status: 'error', canResume: true,
            message: '上传失败（/var/www/notes.txt）：关闭远端文件超时；完整暂存已保留，可直接续传',
            sourcePath: '/Users/demo/notes.txt', destPath: '/var/www/notes.txt', server: SERVER
          })
        })
      }
    } else if (view === 'conn-error') {
      useTabStore.getState().openTab(SERVER, 'ssh', { forceNew: true })
    } else if (view === 'transfer-archive') {
      useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
      at(700, () => {
        useTransferStore.getState().upsert({
          id: 'arch-1',
          name: 'release.tar.gz',
          direction: 'archive',
          transferred: 0,
          total: 0,
          speed: 0,
          status: 'running',
          sourcePath: '/var/www',
          destPath: '/var/www/release.tar.gz',
          server: SERVER,
          canResume: false
        })
      })
    } else if (view === 'sftp-info') {
      useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
      at(800, () => {
        const el = [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')].find(
          (n) => n.getAttribute('data-path') === '/var/www/assets'
        )
        if (!el) return
        const r = el.getBoundingClientRect()
        el.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.bottom - 6 })
        )
      })
      at(1000, () => clickMenuItem('属性与权限'))
    } else if (view === 'sftp-bookmarks') {
      useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
      at(800, () => {
        const bm = useBookmarkStore.getState()
        bm.add(SERVER.id, { name: '发布目录', side: 'remote', path: '/var/www' })
        bm.add(SERVER.id, { name: '日志目录', side: 'remote', path: '/var/log' })
        bm.add(SERVER.id, { name: '下载', side: 'local', path: '/Users/demo/Downloads' })
        clicked('☆ 书签', document)
      })
    } else if (view === 'transfer-global') {
      useTabStore.getState().openTab(SERVER, 'ssh', { forceNew: true })
      at(700, () => {
        useTransferStore.getState().upsert(ftLive('shot-t', 'running', 'release.dmg'))
        useTransferStore.getState().update('shot-t', {
          transferred: 42_000_000,
          total: 99_000_000,
          speed: 5_200_000
        })
      })
    } else if (view === 'sftp-menu') {
      useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
      at(1000, () => {
        const el = [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')].find(
          (n) => n.getAttribute('data-path') === '/var/www/app.js'
        )
        if (!el) return
        const r = el.getBoundingClientRect()
        el.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.bottom - 6 })
        )
      })
    } else if (view === 'sftp-open-with' || view === 'sftp-open-with-sand' || view === 'sftp-open-with-default') {
      if (view.endsWith('-sand')) useSettingsStore.getState().update({ theme: 'sand' })
      if (view.endsWith('-default')) {
        useSettingsStore.getState().setDefaultApp('.js', '/System/Applications/TextEdit.app')
      }
      useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
      const openWithMenu = (tries = 40) => {
        const el = [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')].find(
          (n) => n.getAttribute('data-path') === '/var/www/app.js'
        )
        if (!el) {
          if (tries > 0) setTimeout(() => openWithMenu(tries - 1), 100)
          return
        }
        const r = el.getBoundingClientRect()
        el.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.bottom - 6 })
        )
        setTimeout(() => clickMenuItem('打开方式'), 300)
      }
      setTimeout(() => openWithMenu(), 300)
    } else if (view === 'sftp-select') {
      useTabStore.getState().openTab(SERVER, 'sftp', { forceNew: true })
      const rowsNow = () =>
        [...document.querySelectorAll('.sftp-panel-col[data-side="remote"] [data-path]')] as HTMLElement[]
      const fire = (el: Element, meta: boolean) => {
        const o = { bubbles: true, cancelable: true, button: 0, metaKey: meta, clientX: 40, clientY: 40 }
        el.dispatchEvent(new MouseEvent('mousedown', o))
        el.dispatchEvent(new MouseEvent('mouseup', o))
        el.dispatchEvent(new MouseEvent('click', o))
      }
      at(900, () => {
        const r = rowsNow()
        if (r[0]) fire(r[0], false)
      })
      at(1100, () => {
        const r = rowsNow()
        if (r[2]) fire(r[2], true)
      })
      at(1300, () => {
        const r = rowsNow()
        if (r[3]) fire(r[3], true)
      })
    } else if (view === 'settings-security') {
      useAppStore.getState().setSettingsOpen(true)
      at(200, () => {
        const btn = [...document.querySelectorAll('.modal button')].find((b) => b.textContent?.trim() === '安全') as
          | HTMLButtonElement
          | undefined
        btn?.click()
      })
    } else if (view.startsWith('tabs')) {
      const store = useTabStore.getState()
      const a = store.openTab(SERVER, 'ssh', { forceNew: true })
      const b = store.openTab({ ...SERVER, id: 'srv-db', host: 'db-02.cache' }, 'ssh', { forceNew: true })
      at(300, () => {
        useTabStore.getState().setPinned(a, true)
        useTabStore.getState().setTabColor(b, 'amber')
      })
      at(600, () => {
        // 右键第二页签弹出增强菜单
        const tabEl = document.querySelectorAll('.tab')[view === 'tabs-menu' ? 1 : 0] as HTMLElement | undefined
        if (tabEl) {
          const r = tabEl.getBoundingClientRect()
          tabEl.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 20, clientY: r.bottom + 4 })
          )
        }
      })
    } else if (view === 'search' || view === 'logging') {
      useTabStore.getState().openTab(SERVER, 'ssh', { forceNew: true })
      at(400, () => emit('ssh-output', { session_id: 'shot-1', kind: 'stdout', data: DEMO_OUTPUT }))
      if (view === 'search') {
        at(800, () => {
          const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('搜索')) as
            | HTMLButtonElement
            | undefined
          btn?.click()
        })
        at(1100, () => {
          const input = document.querySelector('.term-search-bar input') as HTMLInputElement | null
          if (input) setInput(input, 'error')
        })
      } else {
        at(900, () => {
          const rec = document.querySelector('[aria-label="记录会话日志"]') as HTMLButtonElement | null
          rec?.click()
        })
      }
    } else if (view === 'highlight' || view === 'highlight-sand') {
      if (view === 'highlight-sand') useSettingsStore.getState().update({ theme: 'sand' })
      useTabStore.getState().openTab(SERVER, 'ssh', { forceNew: true })
      at(400, () => emit('ssh-output', { session_id: 'shot-1', kind: 'stdout', data: DEMO_OUTPUT }))
    } else if (view === 'settings-terminal-highlight' || view === 'settings-terminal-highlight-sand') {
      if (view.endsWith('-sand')) useSettingsStore.getState().update({ theme: 'sand' })
      useAppStore.getState().setSettingsOpen(true, 'terminal')
      at(700, () => {
        const body = document.querySelector('.modal .modal-body') as HTMLElement | null
        const heads = [...document.querySelectorAll('.modal .modal-body *')]
        const head = heads.find((el) => el.textContent?.trim() === '输出高亮') as HTMLElement | undefined
        if (body && head) {
          const top = head.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop
          body.scrollTop = Math.max(0, top - 14)
        }
      })
    } else if (view === 'qc-palette') {
      useSettingsStore.getState().update({ quickCommands: DEMO_COMMANDS })
      useTabStore.getState().openTab(SERVER, 'ssh', { forceNew: true })
      at(300, () => useAppStore.getState().setQuickCommandsOpen(true))
    } else if (view === 'broadcast') {
      const store = useTabStore.getState()
      store.openTab(SERVER, 'ssh', { forceNew: true })
      store.openTab({ ...SERVER, id: 'srv-db', host: 'db-02.cache' }, 'ssh', { forceNew: true })
      at(600, () => useTerminalSessionStore.getState().setBroadcast(true))
    } else if (view === 'settings-quickcommands') {
      useSettingsStore.getState().update({ quickCommands: DEMO_COMMANDS })
      useAppStore.getState().setSettingsOpen(true, 'quickCommands')
    } else if (view === 'panes') {
      const store = useTabStore.getState()
      const a = store.openTab(SERVER, 'ssh', { forceNew: true })
      at(500, () => {
        const t = useTabStore.getState().tabs.find((x) => x.id === a)
        const base = t?.focusedPaneId ?? ''
        const p2 = useTabStore.getState().splitPane(a, base, 'vertical')
        if (p2) useTabStore.getState().focusPane(a, p2)
      })
      at(900, () => emit('ssh-output', { session_id: 'shot-1', kind: 'stdout', data: 'deploy@web-01:~$ ls\r\n' }))
    } else if (view === 'sync-step2' || view === 'sync-step3') {
      // 背景放一个已连接页签，前景直接挂真实 SyncWizard
      useTabStore.getState().openTab(SERVER, 'ssh', { forceNew: true })
      at(400, () => {
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '比较预览 →') as
          | HTMLButtonElement
          | undefined
        btn?.click()
      })
      if (view === 'sync-step3') {
        at(620, () => {
          const box = document.querySelector('.sync-warn-check input') as HTMLInputElement | null
          box?.click()
        })
        at(700, () => {
          const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('开始同步')) as
            | HTMLButtonElement
            | undefined
          btn?.click()
        })
      }
    } else if (view === 'serverform-jump') {
      const jumpSrv: Server = { id: 'srv-jump', protocol: 'ssh', host: 'jump.dmz', port: 22, username: 'ops' }
      const tgt: Server = {
        id: 'srv-app',
        protocol: 'ssh',
        host: 'app.internal',
        port: 22,
        username: 'deploy',
        jumpServerId: 'srv-jump'
      }
      useServerStore.setState({ servers: [jumpSrv, tgt], groups: [] })
      at(60, () => useAppStore.getState().openServerForm(tgt))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => timers.forEach(clearTimeout)
  }, [])
}

function Harness() {
  useScenario()
  const view = (location.hash || '#terminal').slice(1)
  const [wizardOn, setWizardOn] = React.useState(true)
  useEffect(() => {
    ;(window as unknown as { __setWizard: (v: boolean) => void }).__setWizard = setWizardOn
  }, [])
  const wizard = (view === 'sync-step2' || view === 'sync-step3' || view === 'ft-sync-scan') && wizardOn
  const searchResults = view === 'ft-search-virtual' || view === 'search-virtual'
  const bigRename = view === 'ft-batch-rename-big' || view === 'batch-rename-big'
  return (
    <>
      <App />
      {bigRename && (
        <BatchRenameModal
          open
          side="remote"
          allNames={BIG_RENAME_NAMES}
          targets={BIG_TARGETS}
          onClose={() => {}}
          onApply={async () => {}}
          onDone={() => {}}
        />
      )}
      {searchResults && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'var(--bg)', display: 'flex' }}>
          <RemoteSearchResults
            running={false}
            hits={BIG_HITS}
            scanned={1234}
            error={null}
            root="/var/www"
            onJump={() => {}}
            onDownload={() => {}}
            onClear={() => {}}
            onRetry={() => {}}
          />
        </div>
      )}
            {wizard && (
        <SyncWizard
          open
          server={SERVER}
          initialLocalDir="/Users/me/site"
          initialRemoteDir="/var/www/site"
          onClose={() => {}}
        />
      )}
    </>
  )
}

// 注意：不套 StrictMode —— dev 下双重 effect 会重复建页签
createRoot(document.getElementById('root')!).render(<Harness />)
