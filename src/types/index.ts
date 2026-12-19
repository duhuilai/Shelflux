export type Protocol = 'ssh' | 'sftp' | 'telnet' | 'rlogin'
export type ProxyKind = 'none' | 'http' | 'socks5'

export interface ProxyConfig {
  kind: ProxyKind
  host: string
  port: number
  username?: string
  password?: string
}

export interface Server {
  id: string
  protocol: Protocol
  host: string
  port: number
  username: string
  /** 认证方式元数据；真实密码/私钥只保存在主进程系统安全存储中 */
  authMode?: 'password' | 'key'
  password?: string
  privateKey?: string
  passphrase?: string
  alias?: string
  defaultRemotePath?: string
  defaultLocalPath?: string
  groupId?: string | null
  proxy?: ProxyConfig
  /** SSH tunnels attached to this connection (Xshell-style) */
  tunnels?: ServerTunnel[]
  /** Jump host (ProxyJump): id of another saved server, connected via direct-tcpip */
  jumpServerId?: string
  /** Forward the local SSH agent (SSH_AUTH_SOCK) to this connection */
  agentForwarding?: boolean
}

/** 渲染层可提交的凭据补丁：undefined=保持不变，null=清除，字符串=写入新值 */
export interface CredentialPatch {
  password?: string | null
  privateKey?: string | null
  passphrase?: string | null
  proxyPassword?: string | null
}

export interface CredentialFlags {
  password: boolean
  privateKey: boolean
  passphrase: boolean
  proxyPassword: boolean
  available: boolean
}

export interface CredentialMigrationEntry extends CredentialPatch {
  id: string
}

export interface CredentialMigrationResult {
  ok: boolean
  migrated: number
  message?: string
}

export interface ServerExportResult {
  cancelled: boolean
  path?: string
  groups?: number
  servers?: number
  includeSecrets?: boolean
}

export interface ServerImportResult {
  cancelled: boolean
  groups: ServerGroup[]
  servers: Server[]
  counts: { groups: number; servers: number }
}

export interface ServerGroup {
  id: string
  name: string
  collapsed: boolean
}

export type FileKind = 'file' | 'dir' | 'symlink'

export interface FileEntry {
  name: string
  path: string
  kind: FileKind
  size: number
  modified?: number
  permissions?: number
  uid?: number
  gid?: number
  isSymlink: boolean
}

export type TabKind = 'sftp' | 'ssh' | 'telnet' | 'rlogin' | 'local'

export interface Tab {
  id: string
  kind: TabKind
  title: string
  server: Server
  sessionId?: string
  /** Pinned tabs stay at the left, icon-only, protected from bulk close */
  pinned?: boolean
  /** Color marker token key: accent | mint | amber | coral | violet | cyan */
  color?: string
  /** User-assigned title (overrides the auto-generated one) */
  customTitle?: string
  /** Per-session appearance override: cursor style (batch 2) */
  cursorStyle?: 'block' | 'underline' | 'bar'
  /** Per-session appearance override: ANSI color scheme id (batch 2) */
  colorScheme?: string
  /**
   * 终端分屏 pane 树根（batch 5，仅终端类页签使用）。
   * undefined = 尚未创建，TerminalView 首次渲染时生成单叶子。
   */
  panes?: PaneNode
  /** 当前聚焦的 pane id（§2.3 焦点指示与 ⌘K 发送目标） */
  focusedPaneId?: string
}

/** One reusable command snippet (⌘K panel / settings CRUD). */
export interface QuickCommand {
  id: string
  name: string
  content: string
  /** Append "\n" when sending to the terminal */
  appendNewline: boolean
}

/** 终端输出高亮使用的语义色（按亮/暗主题映射为安全对比色）。 */
export type HighlightColor = 'red' | 'amber' | 'green' | 'blue' | 'purple' | 'cyan'

/** 终端输出高亮规则（Xshell 式关键字/正则高亮）。 */
export interface HighlightRule {
  id: string
  /** 关键字；regex=true 时为正则表达式 */
  pattern: string
  color: HighlightColor
  regex: boolean
  enabled: boolean
}

/** Folder sync comparison result entry (batch 5). */
export type SyncAction = 'add' | 'update' | 'delete' | 'skip'

export interface SyncPreviewEntry {
  path: string
  action: SyncAction
  size: number
  /** Human-readable reason, e.g. "本地较新" / "仅目标存在" */
  reason?: string
}

export interface SyncOptions {
  direction: 'localToRemote' | 'remoteToLocal'
  localDir: string
  remoteDir: string
  /** keep = never delete extra target files; mirror = delete them */
  deleteMode: 'keep' | 'mirror'
}

/** Step3 逐条执行状态 */
export type SyncItemStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled'

export interface SyncRunItem extends SyncPreviewEntry {
  status: SyncItemStatus
  error?: string
}

