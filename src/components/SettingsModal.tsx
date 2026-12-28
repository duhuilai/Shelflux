import { useEffect, useState } from 'react'
import { useAppStore } from '@/stores/ui-store'
import { useSettingsStore, applyTheme, THEME_LIST, resolveThemeId } from '@/stores/settings-store'
import { useServerStore } from '@/stores/server-store'
import { askConfirm, hasOpenDialog } from '@/stores/dialog-store'
import { toast } from '@/stores/toast-store'
import { api } from '@/lib/ipc'
import { TERM_SCHEMES } from '@/lib/term-theme'
import { formatBytes } from '@/lib/path'
import { cleanIpcErrorMessage, friendlyNetError } from '@/lib/errors'
import {
  QuickCommandEditor,
  QuickCommandRow,
  QuickCommandsEmpty,
  confirmDeleteQuickCommand
} from '@/components/QuickCommands'
import { newQuickCommand, removeQuickCommand, upsertQuickCommand } from '@/lib/quick-commands'
import { HighlightRulesEditor } from '@/components/HighlightRulesEditor'
import type {
  KnownHostEntry,
  QuickCommand,
  UpdateCheckResult,
  UpdateProgressEvent
} from '@/types'

const FONT_SIZES = [11, 12, 13, 14, 15, 16, 18, 20]
const FONTS = [
  'JetBrains Mono',
  'Cascadia Code',
  'SF Mono',
  'Consolas',
  'Courier New',
  'Menlo',
  'Microsoft YaHei Mono'
]
const FG_COLORS: [string, string][] = [
  ['#e6edf3', '浅灰白'],
  ['#ffffff', '纯白'],
  ['#c9d1d9', '浅灰'],
  ['#9aa1b5', '灰'],
  ['#8b949e', '中灰'],
  ['#6b7280', '深灰'],
  ['#e0af68', '琥珀'],
  ['#f0c674', '暖黄'],
  ['#9ece6a', '草绿'],
  ['#5ce8a0', '薄荷'],
  ['#5fd7e8', '青'],
  ['#6eb0ff', '天蓝'],
  ['#3b82f6', '品牌蓝'],
  ['#c9a0ff', '薰衣草'],
  ['#ff6b7a', '珊瑚红'],
  ['#f7768e', '粉'],
  ['#2c2c2c', '深色文字']
]
const CURSOR_COLORS: [string, string][] = [
  ['#3b82f6', '品牌蓝'],
  ['#6eb0ff', '天蓝'],
  ['#5fd7e8', '青'],
  ['#5ce8a0', '薄荷'],
  ['#9ece6a', '草绿'],
  ['#f0c674', '暖黄'],
  ['#e0af68', '琥珀'],
  ['#c9a0ff', '薰衣草'],
  ['#f7768e', '粉'],
  ['#ff6b7a', '珊瑚红'],
  ['#e6edf3', '浅灰白'],
  ['#8b949e', '中灰']
]

type TabKey = 'appearance' | 'terminal' | 'transfer' | 'quickCommands' | 'security' | 'about'

type UpdateBusy = 'checking' | 'downloading' | 'installing' | null

const TAB_KEYS: TabKey[] = ['appearance', 'terminal', 'transfer', 'quickCommands', 'security', 'about']

