import { useEffect, useMemo, useRef, useState } from 'react'
import { useServerStore, serverDisplayTitle } from '@/stores/server-store'
import { useAppStore, useForwardStore } from '@/stores/ui-store'
import { useTabStore, defaultKindForProtocol } from '@/stores/tab-store'
import { askConfirm, askPrompt } from '@/stores/dialog-store'
import { toast } from '@/stores/toast-store'
import { showContextMenu } from '@/stores/context-menu-store'
import { LogoMark } from '@/components/LogoMark'
import { SvgIcon } from '@/components/QuickCommands'
import { api } from '@/lib/ipc'
import type { Server } from '@/types'
import './Sidebar.css'

export function Sidebar() {
  const {
    groups,
    servers,
    removeServer,
    removeGroup,
    renameGroup,
    toggleGroup,
    addGroup,
    setAlias,
    moveServer,
    mergeImport
  } = useServerStore()
  const openServerForm = useAppStore((s) => s.openServerForm)
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen)
  const setQuickCommandsOpen = useAppStore((s) => s.setQuickCommandsOpen)
  const setForwardOpen = useAppStore((s) => s.setForwardOpen)
  const runningTunnels = useForwardStore((s) => Object.values(s.runtimes).filter((r) => r.state === 'running').length)
  const openTab = useTabStore((s) => s.openTab)
  const tabs = useTabStore((s) => s.tabs)
  const activeTabId = useTabStore((s) => s.activeId)
  const [q, setQ] = useState('')
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null)
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null)
  const [editingAliasId, setEditingAliasId] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState<string | null>(null)
  const [insertBefore, setInsertBefore] = useState<{ serverId: string; before: boolean } | null>(null)
  const rowRefs = useRef(new Map<string, HTMLDivElement>())

  const filtered = useMemo(() => {
    const key = q.trim().toLowerCase()
    if (!key) return { groups, servers }
    // 搜索分组名时展示该组全部服务器；搜索服务器时也要保留其所属分组，
    // 否则「匹配的服务器在分组里」会被分组过滤直接吞掉。
    const s = servers.filter((x) => {
      const groupName = groups.find((g) => g.id === x.groupId)?.name.toLowerCase() ?? ''
      return (
        x.host.toLowerCase().includes(key) ||
        (x.username || '').toLowerCase().includes(key) ||
        (x.alias || '').toLowerCase().includes(key) ||
        groupName.includes(key)
      )
    })
    const g = groups.filter(
      (x) => x.name.toLowerCase().includes(key) || s.some((sv) => sv.groupId === x.id)
    )
    return { groups: g, servers: s }
  }, [q, groups, servers])

  // 选中与「已连接」解耦：单击即选中；切换活动页签时，让选中项跟随该页签的服务器。
  const activeServerId = tabs.find((t) => t.id === activeTabId)?.server.id ?? null
  useEffect(() => {
    if (activeServerId) setSelectedServerId(activeServerId)
  }, [activeServerId])
  const selectedId = selectedServerId ?? activeServerId

  const ungrouped = useMemo(() => filtered.servers.filter((s) => !s.groupId), [filtered.servers])
  // 与渲染保持完全一致的可导航行顺序：跳过的分组不算，折叠分组内的服务器不算。
  const visibleGroups = useMemo(() => {
    const key = q.trim().toLowerCase()
    return filtered.groups
      .map((group) => ({ group, items: filtered.servers.filter((s) => s.groupId === group.id) }))
      .filter(({ group, items }) => !(key && !group.name.toLowerCase().includes(key) && !items.length))
  }, [q, filtered])
  const visibleServerIds = useMemo(() => {
    const ids: string[] = []
    for (const { group, items } of visibleGroups) {
      if (!group.collapsed) ids.push(...items.map((s) => s.id))
    }
    ids.push(...ungrouped.map((s) => s.id))
    return ids
  }, [visibleGroups, ungrouped])
  // Roving tabindex：整个列表只有一个 Tab 停靠点；选中项不可见时回落到首个可见行。
  const tabStopId =
    selectedId && visibleServerIds.includes(selectedId) ? selectedId : visibleServerIds[0] ?? null
  const empty = !groups.length && !servers.length

  const focusServerRow = (id: string) => {
    setSelectedServerId(id)
    const el = rowRefs.current.get(id)
    if (!el) return
    el.focus({ preventScroll: true })
    el.scrollIntoView({ block: 'nearest' })
  }

  const onRowNavKey = (id: string, key: string) => {
    const ids = visibleServerIds
    if (!ids.length) return
    const idx = ids.indexOf(id)
    let next = idx
    if (key === 'ArrowDown') next = idx < 0 ? 0 : Math.min(ids.length - 1, idx + 1)
    else if (key === 'ArrowUp') next = idx <= 0 ? 0 : idx - 1
    else if (key === 'Home') next = 0
    else if (key === 'End') next = ids.length - 1
    const target = ids[next]
    if (target) focusServerRow(target)
  }

  const openWith = (server: Server, kind: 'shell' | 'sftp', forceNew = false) => {
    if (kind === 'sftp') {
      if (server.protocol !== 'ssh' && server.protocol !== 'sftp') {
        toast.warn('该协议不支持 SFTP')
        return
      }
      openTab(server, 'sftp', { forceNew })
    } else {
      openTab(server, defaultKindForProtocol(server.protocol === 'sftp' ? 'ssh' : server.protocol), {
        forceNew
      })
    }
  }

  const onServerContext = (e: React.MouseEvent, server: Server) => {
    const canSftp = server.protocol === 'ssh' || server.protocol === 'sftp'
    showContextMenu(e, [
      {
        label: '打开方式',
        submenu: [
          { label: 'Shell', action: () => openWith(server, 'shell') },
          ...(canSftp ? [{ label: 'SFTP', action: () => openWith(server, 'sftp') }] : [])
        ]
      },
      ...(canSftp
        ? [
            {
              label: '新建 SFTP 窗口',
              action: () => openWith(server, 'sftp', true)
            }
          ]
        : []),
      { divider: true },
      { label: '编辑', action: () => openServerForm(server, server.groupId ?? null) },
      { label: '设置别名', action: () => setEditingAliasId(server.id) },
      { divider: true },
      {
        label: '删除',
        danger: true,
        action: async () => {
          const title = serverDisplayTitle(server)
          const ok = await askConfirm({
            title: '删除服务器',
            message: `确定要删除服务器「${title}」吗？此操作不可撤销。`,
            confirmText: '删除',
            danger: true
          })
          if (ok) {
            removeServer(server.id)
            toast.success('已删除服务器')
          }
        }
      }
    ])
  }

  const onGroupContext = (e: React.MouseEvent, id: string, name: string) => {
    showContextMenu(e, [
      { label: '在此分组添加服务器', action: () => openServerForm(null, id) },
      { label: '重命名', action: () => setEditingGroupId(id) },
      { divider: true },
      {
        label: '删除分组',
        danger: true,
        action: async () => {
          const ok = await askConfirm({
            title: '删除分组',
            message: `确定要删除分组「${name}」吗？分组内的服务器会移到顶层。`,
            confirmText: '删除',
            danger: true
          })
          if (ok) {
            removeGroup(id)
            toast.success('已删除分组')
          }
        }
      }
    ])
  }

  const onExport = async () => {
    const includeSecrets = await askConfirm({
      title: '导出选项',
      message: '是否包含密码和私钥？\n包含敏感信息的导出文件请妥善保管。',
      confirmText: '包含密码',
      cancelText: '不包含'
    })
    const withSecrets = includeSecrets
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      groups,
      servers: servers.map((s) =>
        withSecrets ? s : { ...s, password: undefined, privateKey: undefined, passphrase: undefined }
      )
    }
    const d = new Date()
    const name = `shelflux-export-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`
    const path = await api.saveExportFile(name)
    if (!path) return
    await api.writeJsonFile(path, payload)
    toast.success('导出成功', name)
  }

  const onImport = async () => {
    const path = await api.selectImportFile()
    if (!path) return
    try {
      const data = await api.readJsonFile<{ version: number; groups: unknown[]; servers: unknown[] }>(path)
      if (data.version !== 1) {
        toast.error('不支持的导入文件版本')
        return
      }
      if (!Array.isArray(data.groups) || !Array.isArray(data.servers)) {
        toast.error('导入文件格式错误')
        return
      }
      const ok = await askConfirm({
        title: '导入服务器',
        message: `将合并 ${data.groups.length} 个分组、${data.servers.length} 个服务器到当前列表`,
        confirmText: '导入'
      })
      if (!ok) return
      const r = mergeImport(data as never)
      toast.success('导入完成', `新增分组 ${r.groups}，服务器 ${r.servers}`)
    } catch (err) {
      toast.error('导入失败', err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <div className="sidebar-brand-mark">
          <LogoMark size={34} radius={10} />
        </div>
        <div className="sidebar-brand-text">
          <div className="sidebar-brand-name">Shelflux</div>
          <div className="sidebar-brand-sub">远程连接</div>
        </div>
      </div>

      <div className="sidebar-search">
        <span className="sidebar-search-icon" aria-hidden>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
          </svg>
        </span>
        <input
          placeholder="搜索服务器…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          spellCheck={false}
        />
      </div>

      <button
        className="sidebar-new-btn"
        onClick={async () => {
          const name = await askPrompt({ title: '新建分组', message: '请输入分组名称', defaultValue: '新分组' })
          if (name !== null) {
            addGroup(name)
            toast.success('已创建分组')
          }
        }}
      >
        <span>+</span> 新建分组
      </button>

      <div className="sidebar-list">
        {empty ? (
          <div className="sidebar-empty">
            <div className="empty-logo">
              <LogoMark size={64} radius={18} />
            </div>
            <div className="sidebar-empty-title">暂无服务器</div>
            <div className="sidebar-empty-desc">添加你的第一台服务器开始连接</div>
            <button className="btn primary" onClick={() => openServerForm()}>
              新建服务器
            </button>
          </div>
        ) : (
          <>
            {visibleGroups.map(({ group: g, items }) => {
              return (
                <div key={g.id} className="sidebar-group-block">
                  <div
                    className={`sidebar-group ${dragOver === g.id ? 'drag-over' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-expanded={!g.collapsed}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        if (editingGroupId !== g.id) toggleGroup(g.id)
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault()
                      setDragOver(g.id)
                    }}
                    onDragLeave={() => setDragOver((d) => (d === g.id ? null : d))}
                    onDrop={(e) => {
                      e.preventDefault()
                      setDragOver(null)
                      try {
                        const raw = e.dataTransfer.getData('application/x-shelflux-server')
                        if (raw) moveServer(JSON.parse(raw).id, g.id)
                      } catch {
                        /* ignore */
                      }
                    }}
                    onContextMenu={(e) => onGroupContext(e, g.id, g.name)}
                    onClick={() => {
                      if (editingGroupId !== g.id) toggleGroup(g.id)
                    }}
                  >
                    <span className={`sidebar-caret ${g.collapsed ? '' : 'open'}`}>▸</span>
                    <span className="sidebar-group-icon">▣</span>
                    {editingGroupId === g.id ? (
                      <input
                        className="sidebar-inline-input"
                        autoFocus
                        defaultValue={g.name}
                        onFocus={(e) => e.target.select()}
                        onBlur={(e) => {
                          const v = e.target.value.trim()
                          if (v && v !== g.name) renameGroup(g.id, v)
                          setEditingGroupId(null)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                          if (e.key === 'Escape') setEditingGroupId(null)
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : (
                      <span className="sidebar-group-name">{g.name}</span>
                    )}
                    <span className="sidebar-count">{items.length}</span>
                  </div>
                  {!g.collapsed &&
                    items.map((s) => (
                      <ServerRow
                        key={s.id}
                        server={s}
                        selected={selectedId === s.id}
                        tabStop={tabStopId === s.id}
                        registerRef={(el) => {
                          if (el) rowRefs.current.set(s.id, el)
                          else rowRefs.current.delete(s.id)
                        }}
                        onNavKey={(key) => onRowNavKey(s.id, key)}
                        onSelect={() => setSelectedServerId(s.id)}
                        editing={editingAliasId === s.id}
                        onEditAlias={(v) => {
                          setAlias(s.id, v)
                          setEditingAliasId(null)
                        }}
                        onContext={(e) => {
                          setSelectedServerId(s.id)
                          onServerContext(e, s)
                        }}
                        onDoubleClick={() => {
                          setSelectedServerId(s.id)
                          openWith(s, s.protocol === 'sftp' ? 'sftp' : 'shell')
                        }}
                        onDragOverItem={(before) => {
                          setInsertBefore({ serverId: s.id, before })
                          setDragOver(g.id)
                        }}
                        onDropItem={(dragId) => {
                          setInsertBefore(null)
                          setDragOver(null)
                          if (dragId === s.id) return
                          const groupServers = servers.filter((x) => x.groupId === g.id)
                          const idx = groupServers.findIndex((x) => x.id === s.id)
                          moveServer(dragId, g.id, insertBefore?.before ? idx : idx + 1)
                        }}
                        insertLine={insertBefore && insertBefore.serverId === s.id ? insertBefore.before : null}
                      />
                    ))}
                </div>
              )
            })}
            {ungrouped.length > 0 && (
              <div className="sidebar-group-block">
                {ungrouped.map((s) => (
                  <ServerRow
                    key={s.id}
                    server={s}
                    selected={selectedId === s.id}
                    tabStop={tabStopId === s.id}
                    registerRef={(el) => {
                      if (el) rowRefs.current.set(s.id, el)
                      else rowRefs.current.delete(s.id)
                    }}
                    onNavKey={(key) => onRowNavKey(s.id, key)}
                    onSelect={() => setSelectedServerId(s.id)}
                    editing={editingAliasId === s.id}
                    onEditAlias={(v) => {
                      setAlias(s.id, v)
                      setEditingAliasId(null)
                    }}
                    onContext={(e) => {
                      setSelectedServerId(s.id)
                      onServerContext(e, s)
                    }}
                    onDoubleClick={() => {
                      setSelectedServerId(s.id)
                      openWith(s, s.protocol === 'sftp' ? 'sftp' : 'shell')
                    }}
                    onDragOverItem={(before) => setInsertBefore({ serverId: s.id, before })}
                    onDropItem={(dragId) => {
                      setInsertBefore(null)
                      if (dragId === s.id) return
                      const groupServers = servers.filter((x) => !x.groupId)
                      const idx = groupServers.findIndex((x) => x.id === s.id)
                      moveServer(dragId, null, insertBefore?.before ? idx : idx + 1)
                    }}
                    insertLine={insertBefore && insertBefore.serverId === s.id ? insertBefore.before : null}
                  />
                ))}
              </div>
            )}
            {q && !filtered.groups.length && !filtered.servers.length && (
              <div className="sidebar-no-result">未找到匹配的服务器</div>
            )}
          </>
        )}
      </div>

      <div className="sidebar-footer">
        <button className="btn ghost sm" onClick={onImport}>
          导入
        </button>
        <button className="btn ghost sm" onClick={onExport}>
          导出
        </button>
        <div className="spacer" />
        <button
          className="icon-btn"
          onClick={() => setQuickCommandsOpen(true)}
          title="快捷命令 (Ctrl/Cmd + K)"
          aria-label="快捷命令"
        >
          <SvgIcon id="qc-i-terminal" size={14} />
        </button>
        <button
          className="btn ghost sm sidebar-tunnel-btn"
          onClick={() => setForwardOpen(true)}
          title="SSH 隧道 (Ctrl/Cmd + Shift + L)"
        >
          <span className={`status-dot ${runningTunnels > 0 ? 'connected' : ''}`} />
          隧道{runningTunnels > 0 ? ` · ${runningTunnels}` : ''}
        </button>
        <button
          className="btn ghost sm"
          onClick={() => setSettingsOpen(true)}
          title="设置 (Ctrl/Cmd + ,)"
        >
          ⚙ 设置
        </button>
      </div>
    </aside>
  )
}

function ServerRow({
  server,
  selected,
  tabStop,
  registerRef,
  onNavKey,
  onSelect,
  editing,
  onEditAlias,
  onContext,
  onDoubleClick,
  onDragOverItem,
  onDropItem,
  insertLine
}: {
  server: Server
  selected: boolean
  tabStop: boolean
  registerRef: (el: HTMLDivElement | null) => void
  onNavKey: (key: string) => void
  onSelect: () => void
  editing: boolean
  onEditAlias: (v: string) => void
  onContext: (e: React.MouseEvent) => void
  onDoubleClick: () => void
  onDragOverItem: (before: boolean) => void
  onDropItem: (dragId: string) => void
  insertLine: boolean | null
}) {
  const title = serverDisplayTitle(server)
  const port = server.port && server.port > 0 ? server.port : '默认'
  return (
    <div
      className={`sidebar-server ${selected ? 'selected' : ''} ${insertLine === true ? 'insert-before' : ''} ${insertLine === false ? 'insert-after' : ''}`}
      role="button"
      ref={registerRef}
      tabIndex={tabStop ? 0 : -1}
      aria-label={`${title} ${server.username}@${server.host}`}
      aria-keyshortcuts="ArrowUp ArrowDown Home End"
      aria-current={selected ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      data-server-id={server.id}
      onClick={onSelect}
      onFocus={onSelect}
      onKeyDown={(e) => {
        // 行内输入框（如别名编辑）保留自己的方向键、空格与回车行为
        if (e.target !== e.currentTarget) return
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
          e.preventDefault()
          e.stopPropagation()
          onNavKey(e.key)
          return
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onDoubleClick()
        }
      }}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-shelflux-server', JSON.stringify({ id: server.id }))
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={(e) => {
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        onDragOverItem(e.clientY < rect.top + rect.height / 2)
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        try {
          const raw = e.dataTransfer.getData('application/x-shelflux-server')
          if (raw) onDropItem(JSON.parse(raw).id)
        } catch {
          /* ignore */
        }
      }}
      onContextMenu={onContext}
      onDoubleClick={onDoubleClick}
      title={`双击连接 ${server.host}:${port}`}
    >
      <span className="sidebar-drag" aria-hidden>
        ⋮⋮
      </span>
      <span className={`sidebar-server-dot ${server.protocol}`} />
      {editing ? (
        <input
          className="sidebar-inline-input"
          autoFocus
          defaultValue={server.alias || ''}
          placeholder="设置别名"
          onFocus={(e) => e.target.select()}
          onBlur={(e) => onEditAlias(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            if (e.key === 'Escape') onEditAlias(server.alias || '')
          }}
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <span className="sidebar-server-name">{title}</span>
      )}
      <span className={`badge ${server.protocol}`}>{server.protocol}</span>
    </div>
  )
}
