import { useEffect } from 'react'
import { Sidebar } from '@/components/Sidebar'
import { TabBar } from '@/components/TabBar'
import { ServerForm } from '@/components/ServerForm'
import { ServerPicker } from '@/components/ServerPicker'
import { TerminalView } from '@/components/TerminalView'
import { SftpView } from '@/components/SftpView'
import { SettingsModal } from '@/components/SettingsModal'
import { QuickCommandPalette } from '@/components/QuickCommandPalette'
import { QcIcons } from '@/components/QuickCommands'
import { TunnelManager, startTunnel } from '@/components/TunnelManager'
import { ToastStack } from '@/components/ToastStack'
import { DialogHost } from '@/components/DialogHost'
import { ContextMenuHost } from '@/components/ContextMenuHost'
import { TransferQueue } from '@/components/TransferQueue'
import { LogoMark } from '@/components/LogoMark'
import { useTabStore } from '@/stores/tab-store'
import { useAppStore, useForwardStore } from '@/stores/ui-store'
import { useSettingsStore, applyTheme } from '@/stores/settings-store'
import {
  migrateLegacyServerCredentials,
  migrateServerAuthModes,
  useServerStore
} from '@/stores/server-store'
import { hasOpenDialog, useDialogStore } from '@/stores/dialog-store'
import { resolveCloseIntent, visibleOverlayOpen } from '@/lib/hotkey-guards'
import { requestClosePaneOrTab } from '@/lib/pane-close'
import { paneCount } from '@/lib/pane-tree'
import { useContextMenuStore } from '@/stores/context-menu-store'
import { toast } from '@/stores/toast-store'
import { api, on } from '@/lib/ipc'
import { useTransferGlobals } from '@/hooks/useTransferGlobals'

