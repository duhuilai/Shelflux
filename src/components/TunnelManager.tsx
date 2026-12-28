import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAppStore, useForwardStore, type PortForwardRule, type TunnelRuntimeState } from '@/stores/ui-store'
import { useServerStore } from '@/stores/server-store'
import { askConfirm } from '@/stores/dialog-store'
import { toast } from '@/stores/toast-store'
import { api, on } from '@/lib/ipc'
import type { ForwardKind, ForwardRuntime, Server, ServerTunnel } from '@/types'

const KIND_LABEL: Record<ForwardKind, string> = { local: '本地', remote: '远程', dynamic: '动态' }

const STATE_META: Record<TunnelRuntimeState['state'], { label: string; dot: string }> = {
  stopped: { label: '未启动', dot: '' },
  starting: { label: '启动中', dot: 'connecting' },
  running: { label: '运行中', dot: 'connected' },
  reconnecting: { label: '重连中', dot: 'connecting' },
  error: { label: '异常', dot: 'error' }
}

function fmtBytes(n?: number): string {
  if (!n || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

function fmtDuration(ms?: number): string {
  if (!ms) return ''
  const s = Math.floor((Date.now() - ms) / 1000)
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60 ? (s % 60) + 's' : ''}`
  return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`
}

function tunnelDesc(r: PortForwardRule | ServerTunnel, rt?: TunnelRuntimeState): string {
  if (r.kind === 'dynamic') return `SOCKS5 代理 ${r.bindAddr}:${r.bindPort}`
  const bind =
    r.kind === 'remote' && rt?.remoteBoundPort && rt.remoteBoundPort !== r.bindPort
      ? `${r.bindAddr}:${rt.remoteBoundPort}`
      : `${r.bindAddr}:${r.bindPort}`
  return `${bind} → ${r.destHost}:${r.destPort}`
}

/** Shared start/stop logic for the panel and app-level auto-start. */
export async function startTunnel(rule: PortForwardRule, server: Server | undefined): Promise<void> {
  const { setRuntime } = useForwardStore.getState()
  if (!server) {
    setRuntime(rule.id, { state: 'error', active: false, connections: 0, error: '服务器不存在' })
    throw new Error('服务器不存在')
  }
  setRuntime(rule.id, { state: 'starting', active: false, connections: 0 })
  try {
    await api.forwardStart(server, {
      id: rule.id,
      name: rule.name,
      kind: rule.kind,
      bindAddr: rule.bindAddr,
      bindPort: rule.bindPort,
      destHost: rule.destHost,
      destPort: rule.destPort,
      autoStart: rule.autoStart
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    setRuntime(rule.id, { state: 'error', active: false, connections: 0, error: msg })
    throw err
  }
}

export async function stopTunnel(id: string): Promise<void> {
  await api.forwardStop(id).catch(() => {})
  useForwardStore.getState().setRuntime(id, { state: 'stopped', active: false, connections: 0 })
}

export function TunnelManager() {
  const open = useAppStore((s) => s.forwardOpen)
  const setOpen = useAppStore((s) => s.setForwardOpen)
  const openServerForm = useAppStore((s) => s.openServerForm)
  const { rules, runtimes, addRule, updateRule, removeRule, setRuntime, applyStatus } = useForwardStore()
  const servers = useServerStore((s) => s.servers)
  const [editing, setEditing] = useState<PortForwardRule | null>(null)
  const [filter, setFilter] = useState<'all' | 'running'>('all')
  const [, setTick] = useState(0)

  // Live status subscription (global + session-owned tunnels)
  useEffect(() => {
    const off = on('forward-status', (...args: unknown[]) => {
      applyStatus(args[0] as ForwardRuntime)
    })
    return () => off()
  }, [applyStatus])

  // Sync with main-process truth when opening
  useEffect(() => {
    if (!open) return
    void api
      .forwardList()
      .then((list) => {
        const arr = (list || []) as ForwardRuntime[]
        const liveIds = new Set(arr.map((r) => r.id))
        for (const rt of arr) applyStatus(rt)
        for (const r of rules) {
          if (!liveIds.has(r.id)) {
            const cur = useForwardStore.getState().runtimes[r.id]
            if (cur && cur.state !== 'stopped') {
              setRuntime(r.id, { state: 'stopped', active: false, connections: 0 })
            }
          }
        }
      })
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Refresh durations every second while something is running
  useEffect(() => {
    if (!open) return
    const t = setInterval(() => setTick((x) => x + 1), 1000)
    return () => clearInterval(t)
  }, [open])

  // Escape closes (editor first)
  useEffect(() => {
    if (!open) return
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        if (editing) setEditing(null)
        else setOpen(false)
      }
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [open, editing, setOpen])

  const sshServers = useMemo(() => servers.filter((s) => s.protocol === 'ssh' || s.protocol === 'sftp'), [servers])
  const serverById = useMemo(() => new Map(servers.map((s) => [s.id, s])), [servers])

  const runningCount = useMemo(
    () => rules.filter((r) => runtimes[r.id]?.state === 'running').length,
    [rules, runtimes]
  )

  const visibleRules = useMemo(
    () => (filter === 'running' ? rules.filter((r) => runtimes[r.id]?.active) : rules),
    [rules, runtimes, filter]
  )

  const grouped = useMemo(() => {
    const map = new Map<string, PortForwardRule[]>()
    for (const r of visibleRules) {
      const key = r.serverId
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(r)
    }
    return [...map.entries()]
  }, [visibleRules])

  // Session-bound tunnels attached to server configs, surfaced read-only here.
  const sessionTunnels = useMemo(() => {
    const out: Array<{ server: Server; tunnel: ServerTunnel }> = []
    for (const s of servers) {
      for (const t of s.tunnels || []) {
        if ((t.mode ?? 'session') !== 'session') continue
        if (filter === 'running' && !runtimes[t.id]?.active) continue
        out.push({ server: s, tunnel: t })
      }
    }
    return out
  }, [servers, filter, runtimes])
  const hasSessionRows = sessionTunnels.length > 0

  const doStart = useCallback(
    async (rule: PortForwardRule) => {
      try {
        await startTunnel(rule, serverById.get(rule.serverId))
        toast.success('隧道已启动', rule.name || KIND_LABEL[rule.kind])
      } catch (err) {
        toast.error('隧道启动失败', err instanceof Error ? err.message : String(err))
      }
    },
    [serverById]
  )

  const doStop = useCallback(async (id: string) => {
    await stopTunnel(id)
  }, [])

  if (!open) return null

  const newRule = (): PortForwardRule => ({
    id: crypto.randomUUID(),
    serverId: sshServers[0]?.id || '',
    name: '',
    kind: 'local',
    bindAddr: '127.0.0.1',
    bindPort: 18080,
    destHost: '127.0.0.1',
    destPort: 80,
    autoStart: false
  })

  return (
    <div className="modal-overlay" onClick={() => setOpen(false)}>
      <div className="modal tunnel-manager" style={{ width: 860, height: 600 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          SSH 隧道
          <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-3)', marginLeft: 10 }}>
            {rules.length} 条规则 · {runningCount} 条运行中
          </span>
          <div style={{ flex: 1 }} />
          <button className="btn ghost sm" onClick={() => setOpen(false)} title="关闭 (Esc)">
            ×
          </button>
        </div>

        <div className="modal-body tunnel-body">
          {/* ---------- list column ---------- */}
          <div className="tunnel-list-col">
            <div className="toolbar-row" style={{ padding: '0 0 10px' }}>
              <button
                className="btn primary sm"
                disabled={!sshServers.length}
                title={sshServers.length ? undefined : '需要先添加 SSH/SFTP 服务器'}
                onClick={() => {
                  if (!sshServers.length) {
                    toast.warn('端口转发需要先添加 SSH/SFTP 服务器')
                    return
                  }
                  setEditing(newRule())
                }}
              >
                ＋ 新建隧道
              </button>
              <div className={`seg-grid ${''}`} style={{ gridTemplateColumns: 'auto auto', gap: 4, marginLeft: 4 }}>
                <button className={`btn sm ${filter === 'all' ? 'primary' : 'ghost'}`} onClick={() => setFilter('all')}>
                  全部
                </button>
                <button
                  className={`btn sm ${filter === 'running' ? 'primary' : 'ghost'}`}
                  onClick={() => setFilter('running')}
                >
                  运行中
                </button>
              </div>
              <div style={{ flex: 1 }} />
              {runningCount > 0 && (
                <button
                  className="btn sm"
                  onClick={async () => {
                    await api.forwardStopAll().catch(() => {})
                    for (const r of rules) setRuntime(r.id, { state: 'stopped', active: false, connections: 0 })
                    toast.success('已停止全部隧道')
                  }}
                >
                  全部停止
                </button>
              )}
              {rules.some((r) => !runtimes[r.id]?.active) && (
                <button
                  className="btn sm outline"
                  onClick={async () => {
                    const targets = rules.filter((r) => !runtimes[r.id]?.active)
                    let ok = 0
                    for (const r of targets) {
                      try {
                        await startTunnel(r, serverById.get(r.serverId))
                        ok++
                      } catch {
                        /* per-rule toast omitted; summary below */
                      }
                    }
                    if (ok === targets.length) toast.success(`已启动 ${ok} 条隧道`)
                    else if (ok > 0) toast.warn(`启动 ${ok}/${targets.length} 条，其余失败`)
                    else toast.error('全部启动失败')
                  }}
                >
                  全部启动
                </button>
              )}
            </div>

            {rules.length === 0 && !hasSessionRows ? (
              <div className="empty-state" style={{ marginTop: 40 }}>
                <div style={{ fontWeight: 600, color: 'var(--text)', fontSize: 'var(--fs-lg)' }}>还没有 SSH 隧道</div>
                <p style={{ maxWidth: 320 }}>
                  通过 SSH 隧道把远端服务安全映射到本机（本地转发），把本机服务暴露到远端（远程转发），或创建 SOCKS5
                  代理上网（动态转发）。也可以在服务器配置的「SSH 隧道」里绑定到某个连接。
                </p>
                <button className="btn primary" style={{ marginTop: 12 }} onClick={() => sshServers.length && setEditing(newRule())}>
                  新建第一条隧道
                </button>
              </div>
            ) : (
              <div className="tunnel-scroll">
                {hasSessionRows && (
                  <div className="tunnel-group">
                    <div className="tunnel-group-title">
                      跟随连接（在服务器配置中管理）
                    </div>
                    {sessionTunnels.map(({ server, tunnel }) => {
                      const rt = runtimes[tunnel.id]
                      const meta = STATE_META[rt?.state || 'stopped']
                      return (
                        <div key={tunnel.id} className={`tunnel-row ${rt?.active ? 'running' : ''}`}>
                          <span className={`status-dot ${meta.dot}`} title={meta.label} />
                          <div className="tunnel-row-main">
                            <div className="tunnel-row-line1">
                              <strong>{tunnel.name}</strong>
                              <span className={`badge ${tunnel.kind}`}>{KIND_LABEL[tunnel.kind]}</span>
                              <span className="tunnel-tag">{server.alias || server.host}</span>
                              <span className="tunnel-state-label">{meta.label}</span>
                              {rt?.active && (
                                <span className="tunnel-metrics">
                                  {rt.connections > 0 && `${rt.connections} 连接 · `}
                                  ↓{fmtBytes(rt.bytesIn)} ↑{fmtBytes(rt.bytesOut)} · {fmtDuration(rt.startedAt)}
                                </span>
                              )}
                            </div>
                            <div className="tunnel-row-line2">
                              <code>{tunnelDesc(tunnel, rt)}</code>
                              {rt?.error && rt.state !== 'running' && (
                                <span className="tunnel-error" title={rt.error}>{rt.error}</span>
                              )}
                            </div>
                          </div>
                          <div className="tunnel-row-actions">
                            <button
                              className="btn sm ghost"
                              onClick={() => {
                                setOpen(false)
                                openServerForm(server)
                              }}
                              title="在服务器配置中编辑该隧道"
                            >
                              配置…
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
                {grouped.map(([serverId, list]) => {
                  const server = serverById.get(serverId)
                  return (
                    <div key={serverId} className="tunnel-group">
                      <div className="tunnel-group-title">
                        <span className={`status-dot ${server ? '' : 'error'}`} />
                        {server ? server.alias || `${server.username}@${server.host}` : '服务器已删除'}
                        <span style={{ color: 'var(--text-3)', fontSize: 'var(--fs-xs)' }}>{server ? `${server.host}:${server.port || 22}` : ''}</span>
                      </div>
                      {list.map((r) => {
                        const rt = runtimes[r.id]
                        const meta = STATE_META[rt?.state || 'stopped']
                        const busy = rt?.state === 'starting' || rt?.state === 'reconnecting'
                        return (
                          <div key={r.id} className={`tunnel-row ${rt?.active ? 'running' : ''}`}>
                            <span className={`status-dot ${meta.dot}`} title={meta.label} />
                            <div className="tunnel-row-main">
                              <div className="tunnel-row-line1">
                                <strong>{r.name || KIND_LABEL[r.kind]}隧道</strong>
                                <span className={`badge ${r.kind}`}>{KIND_LABEL[r.kind]}</span>
                                {r.autoStart && <span className="tunnel-tag">自动启动</span>}
                                <span className="tunnel-state-label">{meta.label}</span>
                                {rt?.active && (
                                  <span className="tunnel-metrics">
                                    {rt.connections > 0 && `${rt.connections} 连接 · `}
                                    ↓{fmtBytes(rt.bytesIn)} ↑{fmtBytes(rt.bytesOut)} · {fmtDuration(rt.startedAt)}
                                  </span>
                                )}
                              </div>
                              <div className="tunnel-row-line2">
                                <code>{tunnelDesc(r, rt)}</code>
                                {rt?.error && rt.state !== 'running' && (
                                  <span className="tunnel-error" title={rt.error}>
                                    {rt.attempts ? `第 ${rt.attempts} 次重试 · ` : ''}
                                    {rt.error}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="tunnel-row-actions">
                              {rt?.active || busy ? (
                                <button className="btn sm danger" onClick={() => void doStop(r.id)}>
                                  停止
                                </button>
                              ) : (
                                <button className="btn sm primary" disabled={!server} onClick={() => void doStart(r)}>
                                  启动
                                </button>
                              )}
                              <button
                                className="btn sm ghost"
                                disabled={!!rt?.active || busy}
                                title={rt?.active || busy ? '请先停止后再编辑' : '编辑'}
                                onClick={() => setEditing({ ...r })}
                              >
                                编辑
                              </button>
                              <button
                                className="btn sm ghost danger-text"
                                onClick={async () => {
                                  const ok = await askConfirm({
                                    title: '删除隧道',
                                    message: `确定删除「${r.name || KIND_LABEL[r.kind]}」？运行中的隧道会先停止。`,
                                    confirmText: '删除',
                                    danger: true
                                  })
                                  if (!ok) return
                                  // 无条件停止：starting/reconnecting 时也要清理主进程与重连定时器
                                  await stopTunnel(r.id)
                                  removeRule(r.id)
                                  toast.success('已删除隧道')
                                }}
                              >
                                删除
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* ---------- editor column ---------- */}
          {editing && (
            <TunnelEditor
              rule={editing}
              isNew={!rules.some((r) => r.id === editing.id)}
              sshServers={sshServers}
              onCancel={() => setEditing(null)}
              onSave={(next) => {
                if (rules.some((r) => r.id === next.id)) updateRule(next)
                else addRule(next)
                setEditing(null)
                toast.success('隧道已保存')
              }}
              onStart={async (next) => {
                if (rules.some((r) => r.id === next.id)) updateRule(next)
                else addRule(next)
                setEditing(null)
                await doStart(next)
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */

function TunnelEditor({
  rule,
  isNew,
  sshServers,
  onCancel,
  onSave,
  onStart
}: {
  rule: PortForwardRule
  isNew: boolean
  sshServers: Server[]
  onCancel: () => void
  onSave: (r: PortForwardRule) => void
  onStart: (r: PortForwardRule) => void
}) {
  const [draft, setDraft] = useState<PortForwardRule>({ ...rule })
  const [showAdvanced, setShowAdvanced] = useState(false)

  const set = (patch: Partial<PortForwardRule>) => setDraft((d) => ({ ...d, ...patch }))

  const validate = (): string | null => {
    if (!draft.serverId) return '请选择 SSH 服务器'
    const minBind = draft.kind === 'remote' ? 0 : 1
    if (!Number.isInteger(draft.bindPort) || draft.bindPort < minBind || draft.bindPort > 65535)
      return draft.kind === 'remote' ? '监听端口需在 0–65535（0 表示服务端分配）' : '监听端口需在 1–65535'
    if (!draft.bindAddr.trim()) return '监听地址不能为空'
    if (draft.kind !== 'dynamic') {
      if (!draft.destHost.trim()) return '目标地址不能为空'
      if (!Number.isInteger(draft.destPort) || draft.destPort < 1 || draft.destPort > 65535) return '目标端口需在 1–65535'
    }
    return null
  }

  const commit = (): PortForwardRule => ({
    ...draft,
    name: draft.name.trim() || KIND_LABEL[draft.kind] + '隧道',
    bindAddr: draft.bindAddr.trim(),
    destHost: draft.destHost.trim()
  })

  return (
    <aside className="tunnel-editor">
      <div className="tunnel-editor-head">
        {isNew ? '新建 SSH 隧道' : '编辑隧道'}
        <button className="btn ghost sm" onClick={onCancel}>
          ×
        </button>
      </div>
      <div className="tunnel-editor-body">
        <label className="field-label">隧道类型</label>
        <div className="seg-grid-4" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
          {(
            [
              ['local', '本地转发', '本机端口 → 经 SSH → 远端目标'],
              ['remote', '远程转发', '远端端口 → 回连本机目标'],
              ['dynamic', '动态转发', '本机 SOCKS5 代理']
            ] as const
          ).map(([k, title, hint]) => (
            <button
              key={k}
              className={`btn ${draft.kind === k ? 'primary' : 'outline'}`}
              style={{ flexDirection: 'column', height: 'auto', padding: '8px 6px', textAlign: 'left', whiteSpace: 'normal' }}
              onClick={() => set({ kind: k as ForwardKind })}
            >
              <strong style={{ fontSize: 'var(--fs-sm)' }}>{title}</strong>
              <span style={{ fontSize: 'var(--fs-xs)', opacity: 0.85, lineHeight: 1.35 }}>{hint}</span>
            </button>
          ))}
        </div>

        <label className="field-label">名称（可选）</label>
        <input
          value={draft.name}
          placeholder={KIND_LABEL[draft.kind] + '隧道'}
          onChange={(e) => set({ name: e.target.value })}
        />

        <label className="field-label">SSH 服务器</label>
        <select value={draft.serverId} onChange={(e) => set({ serverId: e.target.value })}>
          {sshServers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.alias || `${s.username}@${s.host}`} · {s.host}
            </option>
          ))}
        </select>

        <div className="tunnel-form-grid">
          <div>
            <label className="field-label">{draft.kind === 'remote' ? '远端监听地址' : '本机监听地址'}</label>
            <input value={draft.bindAddr} onChange={(e) => set({ bindAddr: e.target.value })} placeholder="127.0.0.1" />
          </div>
          <div>
            <label className="field-label">监听端口</label>
            <input
              type="number"
              value={draft.bindPort}
              min={draft.kind === 'remote' ? 0 : 1}
              max={65535}
              onChange={(e) => set({ bindPort: Number(e.target.value) })}
            />
          </div>
        </div>

        {draft.kind !== 'dynamic' && (
          <div className="tunnel-form-grid">
            <div>
              <label className="field-label">{draft.kind === 'remote' ? '本机/目标地址' : '远端目标地址'}</label>
              <input value={draft.destHost} onChange={(e) => set({ destHost: e.target.value })} placeholder="127.0.0.1" />
            </div>
            <div>
              <label className="field-label">目标端口</label>
              <input
                type="number"
                value={draft.destPort}
                min={1}
                max={65535}
                onChange={(e) => set({ destPort: Number(e.target.value) })}
              />
            </div>
          </div>
        )}

        <label className="tunnel-check">
          <input type="checkbox" checked={!!draft.autoStart} onChange={(e) => set({ autoStart: e.target.checked })} />
          <span>应用启动时自动开启此隧道</span>
        </label>

        <button className="btn ghost sm tunnel-adv-toggle" onClick={() => setShowAdvanced((v) => !v)}>
          {showAdvanced ? '▾' : '▸'} 说明与示例
        </button>
        {showAdvanced && (
          <div className="tunnel-adv">
            {draft.kind === 'local' && (
              <p>
                例：数据库在远端内网 <code>10.0.0.5:3306</code>，本机工具连 <code>127.0.0.1:{draft.bindPort}</code> 即可。
                等价命令：<code>ssh -L {draft.bindAddr}:{draft.bindPort}:{draft.destHost}:{draft.destPort} user@host</code>
              </p>
            )}
            {draft.kind === 'remote' && (
              <p>
                例：把本机 Web <code>127.0.0.1:{draft.destPort}</code> 暴露到服务器的 <code>{draft.bindAddr}:{draft.bindPort}</code>。
                监听非 127.0.0.1 需要服务端开启 <code>GatewayPorts</code>；端口填 0 由服务端自动分配。
                等价命令：<code>ssh -R {draft.bindAddr}:{draft.bindPort}:{draft.destHost}:{draft.destPort} user@host</code>
              </p>
            )}
            {draft.kind === 'dynamic' && (
              <p>
                浏览器 / curl 使用 SOCKS5 代理 <code>{draft.bindAddr}:{draft.bindPort}</code>，流量经 SSH 服务器发出。
                等价命令：<code>ssh -D {draft.bindAddr}:{draft.bindPort} user@host</code>
              </p>
            )}
            <p className="tunnel-warn">监听 0.0.0.0 会让局域网其他设备访问该端口，请确认是预期行为。</p>
          </div>
        )}
      </div>

      <div className="tunnel-editor-foot">
        <button className="btn" onClick={onCancel}>
          取消
        </button>
        <div style={{ flex: 1 }} />
        <button
          className="btn outline"
          onClick={() => {
            const err = validate()
            if (err) {
              toast.error('无法保存', err)
              return
            }
            onSave(commit())
          }}
        >
          保存
        </button>
        <button
          className="btn primary"
          onClick={async () => {
            const err = validate()
            if (err) {
              toast.error('无法启动', err)
              return
            }
            await onStart(commit())
          }}
        >
          保存并启动
        </button>
      </div>
    </aside>
  )
}