export function SettingsModal() {
  const open = useAppStore((s) => s.settingsOpen)
  const setOpen = useAppStore((s) => s.setSettingsOpen)
  const initialTab = useAppStore((s) => s.settingsInitialTab)
  const settings = useSettingsStore()
  const resetServers = useServerStore((s) => s.resetAll)
  const [tab, setTab] = useState<TabKey>('appearance')
  const [qcDraft, setQcDraft] = useState<QuickCommand | null>(null)
  const [hosts, setHosts] = useState<KnownHostEntry[]>([])
  const [appInfo, setAppInfo] = useState<{ version: string; dataDir: string } | null>(null)
  const [effective, setEffective] = useState<'dark' | 'light'>('dark')
  const [favPath, setFavPath] = useState('')
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null)
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null)
  const [updateBusy, setUpdateBusy] = useState<UpdateBusy>(null)
  const [updateReady, setUpdateReady] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)

  useEffect(() => {
    return api.onUpdateProgress((event) => {
      setUpdateProgress(event)
      if (event.stage === 'error') {
        setUpdateBusy(null)
        setUpdateReady(false)
        setUpdateError(event.message || '更新失败，请稍后重试')
      } else if (event.stage === 'downloading' || event.stage === 'verifying') {
        setUpdateBusy('downloading')
        setUpdateReady(false)
        setUpdateError(null)
      } else if (event.stage === 'ready') {
        setUpdateBusy(null)
        setUpdateReady(true)
        setUpdateError(null)
      } else if (event.stage === 'installing') {
        setUpdateBusy('installing')
        setUpdateError(null)
      }
    })
  }, [])

  const checkForUpdates = async () => {
    setUpdateBusy('checking')
    setUpdateError(null)
    setUpdateProgress(null)
    setUpdateReady(false)
    try {
      const result = await api.checkUpdate()
      setUpdateInfo(result)
      if (!result.hasUpdate) toast.success('当前已是最新版本', result.currentVersion)
    } catch (err) {
      const message = cleanIpcErrorMessage(err)
      setUpdateError(
        /超时|连接|网络|GitHub|请求受限/i.test(message) ? friendlyNetError(message) : message
      )
    } finally {
      setUpdateBusy(null)
    }
  }

  const downloadUpdate = async () => {
    if (updateBusy || !updateInfo?.canInstall) return
    setUpdateBusy('downloading')
    setUpdateReady(false)
    setUpdateError(null)
    setUpdateProgress({ stage: 'downloading', percent: 0, message: '正在准备下载…' })
    try {
      const result = await api.downloadUpdate()
      setUpdateReady(true)
      setUpdateProgress({
        stage: 'ready',
        percent: 100,
        transferred: updateInfo.downloadSize,
        total: updateInfo.downloadSize,
        message: `已下载 ${result.fileName}，SHA-256 校验通过`
      })
    } catch (err) {
      setUpdateError(cleanIpcErrorMessage(err))
    } finally {
      setUpdateBusy(null)
    }
  }

  const installUpdate = async () => {
    if (updateBusy || !updateReady || !updateInfo) return
    const ok = await askConfirm({
      title: `安装 Shelflux ${updateInfo.latestVersion}`,
      message: '将启动 Windows 安装程序。请完成安装向导后重新打开 Shelflux。',
      confirmText: '启动安装',
      danger: false
    })
    if (!ok) return
    setUpdateBusy('installing')
    setUpdateError(null)
    try {
      await api.installUpdate()
      toast.success('已启动安装程序', '完成安装向导后请重新打开 Shelflux')
    } catch (err) {
      setUpdateError(cleanIpcErrorMessage(err))
    } finally {
      setUpdateBusy(null)
    }
  }

  const openReleasePage = async () => {
    if (!updateInfo?.releaseUrl) return
    try {
      await api.openUpdateRelease(updateInfo.releaseUrl)
    } catch (err) {
      toast.error('打开更新页面失败', cleanIpcErrorMessage(err))
    }
  }

  useEffect(() => {
    if (!open) return
    if (initialTab && TAB_KEYS.includes(initialTab as TabKey)) setTab(initialTab as TabKey)
  }, [open, initialTab])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || hasOpenDialog()) return
      e.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, setOpen])

  const addFav = () => {
    const v = favPath.trim()
    if (!v) {
      toast.warn('请输入文件夹路径')
      return
    }
    const before = useSettingsStore.getState().favoriteFolders || []
    useSettingsStore.getState().addFavoriteFolder(v)
    const after = useSettingsStore.getState().favoriteFolders || []
    if (after.includes(v) && after.length > before.length) {
      toast.success('已添加常用文件夹', v)
      setFavPath('')
    } else if (after.includes(v)) {
      toast.warn('该路径已在列表中')
      setFavPath('')
    } else {
      toast.error('添加失败')
    }
  }

  useEffect(() => {
    if (!open) return
    setEffective(resolveThemeId(settings.theme) === 'sand' ? 'light' : 'dark')
    applyTheme(settings.theme)
    api.getAppInfo().then(setAppInfo).catch(() => {})
  }, [open, settings.theme])

  useEffect(() => {
    if (open && tab === 'security') {
      api.knownHostsList().then((list) => setHosts(list as KnownHostEntry[])).catch(() => setHosts([]))
    }
  }, [open, tab])

  useEffect(() => {
    if (settings.theme !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const fn = () => {
      const v = mq.matches ? 'light' : 'dark'
      setEffective(v)
      applyTheme('system')
    }
    mq.addEventListener('change', fn)
    return () => mq.removeEventListener('change', fn)
  }, [settings.theme])

  if (!open) return null

  return (
    <div className="modal-overlay" onClick={() => setOpen(false)}>
      <div
        className="modal"
        style={{ width: 700, height: 'min(620px, 88vh)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">设置</div>
        <div style={{ display: 'flex', borderBottom: '1px solid var(--line)' }}>
          {(
            [
              ['appearance', '外观'],
              ['terminal', '终端'],
              ['transfer', '文件传输'],
              ['quickCommands', '快捷命令'],
              ['security', '安全'],
              ['about', '关于']
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              className="btn ghost"
              style={{
                borderRadius: 0,
                borderBottom: tab === k ? '2px solid var(--accent)' : '2px solid transparent',
                color: tab === k ? 'var(--text)' : 'var(--text-2)'
              }}
              onClick={() => setTab(k)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="modal-body" style={{ flex: 1 }}>
          {tab === 'appearance' && (
            <div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12, marginBottom: 16 }}>
                {THEME_LIST.map((t) => (
                  <button
                    key={t.id}
                    className={`btn ${settings.theme === t.id ? 'primary' : ''}`}
                    style={{ flexDirection: 'column', height: 96, gap: 8, padding: 10 }}
                    onClick={() => {
                      settings.update({ theme: t.id })
                      applyTheme(t.id)
                      setEffective(resolveThemeId(t.id) === 'sand' ? 'light' : 'dark')
                    }}
                  >
                    <div
                      style={{
                        width: '86%',
                        height: 44,
                        borderRadius: 8,
                        background: t.bg,
                        border: '1px solid var(--line-strong)',
                        color: t.fg,
                        fontSize: 'var(--fs-sm)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                        boxShadow: `inset 0 0 0 1px ${t.accent}22`
                      }}
                    >
                      <span style={{ width: 10, height: 10, borderRadius: 99, background: t.accent }} />
                      Aa
                    </div>
                    {t.name}
                  </button>
                ))}
              </div>
              <p style={{ color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>
                当前生效：{resolveThemeId(settings.theme)}
                {settings.theme === 'system' ? '（跟随系统）' : ''}
              </p>
            </div>
          )}

          {tab === 'terminal' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>字体大小</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {FONT_SIZES.map((n) => (
                    <button
                      key={n}
                      className={`btn sm ${settings.terminal.fontSize === n ? 'primary' : ''}`}
                      onClick={() => settings.updateTerminal({ fontSize: n })}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>字体</div>
                <select
                  style={{ width: '100%' }}
                  value={settings.terminal.fontFamily.split(',')[0].replace(/"/g, '').trim()}
                  onChange={(e) =>
                    settings.updateTerminal({
                      fontFamily: `"${e.target.value}", "Cascadia Code", "SF Mono", Consolas, "Microsoft YaHei Mono", monospace`
                    })
                  }
                >
                  {FONTS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>
              <ColorRow
                label="文字颜色"
                colors={FG_COLORS}
                value={settings.terminal.foreground}
                onChange={(c) => settings.updateTerminal({ foreground: c })}
              />
              <ColorRow
                label="光标颜色"
                colors={CURSOR_COLORS}
                value={settings.terminal.cursorColor}
                onChange={(c) => settings.updateTerminal({ cursorColor: c })}
              />
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={settings.terminal.cursorBlink}
                  onChange={(e) => settings.updateTerminal({ cursorBlink: e.target.checked })}
                />
                光标闪烁
              </label>
              <div>
                <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>光标样式</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {(
                    [
                      ['block', '█', '块'],
                      ['underline', '＿', '下划线'],
                      ['bar', '│', '条']
                    ] as const
                  ).map(([k, glyph, label]) => (
                    <button
                      key={k}
                      className={`btn sm ${settings.terminal.cursorStyle === k ? 'primary' : ''}`}
                      title={`${label}光标`}
                      onClick={() => settings.updateTerminal({ cursorStyle: k })}
                    >
                      <span style={{ fontFamily: 'var(--font-mono)' }}>{glyph}</span> {label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>配色方案</div>
                <select
                  style={{ width: '100%' }}
                  value={settings.terminal.colorScheme || ''}
                  onChange={(e) => settings.updateTerminal({ colorScheme: e.target.value || undefined })}
                >
                  <option value="">跟随主题（默认）</option>
                  {TERM_SCHEMES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)', marginTop: 6 }}>
                  终端 16 色预设；单个页签可在终端工具栏「外观」中临时覆盖
                </p>
              </div>
              <HighlightRulesEditor />
              <div>
                <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>保持连接</div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 'var(--fs-md)' }}>
                  <span style={{ color: 'var(--text-2)' }}>间隔</span>
                  <input
                    type="number"
                    min={0}
                    max={3600}
                    style={{ width: 80 }}
                    value={settings.terminal.keepaliveInterval}
                    onChange={(e) =>
                      settings.updateTerminal({
                        keepaliveInterval: Math.max(0, Math.min(3600, Number(e.target.value) || 0))
                      })
                    }
                  />
                  <span style={{ color: 'var(--text-2)' }}>秒</span>
                  <span style={{ color: 'var(--text-2)', marginLeft: 8 }}>重试</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    style={{ width: 80 }}
                    value={settings.terminal.keepaliveCount}
                    onChange={(e) =>
                      settings.updateTerminal({
                        keepaliveCount: Math.max(0, Math.min(100, Number(e.target.value) || 0))
                      })
                    }
                  />
                  <span style={{ color: 'var(--text-2)' }}>次</span>
                </div>
                <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)', marginTop: 6 }}>
                  0 = 禁用；定期发送探测包保持 SSH 连接不被中间设备断开
                </p>
              </div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={settings.terminal.autoReconnect}
                  onChange={(e) => settings.updateTerminal({ autoReconnect: e.target.checked })}
                />
                断线自动重连
              </label>
              <div>
                <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>会话日志</div>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer', marginBottom: 8 }}>
                  <input
                    type="checkbox"
                    checked={settings.terminal.autoLog}
                    onChange={(e) => settings.updateTerminal({ autoLog: e.target.checked })}
                  />
                  自动记录所有会话
                </label>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span style={{ color: 'var(--text-2)', fontSize: 'var(--fs-sm)', flexShrink: 0 }}>目录</span>
                  <input
                    style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-md)' }}
                    placeholder="~/Library/Logs/Shelflux"
                    value={settings.terminal.logDirectory || ''}
                    onChange={(e) =>
                      settings.updateTerminal({ logDirectory: e.target.value || undefined })
                    }
                  />
                  <button
                    className="btn sm outline"
                    disabled={!settings.terminal.autoLog}
                    title={settings.terminal.autoLog ? '选择日志目录' : '先开启「自动记录所有会话」'}
                    onClick={async () => {
                      const dir = await api.selectDirectory()
                      if (dir) settings.updateTerminal({ logDirectory: dir })
                    }}
                  >
                    浏览…
                  </button>
                </div>
                <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)', marginTop: 6 }}>
                  留空使用默认目录 ~/Library/Logs/Shelflux；文件名含主机与时间戳
                </p>
              </div>
            </div>
          )}

          {tab === 'transfer' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={settings.transfers.confirmOverwrite}
                  onChange={(e) => settings.updateTransfers({ confirmOverwrite: e.target.checked })}
                />
                目标文件已存在时询问
              </label>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={settings.transfers.preserveTimestamps}
                  onChange={(e) => settings.updateTransfers({ preserveTimestamps: e.target.checked })}
                />
                上传后回写本地修改时间
              </label>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={!!settings.hideDotFiles}
                  onChange={(e) => settings.update({ hideDotFiles: e.target.checked })}
                />
                隐藏以「.」开头的文件和文件夹
              </label>
              <div>
                <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>并发传输数</div>
                <input
                  type="number"
                  min={1}
                  max={10}
                  style={{ width: 100 }}
                  value={settings.transfers.concurrency}
                  onChange={(e) => {
                    const v = Math.max(1, Math.min(10, Number(e.target.value) || 1))
                    settings.updateTransfers({ concurrency: v })
                  }}
                />
              </div>
              <div>
                <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>限速</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="number"
                    min={0}
                    step={64}
                    style={{ width: 100 }}
                    value={settings.transfers.speedLimitKBs}
                    onChange={(e) => {
                      const v = Math.max(0, Math.min(1_000_000, Math.round(Number(e.target.value) || 0)))
                      settings.updateTransfers({ speedLimitKBs: v })
                    }}
                  />
                  <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)' }}>KB/s</span>
                </div>
                <div style={{ marginTop: 4, fontSize: 'var(--fs-sm)', color: 'var(--text-2)' }}>0 = 不限速</div>
              </div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={!!settings.transfers.notifyOnComplete}
                  onChange={(e) => settings.updateTransfers({ notifyOnComplete: e.target.checked })}
                />
                传输完成时发送系统通知
              </label>
              <label
                style={{
                  display: 'flex',
                  gap: 8,
                  alignItems: 'center',
                  cursor: settings.transfers.notifyOnComplete ? 'pointer' : 'not-allowed',
                  opacity: settings.transfers.notifyOnComplete ? 1 : 0.45
                }}
              >
                <input
                  type="checkbox"
                  disabled={!settings.transfers.notifyOnComplete}
                  checked={!!settings.transfers.notifySound}
                  onChange={(e) => settings.updateTransfers({ notifySound: e.target.checked })}
                />
                通知时播放提示音
              </label>
              <div>
                <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>常用文件夹（本地面板快捷栏）</div>
                <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)', marginBottom: 8 }}>
                  显示在本地文件列表上方；主目录 / 桌面 / 文稿 / 下载 会自动出现，此处可追加自定义路径。
                </p>
                <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                  <input
                    placeholder="/Users/me/Projects"
                    style={{ flex: 1 }}
                    value={favPath}
                    onChange={(e) => setFavPath(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addFav()
                      }
                    }}
                  />
                  <button className="btn sm" onClick={addFav}>
                    添加
                  </button>
                </div>
                {(settings.favoriteFolders || []).length === 0 ? (
                  <div style={{ color: 'var(--text-3)', fontSize: 'var(--fs-sm)' }}>暂无自定义路径</div>
                ) : (
                  (settings.favoriteFolders || []).map((p) => (
                    <div
                      key={p}
                      style={{
                        display: 'flex',
                        gap: 8,
                        alignItems: 'center',
                        padding: '4px 0',
                        fontSize: 'var(--fs-sm)'
                      }}
                    >
                      <span style={{ flex: 1, wordBreak: 'break-all', fontFamily: 'var(--font-mono)' }}>{p}</span>
                      <button
                        className="btn sm"
                        onClick={() => {
                          useSettingsStore.getState().removeFavoriteFolder(p)
                          toast.success('已删除')
                        }}
                      >
                        删除
                      </button>
                    </div>
                  ))
                )}
              </div>
              <div>
                <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>默认打开应用</div>
                {Object.keys(settings.defaultApps).length === 0 ? (
                  <div style={{ color: 'var(--text-3)', fontSize: 'var(--fs-sm)' }}>暂无配置</div>
                ) : (
                  Object.entries(settings.defaultApps).map(([ext, path]) => (
                    <div key={ext} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0' }}>
                      <span className="badge ssh">{ext}</span>
                      <span style={{ flex: 1, fontSize: 'var(--fs-sm)', wordBreak: 'break-all' }}>{path}</span>
                      <button className="btn sm" onClick={() => settings.removeDefaultApp(ext)}>
                        删除
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === 'quickCommands' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <button
                  className="btn sm primary"
                  onClick={() => setQcDraft(newQuickCommand())}
                >
                  + 新建命令
                </button>
              </div>
              {qcDraft && (
                <div className="qc-editor in-card">
                  <QuickCommandEditor
                    initial={qcDraft}
                    onCancel={() => setQcDraft(null)}
                    onSave={(cmd) => {
                      const list = useSettingsStore.getState().quickCommands || []
                      useSettingsStore.getState().update({ quickCommands: upsertQuickCommand(list, cmd) })
                      setQcDraft(null)
                      toast.success('已保存快捷命令', cmd.name)
                    }}
                  />
                </div>
              )}
              {(settings.quickCommands || []).length === 0 && !qcDraft ? (
                <QuickCommandsEmpty
                  onCreate={() => setQcDraft(newQuickCommand())}
                  buttonLabel="新建第一条"
                  hint="在终端里按 ⌘K 快速发送"
                />
              ) : (
                <div className="qc-list" style={{ padding: 0, maxHeight: 260 }}>
                  {(settings.quickCommands || []).map((cmd) => (
                    <QuickCommandRow
                      key={cmd.id}
                      cmd={cmd}
                      selected={qcDraft?.id === cmd.id}
                      onSelect={() => setQcDraft(cmd)}
                      onEdit={() => setQcDraft(cmd)}
                      onDelete={() => {
                        void confirmDeleteQuickCommand(cmd, (id) => {
                          const list = useSettingsStore.getState().quickCommands || []
                          useSettingsStore.getState().update({ quickCommands: removeQuickCommand(list, id) })
                          setQcDraft((d) => (d?.id === id ? null : d))
                        })
                      }}
                    />
                  ))}
                </div>
              )}
              <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)' }}>
                与 ⌘K 面板数据同源，任一处修改即时同步
              </p>
            </div>
          )}

          {tab === 'security' && (
            <div>
              <p style={{ color: 'var(--text-2)', fontSize: 'var(--fs-sm)', marginBottom: 12, lineHeight: 1.5 }}>
                首次连接 SSH 服务器时会先展示公钥指纹，只有你核对并确认后才会保存。记录按「地址+端口」绑定，
                同一主机切换登录账号不会重复信任；如果之后收到的指纹发生变化，连接会被直接拒绝。
                确认服务器确实更换了密钥时，请先删除对应旧记录，再重新连接并核对新指纹。
              </p>
              {hosts.length === 0 ? (
                <div style={{ color: 'var(--text-3)', textAlign: 'center', padding: 20 }}>暂无已信任主机</div>
              ) : (
                [...hosts]
                  .sort(
                    (a, b) =>
                      a.host.localeCompare(b.host) ||
                      a.port - b.port ||
                      a.keyType.localeCompare(b.keyType)
                  )
                  .map((h) => (
                    <div
                      key={`${h.host}:${h.port}:${h.keyType}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 0',
                        borderBottom: '1px solid var(--line)',
                        fontSize: 'var(--fs-sm)'
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div>
                          {h.host}:{h.port}{' '}
                          <span style={{ color: 'var(--text-3)' }}>{h.keyType}</span>
                        </div>
                        <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-3)', wordBreak: 'break-all' }}>
                          {h.fingerprint}
                        </div>
                        <div style={{ color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>
                          首次信任 {new Date(h.addedAt * 1000).toLocaleString()}
                        </div>
                      </div>
                      <button
                        className="btn sm"
                        onClick={async () => {
                          await api.copyToClipboard(h.fingerprint)
                          toast.success('已复制指纹')
                        }}
                      >
                        复制
                      </button>
                      <button
                        className="btn sm danger"
                        onClick={async () => {
                          await api.knownHostsRemove(h.host, h.port, h.keyType)
                          setHosts((list) =>
                            list.filter(
                              (x) =>
                                !(
                                  x.host === h.host &&
                                  x.port === h.port &&
                                  x.keyType === h.keyType
                                )
                            )
                          )
                          toast.success('已删除')
                        }}
                      >
                        删除
                      </button>
                    </div>
                  ))
              )}
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button className="btn sm" onClick={() => api.knownHostsList().then((l) => setHosts(l as KnownHostEntry[]))}>
                  刷新
                </button>
                <button
                  className="btn sm danger"
                  disabled={!hosts.length}
                  onClick={async () => {
                    const ok = await askConfirm({
                      title: '清空全部',
                      message: '确定清空所有已信任主机密钥？',
                      confirmText: '清空',
                      danger: true
                    })
                    if (!ok) return
                    await api.knownHostsClear()
                    setHosts([])
                    toast.success('已清空')
                  }}
                >
                  清空全部
                </button>
              </div>
            </div>
          )}

          {tab === 'about' && (
            <div style={{ textAlign: 'center', paddingTop: 12 }}>
              <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 700, marginBottom: 6 }}>Shelflux</div>
              <div style={{ color: 'var(--text-2)', marginBottom: 20 }}>
                轻量化、跨平台的多协议连接管理工具
              </div>
              <div style={{ display: 'inline-block', textAlign: 'left', color: 'var(--text-2)', fontSize: 'var(--fs-sm)', lineHeight: 1.8 }}>
                <div>应用版本：{appInfo?.version || '—'}</div>
                <div>数据目录：{appInfo?.dataDir || '—'}</div>
              </div>

              <div
                className="in-card"
                style={{
                  marginTop: 18,
                  padding: '14px 16px',
                  textAlign: 'left',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 650 }}>应用更新</div>
                    <div style={{ color: 'var(--text-2)', fontSize: 'var(--fs-sm)', marginTop: 2 }}>
                      {updateInfo?.hasUpdate
                        ? `发现新版本 ${updateInfo.latestVersion}`
                        : updateInfo
                          ? `当前版本 ${updateInfo.currentVersion} 已是最新`
                          : '从 GitHub 正式发布检查新版本（Windows 可应用内安装，macOS 前往发布页下载）'}
                    </div>
                  </div>
                  <button
                    className="btn sm"
                    disabled={updateBusy !== null}
                    onClick={() => void checkForUpdates()}
                  >
                    {updateBusy === 'checking' ? '正在检查…' : '检查更新'}
                  </button>
                </div>

                {updateError && (
                  <div
                    role="alert"
                    style={{
                      color: 'var(--coral)',
                      fontSize: 'var(--fs-sm)',
                      lineHeight: 1.55,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word'
                    }}
                  >
                    {updateError}
                  </div>
                )}

                {updateInfo?.hasUpdate && (
                  <>
                    <div style={{ color: 'var(--text-2)', fontSize: 'var(--fs-sm)', lineHeight: 1.6 }}>
                      最新版本：{updateInfo.latestVersion}
                      {updateInfo.downloadSize ? ` · 安装包 ${formatBytes(updateInfo.downloadSize)}` : ''}
                      {updateInfo.publishedAt
                        ? ` · 发布于 ${new Date(updateInfo.publishedAt).toLocaleDateString()}`
                        : ''}
                    </div>
                    {updateInfo.releaseName && (
                      <div style={{ fontSize: 'var(--fs-md)', fontWeight: 600 }}>{updateInfo.releaseName}</div>
                    )}
                    {updateInfo.releaseNotes && (
                      <div
                        style={{
                          color: 'var(--text-2)',
                          fontSize: 'var(--fs-sm)',
                          lineHeight: 1.55,
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          maxHeight: 108,
                          overflow: 'auto',
                          padding: '8px 10px',
                          borderRadius: 8,
                          background: 'var(--surface-2)'
                        }}
                      >
                        {updateInfo.releaseNotes}
                      </div>
                    )}
                    {updateInfo.message && (
                      <div style={{ color: 'var(--amber)', fontSize: 'var(--fs-sm)', lineHeight: 1.55 }}>
                        {updateInfo.message}
                      </div>
                    )}
                  </>
                )}

                {updateProgress && updateProgress.stage !== 'idle' && updateProgress.stage !== 'error' && (
                  <div aria-live="polite" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 'var(--fs-sm)' }}>
                      <span style={{ color: 'var(--text-2)', minWidth: 0 }}>
                        {updateProgress.message ||
                          (updateProgress.stage === 'ready'
                            ? '更新已准备完成'
                            : updateProgress.stage === 'installing'
                              ? '正在启动安装程序…'
                              : '正在下载更新…')}
                      </span>
                      {(updateProgress.stage === 'downloading' || updateProgress.stage === 'verifying') && (
                        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-2)' }}>
                          {updateProgress.total
                            ? `${formatBytes(updateProgress.transferred || 0)} / ${formatBytes(updateProgress.total)}`
                            : `${Math.round(updateProgress.percent)}%`}
                        </span>
                      )}
                    </div>
                    <div
                      className={`progress-bar${updateProgress.stage === 'ready' ? ' success' : ''}`}
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(updateProgress.percent)}
                    >
                      <div
                        style={{
                          width: `${updateBusy ? Math.max(6, Math.min(100, updateProgress.percent)) : Math.min(100, updateProgress.percent)}%`
                        }}
                      />
                    </div>
                  </div>
                )}

                {updateInfo?.hasUpdate && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {updateInfo.canInstall && !updateReady && (
                      <button
                        className="btn sm primary"
                        disabled={updateBusy !== null}
                        onClick={() => void downloadUpdate()}
                      >
                        {updateBusy === 'downloading' ? '正在下载…' : '下载更新'}
                      </button>
                    )}
                    {updateReady && updateInfo.canInstall && (
                      <button
                        className="btn sm primary"
                        disabled={updateBusy !== null}
                        onClick={() => void installUpdate()}
                      >
                        {updateBusy === 'installing' ? '正在启动…' : '立即安装'}
                      </button>
                    )}
                    {updateInfo.releaseUrl && (
                      <button
                        className="btn sm ghost"
                        disabled={updateBusy === 'installing'}
                        onClick={() => void openReleasePage()}
                      >
                        {updateInfo.canInstall && !updateReady ? '查看发布说明' : '打开发布页'}
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div style={{ marginTop: 14, display: 'flex', gap: 8, justifyContent: 'center' }}>
                <button
                  className="btn sm"
                  onClick={async () => {
                    try {
                      const text = await api.readRecentLogs(500)
                      await api.copyToClipboard(text || '(日志为空)')
                      toast.success('最近 500 行日志已复制')
                    } catch (err) {
                      toast.error('复制日志失败', err instanceof Error ? err.message : String(err))
                    }
                  }}
                >
                  复制最近日志
                </button>
                <button
                  className="btn sm ghost"
                  onClick={() => {
                    void api.openAppLogDir().catch(() => toast.error('打开日志目录失败'))
                  }}
                >
                  打开日志目录
                </button>
              </div>
              <div style={{ marginTop: 20, color: 'var(--text-3)', fontSize: 'var(--fs-sm)', lineHeight: 1.6 }}>
                支持 SSH / SFTP / Telnet / Rlogin 协议
                <br />
                应用数据与凭据存储在本地，更新包仅从 GitHub 官方仓库获取并校验 SHA-256
                <br />
                由 Electron + React + Node.js 构建
              </div>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button
            className="btn danger"
            onClick={async () => {
              const ok = await askConfirm({
                title: '重置全部',
                message: '将清空所有服务器、分组与设置。确定继续？',
                confirmText: '重置',
                danger: true
              })
              if (!ok) return
              try {
                await resetServers()
                settings.resetAll()
                toast.success('已重置')
                setOpen(false)
              } catch (err) {
                toast.error('重置失败', err instanceof Error ? err.message : String(err))
              }
            }}
          >
            重置全部
          </button>
          <div className="spacer" />
          <button className="btn primary" onClick={() => setOpen(false)}>
            完成
          </button>
        </div>
      </div>
    </div>
  )
}

function ColorRow({
  label,
  colors,
  value,
  onChange
}: {
  label: string
  colors: [string, string][]
  value: string
  onChange: (c: string) => void
}) {
  return (
    <div>
      <div style={{ marginBottom: 6, color: 'var(--text-2)', fontSize: 'var(--fs-sm)' }}>
        {label}
        <span style={{ marginLeft: 8, color: 'var(--text-2)', fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-sm)' }}>
          {value || '跟随主题'}
        </span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        {colors.map(([c, name]) => (
          <button
            key={c}
            title={`${name} ${c}`}
            onClick={() => onChange(c)}
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              background: c,
              border: value?.toLowerCase() === c.toLowerCase() ? '2px solid var(--accent)' : '1px solid var(--line-strong)',
              boxShadow: value?.toLowerCase() === c.toLowerCase() ? '0 0 0 2px var(--accent-soft)' : undefined
            }}
          />
        ))}
        <label
          title="自定义颜色"
          style={{
            width: 28,
            height: 28,
            borderRadius: 8,
            border: '1px dashed var(--line-strong)',
            display: 'grid',
            placeItems: 'center',
            cursor: 'pointer',
            color: 'var(--text-3)',
            fontSize: 'var(--fs-lg)',
            overflow: 'hidden'
          }}
        >
          +
          <input
            type="color"
            value={/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? value : '#ffffff'}
            onChange={(e) => onChange(e.target.value)}
            style={{ width: 0, height: 0, opacity: 0, position: 'absolute' }}
          />
        </label>
      </div>
    </div>
  )
}
