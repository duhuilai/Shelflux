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

const SERVER_DRAG_MIME = 'application/x-shelflux-server'
const GROUP_DRAG_MIME = 'application/x-shelflux-group'

function dragHasType(e: React.DragEvent, mime: string): boolean {
  const types = e.dataTransfer?.types
  if (!types) return false
  return Array.from(types as ArrayLike<string>).includes(mime)
}

function readDragId(e: React.DragEvent, mime: string): string | null {
  try {
    const raw = e.dataTransfer?.getData(mime)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { id?: unknown }
    return typeof parsed.id === 'string' && parsed.id ? parsed.id : null
  } catch {
    return null
  }
}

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
    moveGroup,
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
  const [draggingGroupId, setDraggingGroupId] = useState<string | null>(null)
  const [groupDropHint, setGroupDropHint] = useState<{ id: string; before: boolean } | null>(null)
  const rowRefs = useRef(new Map<string, HTMLDivElement>())
  const groupRefs = useRef(new Map<string, HTMLDivElement>())
  const draggingGroupRef = useRef<string | null>(null)
  const suppressGroupClickRef = useRef(false)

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

  const finishDragClickGuard = () => {
    window.setTimeout(() => {
      suppressGroupClickRef.current = false
    }, 0)
  }

  const focusGroup = (id: string) => {
    requestAnimationFrame(() => {
      const el = groupRefs.current.get(id)
      if (!el) return
      el.focus({ preventScroll: true })
      el.scrollIntoView({ block: 'nearest' })
    })
  }

  // 只在当前可见分组之间移动一步；隐藏分组保持原有相对顺序。
  const moveVisibleGroup = (id: string, step: -1 | 1): boolean => {
    const index = visibleGroups.findIndex(({ group }) => group.id === id)
    if (index < 0) return false
    const target = visibleGroups[index + step]?.group
    if (!target) return false
    moveGroup(id, target.id, step < 0)
    return true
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
            try {
              await removeServer(server.id)
              toast.success('已删除服务器')
            } catch (err) {
              toast.error('删除失败', err instanceof Error ? err.message : String(err))
            }
          }
        }
      }
    ])
  }

  const onGroupContext = (e: React.MouseEvent, id: string, name: string, visibleIndex: number) => {
    const canMoveUp = visibleIndex > 0
    const canMoveDown = visibleIndex < visibleGroups.length - 1
    showContextMenu(e, [
      {
        label: '上移分组',
        disabled: !canMoveUp,
        title: canMoveUp ? '与上一个分组交换位置（Alt+↑）' : '已在分组列表顶部',
        hint: 'Alt+↑',
        action: () => {
          moveVisibleGroup(id, -1)
        }
      },
      {
        label: '下移分组',
        disabled: !canMoveDown,
        title: canMoveDown ? '与下一个分组交换位置（Alt+↓）' : '已在分组列表底部',
        hint: 'Alt+↓',
        action: () => {
          moveVisibleGroup(id, 1)
        }
      },
      { divider: true },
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
    try {
      const result = await api.serversExport(groups, servers, withSecrets)
      if (result.cancelled) return
      toast.success(
        '导出成功',
        `${result.groups ?? 0} 个分组，${result.servers ?? 0} 个服务器${result.includeSecrets ? '（含凭据）' : ''}`
      )
    } catch (err) {
      toast.error('导出失败', err instanceof Error ? err.message : String(err))
    }
  }

  const onImport = async () => {
    const proceed = await askConfirm({
      title: '导入服务器',
      message: '选择配置文件后，将把其中新增的分组和服务器合并到当前列表。是否继续？',
      confirmText: '选择文件'
    })
    if (!proceed) return
    try {
      const imported = await api.serversImport(
        groups.map((g) => g.id),
        servers.map((s) => s.id)
      )
      if (imported.cancelled) return
      const r = mergeImport({ groups: imported.groups, servers: imported.servers })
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
            {visibleGroups.map(({ group: g, items }, visibleIndex) => {
              const dropHint = groupDropHint?.id === g.id ? groupDropHint.before : null
              return (
                <div key={g.id} className="sidebar-group-block">
                  <div
                    ref={(el) => {
                      if (el) groupRefs.current.set(g.id, el)
                      else groupRefs.current.delete(g.id)
                    }}
                    className={`sidebar-group ${dragOver === g.id ? 'drag-over' : ''} ${draggingGroupId === g.id ? 'dragging' : ''} ${dropHint === true ? 'insert-before' : ''} ${dropHint === false ? 'insert-after' : ''}`}
                    role="button"
                    tabIndex={0}
                    data-group-id={g.id}
                    aria-expanded={!g.collapsed}
                    aria-label={`${g.name}，${items.length} 个服务器`}
                    aria-keyshortcuts="Enter Space Alt+ArrowUp Alt+ArrowDown"
                    title="拖动调整分组顺序；右键可上移/下移"
                    draggable={editingGroupId !== g.id}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return
                      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                        e.preventDefault()
                        e.stopPropagation()
                        if (editingGroupId !== g.id && moveVisibleGroup(g.id, e.key === 'ArrowUp' ? -1 : 1)) {
                          focusGroup(g.id)
                        }
                        return
                      }
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        if (editingGroupId !== g.id) toggleGroup(g.id)
                      }
                    }}
                    onDragStart={(e) => {
                      if (editingGroupId === g.id) {
                        e.preventDefault()
                        return
                      }
                      e.stopPropagation()
                      suppressGroupClickRef.current = true
                      draggingGroupRef.current = g.id
                      setDraggingGroupId(g.id)
                      e.dataTransfer.setData(GROUP_DRAG_MIME, JSON.stringify({ id: g.id }))
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                    onDragEnd={() => {
                      draggingGroupRef.current = null
                      setDraggingGroupId(null)
                      setGroupDropHint(null)
                      setDragOver(null)
                      finishDragClickGuard()
                    }}
                    onDragOver={(e) => {
                      const isServerDrag = dragHasType(e, SERVER_DRAG_MIME)
                      const isGroupDrag =
                        dragHasType(e, GROUP_DRAG_MIME) || (!!draggingGroupRef.current && !isServerDrag)
                      if (isGroupDrag) {
                        if (draggingGroupRef.current === g.id) {
                          setGroupDropHint((hint) => (hint ? null : hint))
                          return
                        }
                        e.preventDefault()
                        e.stopPropagation()
                        e.dataTransfer.dropEffect = 'move'
                        const rect = e.currentTarget.getBoundingClientRect()
                        const before = e.clientY < rect.top + rect.height / 2
                        setDragOver(null)
                        setInsertBefore(null)
                        setGroupDropHint((hint) =>
                          hint?.id === g.id && hint.before === before ? hint : { id: g.id, before }
                        )
                        return
                      }
                      if (isServerDrag) {
                        e.preventDefault()
                        setGroupDropHint(null)
                        setInsertBefore(null)
                        setDragOver(g.id)
                      }
                    }}
                    onDragLeave={(e) => {
                      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
                      setDragOver((d) => (d === g.id ? null : d))
                      setGroupDropHint((hint) => (hint?.id === g.id ? null : hint))
                    }}
                    onDrop={(e) => {
                      const isGroupDrag =
                        dragHasType(e, GROUP_DRAG_MIME) || !!draggingGroupRef.current
                      if (isGroupDrag) {
                        e.preventDefault()
                        e.stopPropagation()
                        const sourceId = readDragId(e, GROUP_DRAG_MIME) ?? draggingGroupRef.current
                        const rect = e.currentTarget.getBoundingClientRect()
                        const before =
                          groupDropHint?.id === g.id
                            ? groupDropHint.before
                            : e.clientY < rect.top + rect.height / 2
                        draggingGroupRef.current = null
                        setDraggingGroupId(null)
                        setGroupDropHint(null)
                        setDragOver(null)
                        setInsertBefore(null)
                        if (sourceId && sourceId !== g.id) moveGroup(sourceId, g.id, before)
                        suppressGroupClickRef.current = true
                        finishDragClickGuard()
                        return
                      }
                      e.preventDefault()
                      setDragOver(null)
                      setGroupDropHint(null)
                      setInsertBefore(null)
                      const serverId = readDragId(e, SERVER_DRAG_MIME)
                      if (serverId) {
                        moveServer(serverId, g.id)
                      }
                    }}
                    onContextMenu={(e) => onGroupContext(e, g.id, g.name, visibleIndex)}
                    onClick={() => {
                      if (editingGroupId !== g.id && !suppressGroupClickRef.current) toggleGroup(g.id)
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
                        onDragEnd={() => {
                          setInsertBefore(null)
                          setDragOver(null)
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
                    onDragEnd={() => {
                      setInsertBefore(null)
                      setDragOver(null)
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
  onDragEnd,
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
  onDragEnd: () => void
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
        e.stopPropagation()
        e.dataTransfer.setData(SERVER_DRAG_MIME, JSON.stringify({ id: server.id }))
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDragEnd={onDragEnd}
      onDragOver={(e) => {
        if (dragHasType(e, GROUP_DRAG_MIME)) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        onDragOverItem(e.clientY < rect.top + rect.height / 2)
      }}
      onDrop={(e) => {
        if (dragHasType(e, GROUP_DRAG_MIME)) return
        e.preventDefault()
        e.stopPropagation()
        const serverId = readDragId(e, SERVER_DRAG_MIME)
        if (serverId) onDropItem(serverId)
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
