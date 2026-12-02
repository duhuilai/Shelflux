import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/stores/ui-store'
import { useServerStore, resolveJumpServer, serverDisplayTitle } from '@/stores/server-store'
import { useTabStore } from '@/stores/tab-store'
import { toast } from '@/stores/toast-store'
import { api, hasSSHAgent } from '@/lib/ipc'
import { hasOpenDialog } from '@/stores/dialog-store'
import { friendlyNetError } from '@/lib/errors'
import { PROTOCOL_DEFAULT_PORT, type Protocol, type ProxyKind, type Server, type ServerTunnel } from '@/types'
import { TunnelEditor } from './TunnelEditor'

export function ServerForm() {
  const { serverFormOpen, editingServer, presetGroupId, closeServerForm } = useAppStore()
  const { addServer, updateServer, groups, servers } = useServerStore()

  const [protocol, setProtocol] = useState<Protocol>('ssh')
  const [alias, setAlias] = useState('')
  const [groupId, setGroupId] = useState<string>('')
  const [host, setHost] = useState('')
  const [port, setPort] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [authMode, setAuthMode] = useState<'password' | 'key'>('password')
  const [privateKey, setPrivateKey] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const [defaultLocalPath, setDefaultLocalPath] = useState('')
  const [defaultRemotePath, setDefaultRemotePath] = useState('')
  const [proxyKind, setProxyKind] = useState<ProxyKind>('none')
  const [proxyHost, setProxyHost] = useState('')
  const [proxyPort, setProxyPort] = useState('1080')
  const [proxyUser, setProxyUser] = useState('')
  const [proxyPass, setProxyPass] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [showProxyPass, setShowProxyPass] = useState(false)
  const [testing, setTesting] = useState(false)
  const [portTouched, setPortTouched] = useState(false)
  const [tunnels, setTunnels] = useState<ServerTunnel[]>([])
  const [jumpServerId, setJumpServerId] = useState('')
  const [agentForwarding, setAgentForwarding] = useState(false)

  useEffect(() => {
    if (!serverFormOpen) return
    if (editingServer) {
      const s = editingServer
      setProtocol(s.protocol)
      setAlias(s.alias || '')
      setGroupId(s.groupId || '')
      setHost(s.host)
      setPort(s.port ? String(s.port) : '')
      setUsername(s.username)
      setPassword(s.password || '')
      setAuthMode(s.privateKey ? 'key' : 'password')
      setPrivateKey(s.privateKey || '')
      setPassphrase(s.passphrase || '')
      setDefaultLocalPath(s.defaultLocalPath || '')
      setDefaultRemotePath(s.defaultRemotePath || '')
      setProxyKind(s.proxy?.kind || 'none')
      setProxyHost(s.proxy?.host || '')
      setProxyPort(s.proxy?.port ? String(s.proxy.port) : '1080')
      setProxyUser(s.proxy?.username || '')
      setProxyPass(s.proxy?.password || '')
      setTunnels(s.tunnels || [])
      setJumpServerId(s.jumpServerId || '')
      setAgentForwarding(!!s.agentForwarding)
      setPortTouched(true)
    } else {
      setProtocol('ssh')
      setAlias('')
      setGroupId(presetGroupId || '')
      setHost('')
      setPort('')
      setUsername('')
      setPassword('')
      setAuthMode('password')
      setPrivateKey('')
      setPassphrase('')
      setDefaultLocalPath('')
      setDefaultRemotePath('')
      setProxyKind('none')
      setProxyHost('')
      setProxyPort('1080')
      setProxyUser('')
      setProxyPass('')
      setTunnels([])
      setJumpServerId('')
      setAgentForwarding(false)
      setPortTouched(false)
    }
  }, [serverFormOpen, editingServer, presetGroupId])

  useEffect(() => {
    if (!serverFormOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || hasOpenDialog()) return
      e.stopPropagation()
      closeServerForm()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [serverFormOpen, closeServerForm])

  const canTest = host.trim() && username.trim()

  /** 跳板候选：其他已保存的 SSH 服务器（排除自身，暂不支持多级） */
  const jumpCandidates = useMemo(
    () => servers.filter((s) => s.protocol === 'ssh' && s.id !== editingServer?.id),
    [servers, editingServer]
  )

  const switchProtocol = (p: Protocol) => {
    const oldDefault = PROTOCOL_DEFAULT_PORT[protocol]
    const newDefault = PROTOCOL_DEFAULT_PORT[p]
    setProtocol(p)
    if (!portTouched || !port || Number(port) === oldDefault) {
      setPort(String(newDefault))
    }
  }

  const buildServer = (): Server => {
    const portNum = port ? Number(port) : 0
    const jumpCapable = protocol === 'ssh' || protocol === 'sftp'
    return {
      id: editingServer?.id || crypto.randomUUID(),
      protocol,
      host: host.trim(),
      port: portNum,
      username: username.trim(),
      password: authMode === 'password' ? password : undefined,
      privateKey: authMode === 'key' ? privateKey : undefined,
      passphrase: authMode === 'key' ? passphrase : undefined,
      alias: alias.trim() || undefined,
      defaultLocalPath: protocol === 'sftp' ? defaultLocalPath || undefined : undefined,
      defaultRemotePath: protocol === 'sftp' ? defaultRemotePath || undefined : undefined,
      groupId: groupId || null,
      jumpServerId: jumpCapable && jumpServerId ? jumpServerId : undefined,
      agentForwarding: jumpCapable && agentForwarding ? true : undefined,
      proxy:
        proxyKind === 'none'
          ? { kind: 'none', host: '', port: 1080 }
          : {
              kind: proxyKind,
              host: proxyHost.trim(),
              port: Number(proxyPort) || 1080,
              username: proxyUser || undefined,
              password: proxyPass || undefined
            },
      tunnels: tunnels.length ? tunnels : undefined
    }
  }

  const validate = (): boolean => {
    if (!host.trim() || !username.trim()) {
      toast.error('请填写主机和用户名')
      return false
    }
    if (proxyKind !== 'none') {
      if (!proxyHost.trim()) {
        toast.error('请填写代理主机')
        return false
      }
      const pp = Number(proxyPort)
      if (!pp || pp < 1 || pp > 65535) {
        toast.error('代理端口需在 1–65535 之间')
        return false
      }
    }
    if (jumpServerId) {
      const r = resolveJumpServer(servers, buildServer())
      if (r && 'error' in r) {
        toast.error(r.error)
        return false
      }
    }
    return true
  }

  /** 解析跳板服务器完整对象；配置了跳板但解析失败时提示并返回 undefined */
  const resolveJumpFor = (s: Server): Server | undefined => {
    const r = resolveJumpServer(servers, s)
    if (!r) return undefined
    if ('error' in r) {
      toast.error('跳板配置无效', r.error)
      return undefined
    }
    return r.jump
  }

  /**
   * 已打开会话存在时，保存服务器配置需要即时对齐隧道：
   * 删除的停止、新增/变更的按 session 模式拉起；不改引用计数。
   */
  const syncOpenSessions = (next: Server) => {
    if (!editingServer) return
    const open = useTabStore
      .getState()
      .tabs.filter((t) => (t.kind === 'ssh' || t.kind === 'sftp') && t.server.id === next.id)
    if (!open.length) return
    const before = new Map((editingServer.tunnels || []).map((t) => [t.id, t]))
    const after = new Map((next.tunnels || []).map((t) => [t.id, t]))
    for (const id of before.keys()) {
      if (!after.has(id)) void api.forwardStop(id).catch(() => {})
    }
    for (const [id, t] of after) {
      const prev = before.get(id)
      const isSession = (t.mode ?? 'session') === 'session'
      if (!isSession) {
        if (prev && (prev.mode ?? 'session') === 'session') void api.forwardStop(id).catch(() => {})
        continue
      }
      if (!prev || JSON.stringify(prev) !== JSON.stringify(t)) {
        void api.forwardStart(next, t, 'session').catch(() => {})
      }
    }
  }

  const onSubmit = () => {
    if (!validate()) return
    const s = buildServer()
    if (editingServer) {
      updateServer(s)
      syncOpenSessions(s)
      // 若该服务器被其他连接当作跳板，关闭经旧凭据建立的目标连接
      void api.poolInvalidateJump(s.id).catch(() => {})
      toast.success('已保存服务器')
    } else {
      addServer(s)
      toast.success('已创建服务器')
    }
    closeServerForm()
  }

  const onTest = async () => {
    if (!canTest || testing) return
    setTesting(true)
    try {
      const s = { ...buildServer(), id: '__test__' }
      const jump = resolveJumpFor(s)
      if (s.jumpServerId && !jump) return
      const r = (await api.testConnection(s, jump)) as {
        success: boolean
        message: string
        fingerprint?: string | null
      }
      if (r.success) toast.success('连接成功', r.fingerprint ? `${r.message}\n${r.fingerprint}` : r.message)
      else toast.error('连接失败', friendlyNetError(r.message))
    } catch (err) {
      toast.error('连接失败', friendlyNetError(err instanceof Error ? err.message : String(err)))
    } finally {
      setTesting(false)
    }
  }

  if (!serverFormOpen) return null
  const showAuth = protocol !== 'telnet' && protocol !== 'rlogin'
  const showPaths = protocol === 'sftp'
  const showTunnels = protocol === 'ssh' || protocol === 'sftp'

  return (
    <div className="modal-overlay">
      <div className="modal server-form" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">{editingServer ? '编辑服务器' : '新建服务器'}</div>
        <div className="modal-body">
          <div className="form-section">
            <div className="form-section-title">连接</div>
            <div className="seg-grid-4">
              {(
                [
                  ['ssh', 'SSH'],
                  ['sftp', 'SFTP'],
                  ['telnet', 'Telnet'],
                  ['rlogin', 'Rlogin']
                ] as const
              ).map(([p, label]) => (
                <button
                  key={p}
                  type="button"
                  className={`btn ${protocol === p ? 'primary' : ''}`}
                  onClick={() => switchProtocol(p)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="form-grid-2">
              <Field label="别名">
                <input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="生产服务器" />
              </Field>
              <Field label="分组">
                <select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  <option value="">未分组</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="form-grid-host">
              <Field label="主机 *">
                <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.10 或 example.com" />
              </Field>
              <Field label="端口">
                <input
                  type="number"
                  value={port}
                  onChange={(e) => {
                    setPort(e.target.value)
                    setPortTouched(true)
                  }}
                  placeholder={String(PROTOCOL_DEFAULT_PORT[protocol])}
                />
              </Field>
            </div>
            <Field label="用户名 *">
              <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="root" />
            </Field>
            {showTunnels && (
              <Field label="跳板服务器">
                <select value={jumpServerId} onChange={(e) => setJumpServerId(e.target.value)}>
                  <option value="">无（直连）</option>
                  {jumpCandidates.map((s) => (
                    <option key={s.id} value={s.id}>
                      {`${serverDisplayTitle(s)} · ${s.host}`}
                    </option>
                  ))}
                </select>
                <p className="form-hint">
                  经跳板 direct-tcpip 转发到本机目标；跳板使用它自己的凭据与代理配置，暂不支持多级跳板
                </p>
              </Field>
            )}
          </div>

          {showAuth && (
            <div className="form-section">
              <div className="form-section-title">认证</div>
              <div className="auth-seg">
                <button
                  type="button"
                  className={`btn ${authMode === 'password' ? 'active' : ''}`}
                  onClick={() => setAuthMode('password')}
                >
                  密码
                </button>
                <button
                  type="button"
                  className={`btn ${authMode === 'key' ? 'active' : ''}`}
                  onClick={() => setAuthMode('key')}
                >
                  私钥
                </button>
              </div>
              {authMode === 'password' ? (
                <Field label="密码">
                  <div className="input-action-row">
                    <input
                      type={showPass ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="可选，回车或点击创建"
                    />
                    <button className="btn" type="button" onClick={() => setShowPass((v) => !v)}>
                      {showPass ? '隐藏' : '显示'}
                    </button>
                  </div>
                </Field>
              ) : (
                <>
                  <Field label="私钥（PEM）">
                    <textarea
                      rows={4}
                      value={privateKey}
                      onChange={(e) => setPrivateKey(e.target.value)}
                      placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    />
                  </Field>
                  <Field label="私钥口令">
                    <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} placeholder="可选" />
                  </Field>
                </>
              )}
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer', marginTop: 10 }}>
                <input
                  type="checkbox"
                  checked={agentForwarding}
                  onChange={(e) => setAgentForwarding(e.target.checked)}
                />
                转发本地 SSH Agent
              </label>
              <p className="form-hint">
                使用本机 ssh-agent 中的密钥认证，并把 agent 转发给远端（远端 git/ssh 可继续用本机会话密钥）；
                未检测到 SSH Agent 时会提示但不影响连接{hasSSHAgent() ? '' : '（当前环境缺少 SSH_AUTH_SOCK）'}
              </p>
            </div>
          )}

          {showPaths && (
            <div className="form-section">
              <div className="form-section-title">默认路径</div>
              <div className="form-grid-2">
                <Field label="本地">
                  <input value={defaultLocalPath} onChange={(e) => setDefaultLocalPath(e.target.value)} placeholder="/Users/me" />
                </Field>
                <Field label="远端">
                  <input value={defaultRemotePath} onChange={(e) => setDefaultRemotePath(e.target.value)} placeholder="/var/www" />
                </Field>
              </div>
            </div>
          )}

          <div className="form-section">
            <div className="form-section-title">代理</div>
            <Field label="类型">
              <select value={proxyKind} onChange={(e) => setProxyKind(e.target.value as ProxyKind)}>
                <option value="none">不使用代理（直连）</option>
                <option value="http">HTTP CONNECT</option>
                <option value="socks5">SOCKS5</option>
              </select>
            </Field>
            {proxyKind !== 'none' && (
              <div className="proxy-fields">
                <div className="form-grid-host">
                  <Field label="代理主机 *">
                    <input value={proxyHost} onChange={(e) => setProxyHost(e.target.value)} placeholder="127.0.0.1" />
                  </Field>
                  <Field label="端口">
                    <input type="number" value={proxyPort} onChange={(e) => setProxyPort(e.target.value)} />
                  </Field>
                </div>
                <div className="form-grid-2">
                  <Field label="代理用户名">
                    <input value={proxyUser} onChange={(e) => setProxyUser(e.target.value)} placeholder="可选" />
                  </Field>
                  <Field label="代理密码">
                    <div className="input-action-row">
                      <input
                        type={showProxyPass ? 'text' : 'password'}
                        value={proxyPass}
                        onChange={(e) => setProxyPass(e.target.value)}
                        placeholder="可选"
                      />
                      <button className="btn" type="button" onClick={() => setShowProxyPass((v) => !v)}>
                        {showProxyPass ? '隐藏' : '显示'}
                      </button>
                    </div>
                  </Field>
                </div>
                <p className="form-hint">终端、SFTP、端口转发都会先经该代理再连接目标服务器</p>
              </div>
            )}
          </div>

          {showTunnels && (
            <div className="form-section">
              <div className="form-section-title">SSH 隧道</div>
              <p className="form-hint" style={{ marginBottom: 8 }}>
                绑定到此连接的隧道：打开该服务器的 Shell / SFTP 时自动建立，最后一个页签关闭时自动收回。
              </p>
              <TunnelEditor value={tunnels} onChange={setTunnels} />
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button
            className="btn"
            onClick={onTest}
            disabled={!canTest || testing}
            title={canTest ? undefined : '请先填写主机和用户名'}
          >
            {testing ? '测试中…' : '测试连接'}
          </button>
          <div className="spacer" />
          <button className="btn outline" onClick={closeServerForm}>
            取消
          </button>
          <button className="btn primary" onClick={onSubmit}>
            {editingServer ? '保存' : '创建'}
          </button>
        </div>
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="form-row">
      <span className="field-label">{label}</span>
      {children}
    </div>
  )
}
