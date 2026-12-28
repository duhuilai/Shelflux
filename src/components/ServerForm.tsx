import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/stores/ui-store'
import { useServerStore, resolveJumpServer, serverDisplayTitle } from '@/stores/server-store'
import { useTabStore } from '@/stores/tab-store'
import { toast } from '@/stores/toast-store'
import { api, hasSSHAgent } from '@/lib/ipc'
import { hasOpenDialog } from '@/stores/dialog-store'
import { friendlyNetError } from '@/lib/errors'
import {
  hasAmbiguousLegacyCredentials,
  inferLegacyAuthMode,
  planAuthCredentials,
  type AuthCredentialPlan
} from '@/lib/server-auth'
import {
  PROTOCOL_DEFAULT_PORT,
  type CredentialFlags,
  type CredentialPatch,
  type HostKeyError,
  type Protocol,
  type ProxyKind,
  type Server,
  type ServerTunnel
} from '@/types'
import { TunnelEditor } from './TunnelEditor'

export function ServerForm() {
  const { serverFormOpen, editingServer, presetGroupId, closeServerForm, setSettingsOpen } = useAppStore()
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
  const [hostKeyError, setHostKeyError] = useState<HostKeyError | null>(null)
  const [portTouched, setPortTouched] = useState(false)
  const [tunnels, setTunnels] = useState<ServerTunnel[]>([])
  const [jumpServerId, setJumpServerId] = useState('')
  const [agentForwarding, setAgentForwarding] = useState(false)
  const [savedFlags, setSavedFlags] = useState<CredentialFlags | null>(null)
  const [credentialLoading, setCredentialLoading] = useState(false)
  const [legacyAuthAmbiguous, setLegacyAuthAmbiguous] = useState(false)
  const authTouchedRef = useRef(false)
  const [draftId, setDraftId] = useState(() => crypto.randomUUID())

  useEffect(() => {
    if (!serverFormOpen) {
      authTouchedRef.current = false
      setLegacyAuthAmbiguous(false)
      setDraftId(crypto.randomUUID())
      return
    }
    authTouchedRef.current = false
    setLegacyAuthAmbiguous(false)
    if (editingServer) {
      const s = editingServer
      setProtocol(s.protocol)
      setAlias(s.alias || '')
      setGroupId(s.groupId || '')
      setHost(s.host)
      setPort(s.port ? String(s.port) : '')
      setUsername(s.username)
      // 已保存秘密只在主进程安全存储中；表单永远从空输入开始。
      setPassword('')
      setAuthMode(s.authMode || 'password')
      setPrivateKey('')
      setPassphrase('')
      setDefaultLocalPath(s.defaultLocalPath || '')
      setDefaultRemotePath(s.defaultRemotePath || '')
      setProxyKind(s.proxy?.kind || 'none')
      setProxyHost(s.proxy?.host || '')
      setProxyPort(s.proxy?.port ? String(s.proxy.port) : '1080')
      setProxyUser(s.proxy?.username || '')
      setProxyPass('')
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
    if (!serverFormOpen || !editingServer) {
      setSavedFlags(null)
      setCredentialLoading(false)
      return
    }
    let active = true
    setCredentialLoading(true)
    api
      .credentialsFlags(editingServer.id)
      .then((flags) => {
        if (!active) return
        setSavedFlags(flags)
        if (!editingServer.authMode && !authTouchedRef.current) {
          const inferred = inferLegacyAuthMode(flags)
          if (inferred) setAuthMode(inferred)
          setLegacyAuthAmbiguous(hasAmbiguousLegacyCredentials(flags))
        }
      })
      .catch((err: unknown) => {
        if (!active) return
        setSavedFlags(null)
        toast.warn('无法读取凭据状态', err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (active) setCredentialLoading(false)
      })
    return () => {
      active = false
    }
  }, [serverFormOpen, editingServer])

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
      id: editingServer?.id || draftId,
      protocol,
      host: host.trim(),
      port: portNum,
      username: username.trim(),
      authMode,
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
              username: proxyUser || undefined
            },
      tunnels: tunnels.length ? tunnels : undefined
    }
  }

  /** 只提交用户本次新输入的秘密；切换认证模式时显式清理旧模式凭据。 */
  const buildCredentialPlan = (): AuthCredentialPlan => {
    const previousMode =
      editingServer?.authMode ||
      (editingServer && savedFlags ? inferLegacyAuthMode(savedFlags) : null)
    return planAuthCredentials({
      previousMode,
      currentMode: authMode,
      input: { password, privateKey, passphrase, proxyPassword: proxyPass },
      savedFlags,
      agentAvailable: hasSSHAgent()
    })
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

  const onSubmit = async () => {
    if (!validate()) return
    if (editingServer && credentialLoading) {
      toast.warn('凭据状态尚未读取完成，请稍后重试')
      return
    }
    const s = buildServer()
    try {
      const credentialPlan = buildCredentialPlan()
      if (credentialPlan.error) {
        toast.error('凭据不完整', credentialPlan.error)
        return
      }
      const patch = credentialPlan.patch
      if (Object.keys(patch).length) await api.credentialsSave(s.id, patch)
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
    } catch (err) {
      toast.error('保存失败', err instanceof Error ? err.message : String(err))
    }
  }

  const onClearCredentials = async () => {
    if (!editingServer) return
    try {
      const flags = await api.credentialsSave(editingServer.id, {
        password: null,
        privateKey: null,
        passphrase: null,
        proxyPassword: null
      })
      setSavedFlags(flags)
      setPassword('')
      setPrivateKey('')
      setPassphrase('')
      setProxyPass('')
      void api.poolInvalidateJump(editingServer.id).catch(() => {})
      toast.success('已清除已保存凭据')
    } catch (err) {
      toast.error('清除失败', err instanceof Error ? err.message : String(err))
    }
  }

  const onTest = async () => {
    if (!canTest || testing) return
    const credentialPlan = buildCredentialPlan()
    if (credentialPlan.error) {
      toast.error('凭据不完整', credentialPlan.error)
      return
    }
    setTesting(true)
    setHostKeyError(null)
    try {
      const s = buildServer()
      const jump = resolveJumpFor(s)
      if (s.jumpServerId && !jump) return
      const r = (await api.testConnection(s, jump, credentialPlan.patch)) as {
        success: boolean
        message: string
        fingerprint?: string | null
        hostKeyError?: HostKeyError
      }
      if (r.success) toast.success('连接成功', r.fingerprint ? `${r.message}\n${r.fingerprint}` : r.message)
      else if (r.hostKeyError?.kind === 'mismatch') {
        setHostKeyError(r.hostKeyError)
        toast.error('主机密钥冲突，连接已拒绝')
      } else toast.error('连接失败', friendlyNetError(r.message))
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

          {hostKeyError && (
            <div
              className="form-section"
              role="alert"
              style={{
                borderColor: 'var(--danger, #ef4444)',
                background: 'color-mix(in srgb, var(--danger, #ef4444) 8%, transparent)'
              }}
            >
              <div className="form-section-title" style={{ color: 'var(--danger, #ef4444)' }}>
                检测到主机密钥冲突
              </div>
              <p style={{ margin: '0 0 10px', lineHeight: 1.6 }}>
                为保护连接安全，本次连接已拒绝。请先向管理员核对服务器是否重装或更换了密钥，确认无误后再删除旧记录并重新连接。
              </p>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-sm)', lineHeight: 1.7, wordBreak: 'break-all' }}>
                <div>主机：{hostKeyError.host}:{hostKeyError.port}（{hostKeyError.keyType}）</div>
                <div>当前指纹：{hostKeyError.fingerprint}</div>
                <div>已保存指纹：{hostKeyError.storedFingerprint || '未知'}</div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    await api.copyToClipboard(hostKeyError.fingerprint)
                    toast.success('已复制当前指纹')
                  }}
                >
                  复制当前指纹
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    const diagnostic = [
                      `host=${hostKeyError.host}:${hostKeyError.port}`,
                      `keyType=${hostKeyError.keyType}`,
                      `presented=${hostKeyError.fingerprint}`,
                      `stored=${hostKeyError.storedFingerprint || 'unknown'}`,
                      `detectedAt=${new Date().toISOString()}`
                    ].join('\n')
                    await api.copyToClipboard(diagnostic)
                    toast.success('已复制诊断信息')
                  }}
                >
                  复制诊断信息
                </button>
                <button type="button" className="btn" onClick={() => setSettingsOpen(true, 'security')}>
                  打开安全设置
                </button>
              </div>
            </div>
          )}

          {showAuth && (
            <div className="form-section">
              <div className="form-section-title">认证</div>
              <div className="auth-seg">
                <button
                  type="button"
                  className={`btn ${authMode === 'password' ? 'active' : ''}`}
                  onClick={() => {
                    authTouchedRef.current = true
                    setLegacyAuthAmbiguous(false)
                    setAuthMode('password')
                  }}
                >
                  密码
                </button>
                <button
                  type="button"
                  className={`btn ${authMode === 'key' ? 'active' : ''}`}
                  onClick={() => {
                    authTouchedRef.current = true
                    setLegacyAuthAmbiguous(false)
                    setAuthMode('key')
                  }}
                >
                  私钥
                </button>
              </div>
              {legacyAuthAmbiguous && (
                <p className="form-hint" role="status">
                  该旧配置同时保存了密码和私钥，无法自动判断认证方式。请选择要使用的认证方式；保存后会清理另一种凭据。
                </p>
              )}
              {authMode === 'password' ? (
                <Field label="密码">
                  <div className="input-action-row">
                    <input
                      type={showPass ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={savedFlags?.password ? '已保存，留空保持不变' : '输入密码'}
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
                      placeholder={savedFlags?.privateKey ? '私钥已保存，留空保持不变' : '-----BEGIN OPENSSH PRIVATE KEY-----'}
                    />
                  </Field>
                  <Field label="私钥口令">
                    <input
                      type="password"
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder={savedFlags?.passphrase ? '口令已保存，留空保持不变' : '可选'}
                    />
                  </Field>
                </>
              )}
              {editingServer && (
                <div className="credential-status-row">
                  <span className="form-hint">
                    {credentialLoading
                      ? '正在读取凭据状态…'
                      : savedFlags?.available === false
                        ? '系统安全存储不可用，无法保存或读取凭据'
                        : savedFlags && (savedFlags.password || savedFlags.privateKey || savedFlags.passphrase)
                          ? '服务器凭据已加密保存在系统安全存储中'
                          : '尚未保存密码或私钥'}
                  </span>
                  {savedFlags && (savedFlags.password || savedFlags.privateKey || savedFlags.passphrase || savedFlags.proxyPassword) && (
                    <button type="button" className="btn" onClick={onClearCredentials}>
                      清除已保存凭据
                    </button>
                  )}
                </div>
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
                未粘贴或未保存私钥时，会尝试使用本机 SSH Agent 认证；勾选后还会把 Agent 转发给远端（远端 git/ssh 可继续使用本机会话密钥）。
                {hasSSHAgent() ? ' 当前已检测到可用 Agent。' : ' 当前未检测到可用 Agent。'}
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
                        placeholder={savedFlags?.proxyPassword ? '已保存，留空保持不变' : '可选'}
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