/** folder-sync 主进程 → 渲染进程事件载荷（§2.2 Step2/Step3） */
export type SyncEvent =
  | { kind: 'scanning'; scanned: number }
  | { kind: 'plan'; entries: SyncPreviewEntry[] }
  | { kind: 'item'; path: string; status: SyncItemStatus; error?: string }
  | {
      kind: 'progress'
      completed: number
      failed: number
      total: number
      transferred: number
      bytes: number
      speed: number
    }
  | { kind: 'done'; cancelled?: boolean; error?: string }

/** Terminal split-pane tree (batch 5). A tab holds one root node. */
export type PaneNode = PaneLeaf | PaneSplit

export interface PaneLeaf {
  kind: 'leaf'
  id: string
  sessionId?: string
  /** 每 pane 外观覆盖（优先于页签覆盖与全局设置） */
  cursorStyle?: 'block' | 'underline' | 'bar'
  colorScheme?: string
}

export interface PaneSplit {
  kind: 'split'
  id: string
  /** vertical = side by side (left/right); horizontal = stacked (top/bottom) */
  direction: 'vertical' | 'horizontal'
  /** Size fraction of the first child, 0.1–0.9 */
  ratio: number
  children: [PaneNode, PaneNode]
}

export interface TransferItem {
  id: string
  name: string
  direction: 'upload' | 'download' | 'delete' | 'copy' | 'move' | 'archive'
  transferred: number
  total: number
  speed: number
  status: 'running' | 'done' | 'error' | 'cancelled' | 'paused' | 'queued'
  message?: string
  sourcePath?: string
  destPath?: string
  canResume?: boolean
  /** SSH server snapshot required to resume upload/download */
  server?: Server
  preserveMtime?: boolean
  /**
   * 是否已真正启动过（主进程已收到这条任务）。
   * 用于区分「排队时暂停」与「运行中暂停」：前者恢复后回到排队，后者走暂停闸门。
   */
  started?: boolean
}

export interface Bookmark {
  id: string
  name: string
  side: 'local' | 'remote'
  path: string
}

export type ForwardKind = 'local' | 'remote' | 'dynamic'

/** Lifecycle state of a running SSH tunnel (port forward). */
export type TunnelState =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'reconnecting'
  | 'error'

export interface PortForwardConfig {
  id: string
  name: string
  kind: ForwardKind
  bindAddr: string
  bindPort: number
  destHost: string
  destPort: number
  /** Start automatically when Shelflux launches */
  autoStart?: boolean
}

/** Tunnel bound to a server connection (Xshell-style): starts when the
 *  server's shell/SFTP session opens, stops when the last one closes. */
export type ServerTunnel = PortForwardConfig & {
  /** 'session' = follow the connection; 'manual' = only via tunnel panel */
  mode?: 'session' | 'manual'
}

export type PortForward = PortForwardConfig & { serverId: string }

export interface ForwardRuntime {
  id: string
  serverId: string
  config: PortForwardConfig
  active: boolean
  connections: number
  error?: string
  /** 'global' = tunnel panel rule; 'session' = bound to a server connection */
  owner?: 'global' | 'session'
  /** Detailed lifecycle state (supersedes `active` for new UI) */
  state?: TunnelState
  /** Cumulative connection count since start */
  totalConnections?: number
  /** Bytes through the tunnel: client-side read / written */
  bytesIn?: number
  bytesOut?: number
  /** Unix ms when the tunnel last entered `running` */
  startedAt?: number
  /** Consecutive reconnect attempts while `reconnecting` */
  attempts?: number
  /** Human-readable remote bound port for remote forwards (server-assigned) */
  remoteBoundPort?: number
}

export interface KnownHostEntry {
  host: string
  port: number
  keyType: string
  fingerprint: string
  /** SSH 公钥 blob 的 base64，仅用于 macOS CLI 兜底的专用 known_hosts 文件 */
  publicKey?: string
  addedAt: number
}

export interface HostKeyError {
  kind: 'unknown' | 'mismatch'
  host: string
  port: number
  keyType: string
  fingerprint: string
  storedFingerprint?: string
  challengeId?: string
}

export interface HostKeyChallenge {
  id: string
  host: string
  port: number
  keyType: string
  fingerprint: string
  expiresAt: number
}

export interface TerminalSettings {
  fontSize: number
  fontFamily: string
  foreground: string
  background: string
  cursorColor: string
  cursorBlink: boolean
  cursorStyle: 'block' | 'underline' | 'bar'
  /** Preset color scheme id (ANSI 16 colors); undefined = theme default */
  colorScheme?: string
  scrollback: number
  /** SSH keepalive interval in seconds; 0 = disabled */
  keepaliveInterval: number
  /** Unanswered keepalive probes before dropping; 0 = disabled */
  keepaliveCount: number
  autoReconnect: boolean
  /** Session log directory; undefined = platform default (~/Library/Logs/Shelflux on macOS) */
  logDirectory?: string
  autoLog: boolean
  /** 是否启用终端输出关键字高亮 */
  highlightEnabled: boolean
  /** 终端输出高亮规则（按顺序匹配，首条命中生效） */
  highlightRules: HighlightRule[]
}