export default function App() {
  useTransferGlobals()
  const { tabs, activeId, closeActive, nextTab, prevTab } = useTabStore()
  const { setServerPickerOpen, openServerForm, setSettingsOpen, setForwardOpen, setQuickCommandsOpen, settingsOpen, serverPickerOpen, serverFormOpen, forwardOpen } =
    useAppStore()
  const theme = useSettingsStore((s) => s.theme)
  const keepaliveInterval = useSettingsStore((s) => s.terminal.keepaliveInterval)
  const keepaliveCount = useSettingsStore((s) => s.terminal.keepaliveCount)

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  // 旧版本把密码/私钥写在 localStorage；启动时先迁入主进程加密库。
  // 迁移失败时保留旧数据并明确提示用户，绝不静默丢弃。
  useEffect(() => {
    let active = true
    void migrateLegacyServerCredentials().then(async (result) => {
      if (!active) return
      if (!result.ok) {
        toast.error(
          '旧凭据迁移失败',
          result.message || '系统安全存储不可用。请启用钥匙串/凭据保护后重新启动 Shelflux。'
        )
        return
      }
      await migrateServerAuthModes()
    })
    return () => {
      active = false
    }
  }, [])

  // Keepalive 设置同步到主进程 ssh-pool（启动时 + 每次变更）
  useEffect(() => {
    api.setConnectionSettings({ keepaliveInterval, keepaliveCount }).catch(() => {})
  }, [keepaliveInterval, keepaliveCount])

  // SSH 隧道：全局订阅运行状态（页签徽标 / 侧边栏计数在面板未打开时也要更新）
  useEffect(() => {
    const off = on('forward-status', (...args: unknown[]) => {
      useForwardStore.getState().applyStatus(args[0] as import('@/types').ForwardRuntime)
    })
    return () => off()
  }, [])

  // 主机密钥由主进程签发一次性挑战；渲染层只能确认 challengeId，不能伪造主机/指纹。
  useEffect(() => {
    return api.onHostKeyChallenge((challenge) => {
      useDialogStore.getState().enqueueHostKeyChallenge(challenge)
    })
  }, [])

  // SSH 隧道：应用启动后自动拉起标记了 autoStart 的规则；服务器被删除时清理残留运行态。
  const servers = useServerStore((s) => s.servers)
  useEffect(() => {
    if (!servers.length) return
    let cancelled = false
    void (async () => {
      try {
        await api.forwardGc(servers.map((s) => s.id))
      } catch {
        /* main process may not support gc yet */
      }
      const { rules } = useForwardStore.getState()
      for (const rule of rules.filter((r) => r.autoStart)) {
        if (cancelled) return
        const cur = useForwardStore.getState().runtimes[rule.id]
        if (cur && (cur.state === 'running' || cur.state === 'starting' || cur.state === 'reconnecting')) continue
        const server = servers.find((s) => s.id === rule.serverId)
        if (!server) continue
        try {
          await startTunnel(rule, server)
        } catch {
          /* status already reflected in store; user can retry manually */
        }
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Global context menu policy
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('.allow-contextmenu')) return
      if (t.closest('.context-menu')) return
      e.preventDefault()
      if (t.closest('.xterm')) return
      const editable =
        (t.tagName === 'INPUT' &&
          !['checkbox', 'radio', 'button', 'submit'].includes((t as HTMLInputElement).type)) ||
        t.tagName === 'TEXTAREA' ||
        t.isContentEditable
      if (editable) {
        useContextMenuStore.getState().show(e.clientX, e.clientY, [
          { label: '撤销', action: () => document.execCommand('undo') },
          { label: '重做', action: () => document.execCommand('redo') },
          { divider: true },
          { label: '剪切', action: () => document.execCommand('cut') },
          { label: '复制', action: () => document.execCommand('copy') },
          {
            label: '粘贴',
            action: async () => {
              try {
                const text = await api.readFromClipboard()
                if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') {
                  const el = t as HTMLInputElement | HTMLTextAreaElement
                  const start = el.selectionStart ?? el.value.length
                  const end = el.selectionEnd ?? el.value.length
                  el.setRangeText(text, start, end, 'end')
                  el.dispatchEvent(new Event('input', { bubbles: true }))
                } else {
                  document.execCommand('insertText', false, text)
                }
              } catch {
                document.execCommand('paste')
              }
            }
          },
          { divider: true },
          { label: '全选', action: () => (t as HTMLInputElement).select?.() }
        ])
      }
    }
    document.addEventListener('contextmenu', handler)
    return () => document.removeEventListener('contextmenu', handler)
  }, [])

  // 模态框焦点陷阱：Tab / Shift+Tab 不逃逸到背景
  useEffect(() => {
    const trap = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || hasOpenDialog()) return
      const modals = [...document.querySelectorAll<HTMLElement>('.modal')].filter(
        (el) => el.offsetParent !== null
      )
      if (!modals.length) return
      const modal = modals[modals.length - 1]
      const nodes = [
        ...modal.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ].filter((el) => el.offsetParent !== null)
      if (!nodes.length) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      const active = document.activeElement as HTMLElement | null
      if (e.shiftKey) {
        if (!active || active === first || !modal.contains(active)) {
          e.preventDefault()
          last.focus()
        }
      } else if (!active || active === last || !modal.contains(active)) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', trap, true)
    return () => window.removeEventListener('keydown', trap, true)
  }, [])

  // Global shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const t = e.target as HTMLElement
      const inField =
        t &&
        (t.tagName === 'INPUT' ||
          t.tagName === 'TEXTAREA' ||
          t.isContentEditable)

      if (mod && !e.shiftKey && (e.key === 'n' || e.key === 'N' || e.key === 't' || e.key === 'T')) {
        e.preventDefault()
        setServerPickerOpen(true)
        return
      }
      if (mod && e.shiftKey && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault()
        openServerForm()
        return
      }
      if (mod && (e.key === 'w' || e.key === 'W')) {
        // #87：弹窗/浮层在场时 ⌘W 什么都不关（防止绕过 #53 的关闭确认）；
        // 终端页签统一走 pane-aware 入口（关聚焦 pane / 最后 pane 确认），非终端维持既有直关
        const st = useTabStore.getState()
        const at = st.tabs.find((t) => t.id === st.activeId) ?? null
        const intent = resolveCloseIntent(
          at?.kind ?? 'sftp',
          at?.panes ? paneCount(at.panes) : 1,
          {
            dialogOpen: hasOpenDialog(),
            overlayOpen: visibleOverlayOpen(),
            editableTarget: inField
          }
        )
        if (intent === 'ignore') return
        e.preventDefault()
        if (intent === 'close-tab') {
          closeActive()
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
          return
        }
        if (at) void requestClosePaneOrTab(at.id)
        return
      }
      if (mod && e.key === ',') {
        e.preventDefault()
        setSettingsOpen(true)
        return
      }
      if (mod && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
        // ⌘K / Ctrl+K：快捷命令面板开关（终端内的 k 键已由 xterm 自定义处理器放行冒泡）
        e.preventDefault()
        const cur = useAppStore.getState().quickCommandsOpen
        setQuickCommandsOpen(!cur)
        return
      }
      if (mod && e.shiftKey && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault()
        setForwardOpen(true)
        return
      }
      if (mod && e.key === 'Tab') {
        e.preventDefault()
        if (e.shiftKey) prevTab()
        else nextTab()
        return
      }
      // Escape closes dialogs handled in components
      void hasOpenDialog
      void settingsOpen
      void serverPickerOpen
      void serverFormOpen
      void forwardOpen
      void toast
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [setServerPickerOpen, openServerForm, closeActive, setSettingsOpen, setForwardOpen, setQuickCommandsOpen, nextTab, prevTab])

  return (
    <div className="app-root">
      <QcIcons />
      <Sidebar />
      <div className="content">
        <TabBar />
        <div className="main-area">
          {tabs.length === 0 ? (
            <div className="empty-state">
              <div className="empty-logo">
                <LogoMark size={64} radius={18} />
              </div>
              <h2>Shelflux</h2>
              <p>从左侧选择服务器，或新建一条连接配置开始工作</p>
              <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
                <button className="btn primary" onClick={() => openServerForm()}>
                  新建服务器
                </button>
                <button
                  className="btn outline"
                  onClick={async () => {
                    try {
                      const state = useServerStore.getState()
                      const imported = await api.serversImport(
                        state.groups.map((g) => g.id),
                        state.servers.map((s) => s.id)
                      )
                      if (imported.cancelled) return
                      const result = state.mergeImport({
                        groups: imported.groups,
                        servers: imported.servers
                      })
                      toast.success('导入完成', `分组 ${result.groups}，服务器 ${result.servers}`)
                    } catch (err) {
                      toast.error('导入失败', err instanceof Error ? err.message : String(err))
                    }
                  }}
                >
                  导入配置
                </button>
              </div>
              <p style={{ marginTop: 18, fontSize: 'var(--fs-sm)', color: 'var(--text-3)' }}>
                支持 SSH · SFTP · Telnet · Rlogin
              </p>
            </div>
          ) : (
            tabs.map((t) => (
              <div key={t.id} className={`tab-view ${activeId === t.id ? '' : 'hidden'}`}>
                {t.kind === 'sftp' ? (
                  <SftpView tab={t} hidden={activeId !== t.id} />
                ) : (
                  <TerminalView tab={t} hidden={activeId !== t.id} />
                )}
              </div>
            ))
          )}
        </div>
        {/* 全局传输中心：任何页签下可见，关闭全部 SFTP 页签也不丢失队列入口 */}
        <TransferQueue />
      </div>

      <ServerForm />
      <ServerPicker />
      <SettingsModal />
      <QuickCommandPalette />
      <TunnelManager />
      <DialogHost />
      <ContextMenuHost />
      <ToastStack />
    </div>
  )
}
