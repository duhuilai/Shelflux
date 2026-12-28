import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal, type IDecoration } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { api, on, hasSSHAgent } from '@/lib/ipc'
import { friendlyNetError } from '@/lib/errors'
import { buildTermTheme, TERM_SCHEMES } from '@/lib/term-theme'
import { buildSearchRegex, countBufferMatches, serializeScrollback } from '@/lib/term-search'
import { ReconnectController, RECONNECT_MAX_ATTEMPTS } from '@/lib/reconnect'
import { useSettingsStore, resolveThemeId } from '@/stores/settings-store'
import { toast, truncate } from '@/stores/toast-store'
import { useTabStore } from '@/stores/tab-store'
import { useServerStore, resolveJumpServer } from '@/stores/server-store'
import {
  useTerminalSessionStore,
  broadcastWrite,
  sessionKey
} from '@/stores/terminal-session-store'
import { showContextMenu } from '@/stores/context-menu-store'
import {
  HIGHLIGHT_COLORS,
  compileHighlightRules,
  matchHighlightRule,
  type CompiledHighlightRule
} from '@/lib/highlight-rules'
import type { PaneLeaf, Tab } from '@/types'
import {
  shouldShowReconnect,
  reconnectTitle,
  statusLabel,
  CLOSED_HINT,
  type ConnStatus
} from '@/lib/terminal-status'

/** 搜索高亮描边取既有令牌色值（accent / amber），不引入新色 */
const SEARCH_DECORATIONS: NonNullable<ISearchOptions['decorations']> = {
  matchBorder: '#2563eb',
  activeMatchBorder: '#fbbf24',
  matchOverviewRuler: '#2563eb',
  activeMatchColorOverviewRuler: '#fbbf24'
}

export type LogState = 'off' | 'on' | 'error'

/** pane 上报给页签级工具栏的状态快照（工具栏反映聚焦 pane） */
export interface PaneSnapshot {
  status: ConnStatus
  error: string | null
  autoAttempt: number | null
  logState: LogState
  logFile: string | null
  logError: string | null
  searchOpen: boolean
  hostLabel: string
}

/** 页签级工具栏可调用的一组 pane 动作（容器经此转交给聚焦 pane） */
export interface PaneActions {
  toggleSearch: () => void
  reconnect: () => void
  /** 停止自动重连循环（保留当前断开态） */
  stopReconnect: () => void
  startLog: () => void
  stopLog: () => void
  exportScrollback: () => void
  openLogMenu: (e: React.MouseEvent) => void
  openAppearanceMenu: (e: React.MouseEvent) => void
  focusTerm: () => void
}

export interface PaneTerminalProps {
  tab: Tab
  pane: PaneLeaf
  /** 所在页签是否被隐藏（隐藏时不 refit，行为与既有页签一致） */
  hidden: boolean
  focused: boolean
  onFocus: (paneId: string) => void
  onClosePane: (paneId: string) => void
  onSnapshot: (paneId: string, snap: PaneSnapshot) => void
  /** 注册/注销本 pane 的动作句柄（null = 卸载） */
  onActions: (paneId: string, actions: PaneActions | null) => void
}

/**
 * 单个终端 pane：既有 TerminalView 的全部会话逻辑（连接/重连/搜索/日志/外观覆盖/广播注册）
 * 原样搬入，外加 §2.3 的 32px 紧凑工具条与聚焦态。
 */