export type ThemeId =
  | 'graphite'
  | 'midnight'
  | 'sand'
  | 'nord'
  | 'system'

/** SFTP 双栏视图模式（§2.8）：列表（隐藏类型/权限）/ 图标网格 / 详细列（默认） */
export type ViewMode = 'list' | 'grid' | 'details'

export interface AppSettings {
  theme: ThemeId
  terminal: TerminalSettings
  defaultApps: Record<string, string>
  transfers: {
    confirmOverwrite: boolean
    preserveTimestamps: boolean
    concurrency: number
    /** Global transfer speed cap in KB/s; 0 = unlimited */
    speedLimitKBs: number
    notifyOnComplete: boolean
    notifySound: boolean
  }
  /** Local panel quick-access folders above the file list */
  favoriteFolders: string[]
  /** Hide names starting with "." (files and folders) */
  hideDotFiles: boolean
  /** Reusable command snippets (⌘K) */
  quickCommands: QuickCommand[]
  /** SFTP file panel view mode, applies to both sides */
  viewMode: ViewMode
}

export interface ThumbResult {
  status: 'ok' | 'fail'
  dataUrl?: string
  reason?: string
}

export interface TextPreviewResult {
  text: string
  truncated: boolean
  size: number
}

export interface OpenWithApp {
  name: string
  path: string
  /** OS app icon as data URL, used by the context submenu */
  iconDataUrl?: string
  /** LaunchServices' first candidate = system default handler */
  isSuggestedDefault?: boolean
}

export interface TestConnectionResult {
  success: boolean
  message: string
  fingerprint?: string | null
  hostKeyError?: HostKeyError
}

export interface AppInfo {
  version: string
  dataDir: string
  homeDir: string
}

export interface UpdateCheckResult {
  hasUpdate: boolean
  currentVersion: string
  latestVersion: string
  releaseName?: string
  releaseNotes?: string
  publishedAt?: string
  releaseUrl?: string
  downloadSize?: number
  canInstall: boolean
  message?: string
}

export interface UpdateDownloadResult {
  ready: boolean
  latestVersion: string
  fileName: string
  sha256: string
}

export interface UpdateProgressEvent {
  stage: 'idle' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error'
  percent: number
  transferred?: number
  total?: number
  message?: string
}

export interface TransferProgressEvent {
  taskId: string
  transferred: number
  total: number
  speed: number
  status: 'running' | 'done' | 'error' | 'cancelled' | 'paused' | 'queued'
  message?: string
}

export interface SshOutputEvent {
  session_id: string
  kind: 'data' | 'error'
  data: string
}

export interface SshClosedEvent {
  session_id: string
}

export interface DirChangedEvent {
  side: 'local' | 'remote'
  dir: string
}

export interface RemoteFileSyncedEvent {
  name: string
  status: 'synced' | 'error' | 'stopped'
  message: string
}

export interface DownloadProgressEvent {
  downloaded: number
  total: number
}

export const PROTOCOL_DEFAULT_PORT: Record<Protocol, number> = {
  ssh: 22,
  sftp: 22,
  telnet: 23,
  rlogin: 513
}

export const DEFAULT_TERMINAL_SETTINGS: TerminalSettings = {
  fontSize: 14,
  fontFamily:
    '"JetBrains Mono", "Cascadia Code", "SF Mono", Consolas, "Microsoft YaHei Mono", monospace',
  // 空串 = 跟随主题（浅色主题用深色前景，否则浅底浅字不可读）
  foreground: '',
  background: 'transparent',
  cursorColor: '#3b82f6',
  cursorBlink: true,
  cursorStyle: 'bar',
  scrollback: 10000,
  keepaliveInterval: 10,
  keepaliveCount: 6,
  autoReconnect: false,
  autoLog: false,
  highlightEnabled: true,
  highlightRules: [
    { id: 'warn', pattern: 'warn|warning|deprecated|警告', color: 'amber', regex: true, enabled: true },
    { id: 'error', pattern: 'error|failed|fatal|exception|panic|拒绝|失败', color: 'red', regex: true, enabled: true },
    { id: 'success', pattern: 'success|succeeded|passed|done|完成|成功', color: 'green', regex: true, enabled: true }
  ]
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'graphite',
  terminal: { ...DEFAULT_TERMINAL_SETTINGS },
  defaultApps: {},
  transfers: {
    confirmOverwrite: true,
    preserveTimestamps: true,
    concurrency: 3,
    speedLimitKBs: 0,
    notifyOnComplete: false,
    notifySound: false
  },
  favoriteFolders: [],
  hideDotFiles: true,
  quickCommands: [],
  viewMode: 'details'
}