export function PaneTerminal({
  tab,
  pane,
  hidden,
  focused,
  onFocus,
  onClosePane,
  onSnapshot,
  onActions
}: PaneTerminalProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const unsubsRef = useRef<(() => void)[]>([])
  const connectingRef = useRef(false)
  const disposedRef = useRef(false)
  const [status, setStatus] = useState<ConnStatus>('connecting')
  const [error, setError] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [regexMode, setRegexMode] = useState(false)
  const [regexError, setRegexError] = useState<string | null>(null)
  const [searchPending, setSearchPending] = useState(false)
  const [resultIndex, setResultIndex] = useState(-1)
  const [resultCount, setResultCount] = useState(0)
  /** addon 高亮上限溢出时的 buffer 实测总数 */
  const [fallbackTotal, setFallbackTotal] = useState<number | null>(null)
  const [logState, setLogState] = useState<LogState>('off')
  const [logFile, setLogFile] = useState<string | null>(null)
  const [logError, setLogError] = useState<string | null>(null)
  const manualLogStopRef = useRef(false)
  const termSettings = useSettingsStore((s) => s.terminal)
  const appTheme = useSettingsStore((s) => s.theme)
  const setSessionId = useTabStore((s) => s.setSessionId)

  // ---------- 广播输入（§2.5） ----------
  const broadcast = useTerminalSessionStore((s) => s.broadcast)

  // ---------- 自动重连 ----------
  const [autoAttempt, setAutoAttempt] = useState<number | null>(null)
  const controllerRef = useRef<ReconnectController | null>(null)
  const attemptRunnerRef = useRef<() => Promise<boolean>>(async () => false)

  // ---------- 输出高亮（Xshell 式关键字/正则） ----------
  const highlightRulesRef = useRef<CompiledHighlightRule[]>([])
  const highlightDarkRef = useRef(true)
  const highlightDecosRef = useRef<IDecoration[]>([])
  const highlightCurrentRef = useRef<IDecoration | null>(null)
  /** 已扫描到的“绝对行号”；只扫新完成的行，避免每次输出全量遍历 scrollback */
  const highlightScanRef = useRef(0)

  const clearHighlightDecorations = useCallback(() => {
    highlightCurrentRef.current?.dispose()
    highlightCurrentRef.current = null
    for (const d of highlightDecosRef.current) {
      if (!d.isDisposed) d.dispose()
    }
    highlightDecosRef.current = []
  }, [])

  /** 完成行只落一次；当前行单独覆盖，避免流式输出把同一行叠加多层装饰。 */
  const paintHighlights = useCallback((reset = false) => {
    const term = termRef.current
    if (!term) return
    const rules = highlightRulesRef.current
    if (!rules.length) {
      clearHighlightDecorations()
      return
    }
    const buf = term.buffer.active
    const absCursor = buf.baseY + buf.cursorY
    if (reset) {
      clearHighlightDecorations()
      highlightScanRef.current = Math.max(0, absCursor - 2000)
    }
    if (highlightScanRef.current > absCursor) highlightScanRef.current = 0

    const paintLine = (y: number): IDecoration | null => {
      const line = buf.getLine(y)
      if (!line) return null
      const text = line.translateToString(true)
      const hit = matchHighlightRule(text, rules)
      if (!hit) return null
      const marker = term.registerMarker(y - absCursor)
      if (!marker) return null
      const palette = HIGHLIGHT_COLORS[hit.rule.color]
      const colors = highlightDarkRef.current ? palette.dark : palette.light
      return (
        term.registerDecoration({
          marker,
          x: 0,
          width: Math.max(1, Math.min(term.cols, text.length)),
          layer: 'bottom',
          backgroundColor: colors.bg,
          foregroundColor: colors.fg
        }) ?? null
      )
    }

    for (let y = highlightScanRef.current; y < absCursor; y++) {
      const deco = paintLine(y)
      if (deco) highlightDecosRef.current.push(deco)
    }
    highlightScanRef.current = absCursor
    // 当前行（提示符/进度条）实时刷新，只有一行，成本可控
    highlightCurrentRef.current?.dispose()
    highlightCurrentRef.current = paintLine(absCursor)
    if (highlightDecosRef.current.length > 4000) {
      highlightDecosRef.current = highlightDecosRef.current.filter((d) => !d.isDisposed)
    }
  }, [clearHighlightDecorations])

  // 供挂载期闭包读取最新搜索词/选项
  const searchStateRef = useRef({ query: '', caseSensitive: false, regex: false })
  searchStateRef.current = { query: searchQuery, caseSensitive, regex: regexMode }

  const hostLabel = tab.kind === 'local' ? '本地终端' : `${tab.server.username}@${tab.server.host}`
  const logHost = tab.kind === 'local' ? 'local' : tab.server.host

  const darkTerm = resolveThemeId(appTheme) !== 'sand'
  // 外观优先级：pane 覆盖 > 页签覆盖 > 全局设置（§2.3 每 pane 独立会话）
  const effCursorStyle = pane.cursorStyle ?? tab.cursorStyle ?? termSettings.cursorStyle
  const effColorScheme = pane.colorScheme ?? tab.colorScheme ?? termSettings.colorScheme
  const xtermTheme = buildTermTheme({
    dark: darkTerm,
    foreground: termSettings.foreground,
    cursorColor: termSettings.cursorColor,
    background: termSettings.background,
    colorScheme: effColorScheme
  })

  const registerHandle = useCallback(
    (sid: string) => {
      const isLocal = tab.kind === 'local'
      useTerminalSessionStore.getState().register({
        key: sessionKey(tab.id, pane.id),
        tabId: tab.id,
        paneId: pane.id,
        write: (data: string) => {
          if (isLocal) api.localShellWrite(sid, data)
          else api.shellWrite(sid, data)
        }
      })
    },
    [tab.id, tab.kind, pane.id]
  )
  const unregisterHandle = useCallback(() => {
    useTerminalSessionStore.getState().unregister(sessionKey(tab.id, pane.id))
  }, [tab.id, pane.id])

  /** 非用户主动断开（ssh-closed / 连接失败）时挂载自动重连循环 */
  const scheduleAutoReconnect = useCallback(() => {
    if (disposedRef.current) return
    if (!useSettingsStore.getState().terminal.autoReconnect) return
    if (!controllerRef.current) {
      controllerRef.current = new ReconnectController({
        onTick: (n) => setAutoAttempt(n),
        onEnd: () => setAutoAttempt(null),
        runAttempt: () => attemptRunnerRef.current()
      })
    }
    controllerRef.current.start()
  }, [])

  const connect = useCallback(
    async (opts?: { keepHistory?: boolean }) => {
      const term = termRef.current
      if (!term || disposedRef.current || connectingRef.current) return
      connectingRef.current = true
      const isLocal = tab.kind === 'local'
      setStatus('connecting')
      setError(null)
      // 自动/手动重连时保留滚屏历史，方便回看断开前的输出
      if (!opts?.keepHistory) term.clear()
      term.writeln(isLocal ? '\x1b[90m正在启动本地终端...\x1b[0m' : '\x1b[90m正在连接服务器...\x1b[0m')
      try {
        const cols = term.cols
        const rows = term.rows
        let jump: unknown
        if (!isLocal && tab.server.jumpServerId) {
          const r = resolveJumpServer(useServerStore.getState().servers, tab.server)
          if (r && 'error' in r) throw new Error(r.error)
          jump = r && 'jump' in r ? r.jump : undefined
        }
        const sid = isLocal
          ? await api.localShellConnect(undefined, cols, rows)
          : await api.shellConnect(tab.server, cols, rows, jump)
        // 连接期间 pane/页签可能已关闭：丢弃迟到的会话，避免主进程会话泄漏
        if (disposedRef.current) {
          if (isLocal) api.localShellClose(sid).catch(() => {})
          else api.shellClose(sid).catch(() => {})
          return
        }
        sessionIdRef.current = sid
        setSessionId(tab.id, sid)
        setStatus('connected')
        setError(null)
        manualLogStopRef.current = false
        // 会话注册表：⌘K 发送与广播的写入目标（仅已连接会话在册）
        registerHandle(sid)
        // SSH Agent 转发缺失：提示但不阻断连接（服务端仍可用密码/私钥正常认证）
        if (!isLocal && tab.server.agentForwarding && !hasSSHAgent()) {
          toast.warn('未检测到本地 SSH Agent', '已开启 agent 转发，但本机无 SSH_AUTH_SOCK；连接照常进行')
        }

        // 重连后按当前尺寸同步一次，避免新会话沿用过期的 cols/rows
        try {
          fitRef.current?.fit()
          if (tab.kind === 'local') api.localShellResize(sid, term.cols, term.rows)
          else api.shellResize(sid, term.cols, term.rows)
        } catch {
          /* ignore */
        }

        // clear connecting message
        if (!opts?.keepHistory) term.clear()

        const offOut = on('ssh-output', (...args: unknown[]) => {
          const e = args[0] as { session_id: string; kind: string; data: string }
          if (e.session_id !== sid) return
          if (e.kind === 'error') {
            term.write('\r\n\x1b[31m' + e.data + '\x1b[0m')
          } else {
            term.write(e.data)
          }
        })
        const offClosed = on('ssh-closed', (...args: unknown[]) => {
          const e = args[0] as { session_id: string }
          if (e.session_id !== sid) return
          setStatus('closed')
          setError(CLOSED_HINT)
          // 会话结束即停止记录（主进程侧已同步停止）
          setLogState('off')
          setLogFile(null)
          // 移出注册表：广播/⌘K 不再指向已关闭会话
          unregisterHandle()
          term.writeln('\r\n\x1b[90m[连接已关闭]\x1b[0m')
          // 非用户主动关闭 → 按设置进入自动重连
          scheduleAutoReconnect()
        })
        const offLogError = on('session-log-error', (...args: unknown[]) => {
          const e = args[0] as { session_id: string; message: string }
          if (e.session_id !== sid) return
          setLogState('error')
          setLogError(e.message)
          toast.error('会话日志写入失败', e.message)
        })
        unsubsRef.current.push(offOut, offClosed, offLogError)
      } catch (err) {
        if (disposedRef.current) return
        const msg = err instanceof Error ? err.message : String(err)
        setStatus('error')
        setError(msg)
        term.writeln('\r\n\x1b[31m连接失败: ' + friendlyNetError(msg) + '\x1b[0m')
        // 连接失败同样进入退避重连（若开启）；循环内的尝试由 guard 防止叠加
        scheduleAutoReconnect()
      } finally {
        connectingRef.current = false
      }
    },
    [
      tab.server,
      tab.id,
      tab.kind,
      setSessionId,
      registerHandle,
      unregisterHandle,
      scheduleAutoReconnect
    ]
  )

  const copyDiagnostics = async () => {
    if (tab.kind === 'local') return
    try {
      const port = tab.server.port && tab.server.port > 0 ? tab.server.port : 22
      const text = await api.appDiagnostics(tab.server.host, port, error || '')
      await api.copyToClipboard(text)
      toast.success('诊断信息已复制', '可粘贴给技术支持')
    } catch (err) {
      toast.error('复制诊断失败', err instanceof Error ? err.message : String(err))
    }
  }

  const openLogs = () => {
    void api.openAppLogDir().catch(() => toast.error('打开日志目录失败'))
  }

  const reconnect = useCallback(() => {
    const term = termRef.current
    if (!term || connectingRef.current) return
    // 用户手动重连：取消自动重连循环（退避从头计）
    controllerRef.current?.cancel()
    unsubsRef.current.forEach((u) => u())
    unsubsRef.current = []
    unregisterHandle()
    if (sessionIdRef.current) {
      const old = sessionIdRef.current
      sessionIdRef.current = null
      if (tab.kind === 'local') api.localShellClose(old).catch(() => {})
      else api.shellClose(old).catch(() => {})
    }
    void connect({ keepHistory: true })
  }, [connect, tab.kind, unregisterHandle])

  /** 自动重连循环的单次尝试：清理旧会话 → 保留历史重连 → 汇报是否成功 */
  attemptRunnerRef.current = async (): Promise<boolean> => {
    const term = termRef.current
    if (!term || disposedRef.current || connectingRef.current) return false
    unsubsRef.current.forEach((u) => u())
    unsubsRef.current = []
    unregisterHandle()
    if (sessionIdRef.current) {
      const old = sessionIdRef.current
      sessionIdRef.current = null
      if (tab.kind === 'local') api.localShellClose(old).catch(() => {})
      else api.shellClose(old).catch(() => {})
    }
    await connect({ keepHistory: true })
    return !!sessionIdRef.current && !disposedRef.current
  }

  // 组件卸载：终止自动重连与定时器
  useEffect(() => {
    return () => {
      controllerRef.current?.cancel()
    }
  }, [])

  const openAppearanceMenu = useCallback(
    (e: React.MouseEvent) => {
      const cs = pane.cursorStyle
      const scheme = pane.colorScheme
      const patch = (
        p: { cursorStyle?: 'block' | 'underline' | 'bar' | null; colorScheme?: string | null }
      ) => useTabStore.getState().setPaneAppearance(tab.id, pane.id, p)
      showContextMenu(e, [
        {
          label: termSettings.highlightEnabled ? '● 输出关键字高亮' : '输出关键字高亮',
          action: () =>
            useSettingsStore.getState().updateTerminal({
              highlightEnabled: !termSettings.highlightEnabled
            })
        },
        { divider: true },
        {
          label: '光标样式',
          submenu: [
            { label: cs === 'block' ? '● 块（本 pane）' : '块', action: () => patch({ cursorStyle: 'block' }) },
            {
              label: cs === 'underline' ? '● 下划线（本 pane）' : '下划线',
              action: () => patch({ cursorStyle: 'underline' })
            },
            { label: cs === 'bar' ? '● 条（本 pane）' : '条', action: () => patch({ cursorStyle: 'bar' }) },
            { divider: true },
            {
              label: cs ? '清除覆盖（跟随全局）' : '跟随全局',
              disabled: !cs,
              action: () => patch({ cursorStyle: null })
            }
          ]
        },
        {
          label: '配色方案',
          submenu: [
            {
              label: !scheme && !effColorScheme ? '● 跟随主题（默认）' : '跟随主题（默认）',
              action: () => patch({ colorScheme: null })
            },
            { divider: true },
            ...TERM_SCHEMES.map((s) => ({
              label:
                scheme ? scheme === s.id ? `● ${s.name}（本 pane）` : s.name : effColorScheme === s.id
                  ? `● ${s.name}（本 pane）`
                  : s.name,
              action: () => patch({ colorScheme: s.id })
            }))
          ]
        }
      ])
    },
    [tab.id, pane.id, pane.cursorStyle, pane.colorScheme, effColorScheme, termSettings.highlightEnabled]
  )

  // Ctrl/Cmd+R 重新连接（断开/失败时生效，避免抢占终端内的正常输入）
  useEffect(() => {
    if (status !== 'closed' && status !== 'error') return
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R')) {
        e.preventDefault()
        reconnect()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [status, reconnect])

  useEffect(() => {
    if (!hostRef.current || termRef.current) return
    disposedRef.current = false
    const term = new Terminal({
      cursorStyle: effCursorStyle,
      scrollback: termSettings.scrollback,
      convertEol: true,
      allowProposedApi: true,
      fontSize: termSettings.fontSize,
      fontFamily: termSettings.fontFamily,
      theme: xtermTheme,
      cursorBlink: termSettings.cursorBlink
    })
    const fit = new FitAddon()
    const search = new SearchAddon({ highlightLimit: 10000 })
    term.loadAddon(fit)
    term.loadAddon(search)
    term.loadAddon(new WebLinksAddon())
    term.open(hostRef.current)
    termRef.current = term
    fitRef.current = fit
    searchRef.current = search

    // 真实匹配计数：addon 每次查找后上报（含 0 匹配）；
    // resultIndex=-1 且有匹配 = 超出高亮上限，用 buffer 自行统计总数
    const offResults = search.onDidChangeResults(({ resultIndex: idx, resultCount: count }) => {
      setSearchPending(false)
      setResultIndex(idx)
      setResultCount(count)
      if (idx === -1 && count > 0) {
        const { query, caseSensitive: cs, regex } = searchStateRef.current
        const r = buildSearchRegex(query, { caseSensitive: cs, regex })
        setFallbackTotal(r.ok ? countBufferMatches(term.buffer.active, r.re) : count)
      } else {
        setFallbackTotal(null)
      }
    })
    unsubsRef.current.push(() => offResults.dispose())

    // xterm 解析完一段输出后再打高亮，避免拿到半行文本
    const offWriteParsed = term.onWriteParsed(() => paintHighlights())
    unsubsRef.current.push(() => offWriteParsed.dispose())

    // Custom key handler for copy/paste
    term.attachCustomKeyEventHandler((ev) => {
      const isMod = ev.ctrlKey || ev.metaKey
      if (!isMod) return true
      if (ev.key === 'v' || ev.key === 'V') {
        // let xterm native paste handle it — do NOT preventDefault
        return false
      }
      if (ev.key === 'c' || ev.key === 'C') {
        const sel = term.getSelection()
        if (sel) {
          ev.preventDefault()
          api.copyToClipboard(sel)
          toast.success('已复制', truncate(sel))
          return false
        }
        return true
      }
      if (ev.key === 'f' || ev.key === 'F') {
        ev.preventDefault()
        setSearchOpen((v) => !v)
        return false
      }
      if (ev.key === 'k' || ev.key === 'K') {
        // ⌘K / Ctrl+K：让事件冒泡给 App 全局快捷键（打开快捷命令面板）
        return false
      }
      return true
    })

    // Block native context menu only
    hostRef.current.addEventListener('contextmenu', (e) => e.preventDefault())

    term.onData((data) => {
      if (sessionIdRef.current) {
        if (tab.kind === 'local') api.localShellWrite(sessionIdRef.current, data)
        else api.shellWrite(sessionIdRef.current, data)
        // 广播：按键同步到其余已连接终端会话（注册表即目标集，不含已关闭）
        if (useTerminalSessionStore.getState().broadcast) {
          broadcastWrite(data, sessionKey(tab.id, pane.id))
        }
      }
    })

    const ro = new ResizeObserver(() => {
      try {
        fit.fit()
        if (sessionIdRef.current) {
          if (tab.kind === 'local') api.localShellResize(sessionIdRef.current, term.cols, term.rows)
          else api.shellResize(sessionIdRef.current, term.cols, term.rows)
        }
      } catch {
        /* ignore */
      }
    })
    ro.observe(hostRef.current)

    connect()

    return () => {
      disposedRef.current = true
      controllerRef.current?.cancel()
      ro.disconnect()
      clearHighlightDecorations()
      unsubsRef.current.forEach((u) => u())
      unsubsRef.current = []
      useTerminalSessionStore.getState().unregister(sessionKey(tab.id, pane.id))
      if (sessionIdRef.current) {
        api.sessionLogStop(sessionIdRef.current).catch(() => {})
        if (tab.kind === 'local') api.localShellClose(sessionIdRef.current).catch(() => {})
        else api.shellClose(sessionIdRef.current).catch(() => {})
        sessionIdRef.current = null
      }
      term.dispose()
      termRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Live settings
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.fontSize = termSettings.fontSize
    term.options.fontFamily = termSettings.fontFamily
    term.options.cursorBlink = termSettings.cursorBlink
    term.options.cursorStyle = effCursorStyle
    term.options.scrollback = termSettings.scrollback
    term.options.theme = xtermTheme
    fitRef.current?.fit()
  }, [termSettings, xtermTheme, effCursorStyle])

  // 规则/主题变化：重编译并重扫最近 2000 行（不遍历整个 scrollback）
  useEffect(() => {
    highlightRulesRef.current = compileHighlightRules(
      termSettings.highlightRules,
      termSettings.highlightEnabled
    )
    highlightDarkRef.current = darkTerm
    paintHighlights(true)
  }, [
    termSettings.highlightRules,
    termSettings.highlightEnabled,
    darkTerm,
    paintHighlights
  ])

  // Refit when shown
  useEffect(() => {
    if (!hidden) {
      requestAnimationFrame(() => {
        fitRef.current?.fit()
        if (sessionIdRef.current && termRef.current) {
          if (tab.kind === 'local')
            api.localShellResize(sessionIdRef.current, termRef.current.cols, termRef.current.rows)
          else api.shellResize(sessionIdRef.current, termRef.current.cols, termRef.current.rows)
        }
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden])

  // 聚焦 pane 拿到键盘焦点；失焦只改状态，不抢其他 pane 的终端
  useEffect(() => {
    if (focused && !hidden) termRef.current?.focus()
  }, [focused, hidden])

  // ---------- 搜索 ----------
  const searchOpts = useCallback(
    (incremental: boolean): ISearchOptions => ({
      regex: regexMode,
      caseSensitive,
      incremental,
      decorations: SEARCH_DECORATIONS
    }),
    [regexMode, caseSensitive]
  )

  const canSearch = !!searchQuery && !regexError

  // Search debounce + 正则校验
  useEffect(() => {
    if (!searchOpen) return
    if (!searchQuery) {
      searchRef.current?.clearDecorations()
      setResultCount(0)
      setResultIndex(-1)
      setRegexError(null)
      setSearchPending(false)
      setFallbackTotal(null)
      return
    }
    if (regexMode) {
      const r = buildSearchRegex(searchQuery, { caseSensitive, regex: true })
      if (!r.ok) {
        setRegexError(r.error)
        setSearchPending(false)
        searchRef.current?.clearDecorations()
        return
      }
    }
    setRegexError(null)
    setSearchPending(true)
    const t = setTimeout(() => {
      searchRef.current?.findNext(searchQuery, searchOpts(true))
    }, 200)
    return () => clearTimeout(t)
  }, [searchQuery, searchOpen, caseSensitive, regexMode, searchOpts])

  const findNext = useCallback(() => {
    if (!canSearch) return
    searchRef.current?.findNext(searchQuery, searchOpts(false))
  }, [canSearch, searchQuery, searchOpts])

  const findPrevious = useCallback(() => {
    if (!canSearch) return
    searchRef.current?.findPrevious(searchQuery, searchOpts(false))
  }, [canSearch, searchQuery, searchOpts])

  const closeSearch = useCallback(() => {
    setSearchOpen(false)
    setSearchQuery('')
    setRegexError(null)
    searchRef.current?.clearDecorations()
  }, [])

  let countText = ''
  let countClass = ''
  let countTitle: string | undefined
  if (searchQuery) {
    if (regexError) {
      countText = '正则无效'
      countClass = 'invalid'
      countTitle = regexError
    } else if (searchPending) {
      countText = '…'
    } else if (resultCount === 0) {
      countText = '0/0'
      countClass = 'zero'
    } else if (resultIndex >= 0) {
      countText = `${resultIndex + 1}/${resultCount}`
    } else {
      countText = `?/${fallbackTotal ?? resultCount}`
      countTitle = '匹配数超出高亮上限，总数按缓冲区统计'
    }
  }

  // ---------- 会话日志（每 pane 独立） ----------
  const startLog = useCallback(async () => {
    const sid = sessionIdRef.current
    if (!sid) return
    try {
      const { filePath } = await api.sessionLogStart(
        sid,
        logHost,
        useSettingsStore.getState().terminal.logDirectory
      )
      setLogState('on')
      setLogFile(filePath)
      setLogError(null)
    } catch (err) {
      toast.error('无法开始记录', err instanceof Error ? err.message : String(err))
    }
  }, [logHost])

  const stopLog = useCallback(() => {
    manualLogStopRef.current = true
    if (sessionIdRef.current) api.sessionLogStop(sessionIdRef.current).catch(() => {})
    setLogState('off')
    setLogFile(null)
    setLogError(null)
  }, [])

  // 自动记录：连接成功且设置开启时自动进入记录态（手动停止后不再自动重启）
  const autoLog = termSettings.autoLog
  useEffect(() => {
    if (status === 'connected' && autoLog && logState === 'off' && !manualLogStopRef.current) {
      void startLog()
    }
  }, [status, autoLog, logState, startLog])

  const exportScrollback = useCallback(async () => {
    const term = termRef.current
    if (!term) return
    const text = serializeScrollback(term.buffer.active)
    const safeHost = logHost.replace(/[^A-Za-z0-9._-]+/g, '_') || 'session'
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
    try {
      const path = await api.saveTextFile(`${safeHost}-scrollback-${stamp}.txt`)
      if (!path) return
      await api.writeTextFile(path, text)
      toast.success('已导出', path.split('/').pop() || path)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error('导出失败', `${msg}。请检查目录权限后重试`)
    }
  }, [logHost])

  const openLogMenu = useCallback(
    (e: React.MouseEvent) => {
      const sid = sessionIdRef.current
      showContextMenu(e, [
        { label: logHost, disabled: true },
        { divider: true },
        { label: '停止记录', action: stopLog },
        { label: '导出滚屏为 .txt', action: () => void exportScrollback() },
        {
          label: '打开日志目录',
          action: () => {
            api.sessionLogOpenDir(sid || undefined).catch(() => {})
          }
        }
      ])
    },
    [logHost, stopLog, exportScrollback]
  )

  // ---------- 状态上报 ----------
  useEffect(() => {
    onSnapshot(pane.id, {
      status,
      error,
      autoAttempt,
      logState,
      logFile,
      logError,
      searchOpen,
      hostLabel
    })
  }, [onSnapshot, pane.id, status, error, autoAttempt, logState, logFile, logError, searchOpen, hostLabel])

  // 动作句柄：容器用最新实现，注册对象保持稳定
  const latestActions = useRef<PaneActions>(null!)
  latestActions.current = {
    toggleSearch: () => setSearchOpen((v) => !v),
    reconnect,
    stopReconnect: () => {
      controllerRef.current?.cancel()
      setAutoAttempt(null)
    },
    startLog: () => void startLog(),
    stopLog,
    exportScrollback: () => void exportScrollback(),
    openLogMenu,
    openAppearanceMenu,
    focusTerm: () => termRef.current?.focus()
  }
  useEffect(() => {
    const actions: PaneActions = {
      toggleSearch: () => latestActions.current.toggleSearch(),
      reconnect: () => latestActions.current.reconnect(),
      stopReconnect: () => latestActions.current.stopReconnect(),
      startLog: () => latestActions.current.startLog(),
      stopLog: () => latestActions.current.stopLog(),
      exportScrollback: () => latestActions.current.exportScrollback(),
      openLogMenu: (e) => latestActions.current.openLogMenu(e),
      openAppearanceMenu: (e) => latestActions.current.openAppearanceMenu(e),
      focusTerm: () => latestActions.current.focusTerm()
    }
    onActions(pane.id, actions)
    return () => onActions(pane.id, null)
  }, [onActions, pane.id])

  const statusText =
    autoAttempt !== null ? `重连中 (${autoAttempt}/${RECONNECT_MAX_ATTEMPTS})` : statusLabel(status)
  const dotClass =
    status === 'connected'
      ? 'connected'
      : status === 'error'
        ? 'error'
        : status === 'connecting' || autoAttempt !== null
          ? 'connecting'
          : ''

  return (
    <div
      className={`term-pane ${focused ? 'focused' : ''}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minWidth: 0,
        minHeight: 0
      }}
      onMouseDown={() => {
        if (!focused) onFocus(pane.id)
      }}
    >
      <div className="pane-toolbar">
        <span className={`status-dot ${dotClass}`} />
        <span className="pane-host" title={hostLabel}>
          {hostLabel}
        </span>
        {autoAttempt !== null && (
          <span className="pane-status" title="自动重连中">
            {statusText}
          </span>
        )}
        <div style={{ flex: 1 }} />
        {broadcast && (
          <span className="pane-broadcast-dot" title="广播输入已开启" aria-label="广播输入已开启" />
        )}
        <button
          className="icon-btn sm pane-close"
          title="关闭此面板 (⌘W)"
          aria-label="关闭此面板"
          onClick={() => onClosePane(pane.id)}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      {searchOpen && (
        <div className="term-search-bar">
          <input
            autoFocus
            className={regexError ? 'invalid' : ''}
            placeholder="搜索终端输出…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                if (e.shiftKey) findPrevious()
                else findNext()
              }
              if (e.key === 'Escape') closeSearch()
            }}
          />
          <span className={`term-search-count ${countClass}`} title={countTitle}>
            {countText}
          </span>
          <button
            className="icon-btn sm"
            disabled={!canSearch || resultCount === 0}
            title="上一个 (Shift+Enter)"
            aria-label="上一个匹配"
            onClick={findPrevious}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 14l6-6 6 6" />
            </svg>
          </button>
          <button
            className="icon-btn sm"
            disabled={!canSearch || resultCount === 0}
            title="下一个 (Enter)"
            aria-label="下一个匹配"
            onClick={findNext}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 10l6 6 6-6" />
            </svg>
          </button>
          <span className="term-search-sep" />
          <button
            className={`icon-btn sm term-search-toggle ${caseSensitive ? 'on' : ''}`}
            aria-pressed={caseSensitive}
            title="区分大小写"
            onClick={() => setCaseSensitive((v) => !v)}
          >
            Aa
          </button>
          <button
            className={`icon-btn sm term-search-toggle ${regexMode ? 'on' : ''}`}
            aria-pressed={regexMode}
            title="正则表达式"
            onClick={() => setRegexMode((v) => !v)}
          >
            .*
          </button>
          <span className="term-search-sep" />
          <button className="icon-btn sm" title="关闭搜索 (Esc)" aria-label="关闭搜索" onClick={closeSearch}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      )}

      <div
        className="term-shell"
        style={{
          flex: 1,
          position: 'relative',
          minWidth: 0,
          minHeight: 0,
          background: 'var(--bg-deep)',
          // Outer chrome padding — xterm lives in inner box so fit() does not eat this space
          padding: '10px 12px 22px'
        }}
      >
        <div
          ref={hostRef}
          className="term-host"
          style={{
            position: 'absolute',
            left: 12,
            right: 12,
            top: 10,
            bottom: 22,
            background: 'transparent'
          }}
        />
        {shouldShowReconnect(status) && autoAttempt === null && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(6, 9, 13, 0.78)',
              backdropFilter: 'blur(6px)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 14,
              zIndex: 5
            }}
          >
            <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 600 }}>{reconnectTitle(status)}</div>
            <pre
              style={{
                maxWidth: '80%',
                maxHeight: 120,
                overflow: 'auto',
                fontFamily: 'var(--font-mono)',
                fontSize: 'var(--fs-sm)',
                color: 'var(--coral)',
                whiteSpace: 'pre-wrap',
                userSelect: 'text',
                background: 'var(--surface)',
                border: '1px solid var(--line)',
                borderRadius: 'var(--radius)',
                padding: '10px 12px'
              }}
            >
              {error ? friendlyNetError(error) : ''}
            </pre>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn primary" onClick={reconnect}>
                重新连接
              </button>
              {tab.kind !== 'local' && (
                <>
                  <button className="btn" onClick={copyDiagnostics}>
                    复制诊断
                  </button>
                  <button className="btn ghost" onClick={openLogs}>
                    打开日志
                  </button>
                </>
              )}
            </div>
            <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)' }}>快捷键 Ctrl/Cmd + R</span>
          </div>
        )}
      </div>
    </div>
  )
}
