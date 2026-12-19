/** Thin IPC wrapper around window.shelflux */
import type {
  CredentialFlags,
  CredentialMigrationEntry,
  CredentialMigrationResult,
  CredentialPatch,
  HostKeyChallenge,
  OpenWithApp,
  Server,
  ServerExportResult,
  ServerGroup,
  ServerImportResult,
  TextPreviewResult,
  ThumbResult,
  UpdateCheckResult,
  UpdateDownloadResult,
  UpdateProgressEvent
} from '@/types'

export function invoke<T = unknown>(cmd: string, ...args: unknown[]): Promise<T> {
  return window.shelflux.invoke(cmd, ...args) as Promise<T>
}

export function on(channel: string, listener: (...args: unknown[]) => void): () => void {
  return window.shelflux.on(channel, listener)
}

/** 本机 SSH Agent 是否可用（SSH_AUTH_SOCK 存在）；无 preload 环境时视为可用不误报 */
export function hasSSHAgent(): boolean {
  try {
    return window.shelflux.hasSSHAgent?.() ?? true
  } catch {
    return true
  }
}

export const api = {
  setConnectionSettings: (s: { keepaliveInterval?: number; keepaliveCount?: number }) =>
    invoke('set_connection_settings', s),
  testConnection: (server: unknown, jump?: unknown, transientCredentials?: CredentialPatch) =>
    invoke('test_connection', server, jump, transientCredentials),
  shellConnect: (server: unknown, cols?: number, rows?: number, jump?: unknown) =>
    invoke<string>('ssh_shell_connect', server, cols, rows, jump),
  shellWrite: (sessionId: string, data: string) => invoke('ssh_shell_write', sessionId, data),
  shellResize: (sessionId: string, cols: number, rows: number) =>
    invoke('ssh_shell_resize', sessionId, cols, rows),
  shellClose: (sessionId: string) => invoke('ssh_shell_close', sessionId),
  localShellConnect: (cwd?: string, cols?: number, rows?: number) =>
    invoke<string>('local_shell_connect', cwd, cols, rows),
  localShellWrite: (sessionId: string, data: string) => invoke('local_shell_write', sessionId, data),
  localShellResize: (sessionId: string, cols: number, rows: number) =>
    invoke('local_shell_resize', sessionId, cols, rows),
  localShellClose: (sessionId: string) => invoke('local_shell_close', sessionId),

  sftpList: (server: unknown, path: string) => invoke('sftp_list', server, path),
  sftpStat: (server: unknown, path: string) => invoke('sftp_stat', server, path),
  sftpExists: (server: unknown, path: string) => invoke<boolean>('sftp_exists', server, path),
  sftpMkdir: (server: unknown, path: string) => invoke('sftp_mkdir', server, path),
  sftpCreateFile: (server: unknown, path: string) => invoke('sftp_create_file', server, path),
  sftpRemove: (server: unknown, path: string, taskId?: string) =>
    invoke('sftp_remove', server, path, taskId),
  sftpRename: (server: unknown, from: string, to: string) => invoke('sftp_rename', server, from, to),
  sftpMove: (server: unknown, from: string, to: string, taskId?: string, overwrite?: boolean) =>
    invoke<'rename' | 'copy'>('sftp_move', server, from, to, taskId, overwrite),
  sftpChmod: (server: unknown, path: string, mode: number) =>
    invoke('sftp_chmod', server, path, mode),
  sftpSymlink: (server: unknown, target: string, linkPath: string) =>
    invoke('sftp_symlink', server, target, linkPath),
  sftpReadlink: (server: unknown, path: string) => invoke<string>('sftp_readlink', server, path),
  sftpCopy: (server: unknown, from: string, to: string, taskId?: string, overwrite?: boolean) =>
    invoke('sftp_copy', server, from, to, taskId, overwrite),
  sftpDownload: (
    server: unknown,
    remote: string,
    local: string,
    taskId: string,
    offset?: number,
    concurrency?: number,
    preserveMtime?: boolean,
    overwrite?: boolean
  ) =>
    invoke('sftp_download', server, remote, local, taskId, offset, concurrency, preserveMtime, overwrite),
  sftpUpload: (
    server: unknown,
    local: string,
    remote: string,
    taskId: string,
    offset?: number,
    preserveMtime?: boolean,
    concurrency?: number,
    overwrite?: boolean
  ) =>
    invoke('sftp_upload', server, local, remote, taskId, offset, preserveMtime, concurrency, overwrite),
  cancelTransfer: (taskId: string) => invoke('cancel_transfer', taskId),
  transferPause: (taskId: string) => invoke('transfer_pause', taskId),
  transferResume: (taskId: string) => invoke('transfer_resume', taskId),
  setSpeedLimit: (kbs: number) => invoke('set_speed_limit', kbs),
  notifyTransferComplete: (p: { title: string; body: string; sound?: boolean }) =>
    invoke('notify_transfer_complete', p),
  transferQueueSave: (items: unknown[]) => invoke('transfer_queue_save', items),
  transferQueueLoad: () => invoke<unknown[]>('transfer_queue_load'),
  checksumLocal: (path: string, algo: 'md5' | 'sha256') => invoke<string>('checksum_local', path, algo),
  checksumRemote: (server: unknown, path: string, algo: 'md5' | 'sha256') =>
    invoke<string>('checksum_remote', server, path, algo),
  remoteSearchStart: (server: unknown, root: string, pattern: string, depth: number, taskId: string) =>
    invoke<boolean>('remote_search_start', server, root, pattern, depth, taskId),
  remoteSearchCancel: (taskId: string) => invoke('remote_search_cancel', taskId),

  /** 文件夹同步（批次 5）：比较/执行走 folder-sync-<taskId> 事件流；取消走 sync_cancel */
  syncCompareStart: (server: unknown, opts: unknown, taskId: string) =>
    invoke<boolean>('sync_compare_start', server, opts, taskId),
  syncRunStart: (
    server: unknown,
    opts: unknown,
    entries: unknown[],
    taskId: string,
    confirmDeletes: boolean
  ) => invoke<boolean>('sync_run_start', server, opts, entries, taskId, confirmDeletes),
  syncCancel: (taskId: string) => invoke<boolean>('sync_cancel', taskId),

  thumbLocal: (path: string, mtime: number, size: number) =>
    invoke<ThumbResult>('thumb_local', path, mtime, size),
  thumbRemote: (server: unknown, path: string, mtime: number, size: number) =>
    invoke<ThumbResult>('thumb_remote', server, path, mtime, size),
  previewTextLocal: (path: string) => invoke<TextPreviewResult>('preview_text_local', path),
  previewTextRemote: (server: unknown, path: string) =>
    invoke<TextPreviewResult>('preview_text_remote', server, path),
  previewImageLocal: (path: string) => invoke<string>('preview_image_local', path),
  previewImageRemote: (server: unknown, path: string) =>
    invoke<string>('preview_image_remote', server, path),
  quicklookOpen: (server: unknown, path: string) => invoke('quicklook_open', server, path),

  /** 同步发起系统级拖拽（必须在 dragstart 手势内调用）；无 preload 环境返回 false */
  startDrag: (files: string[]): boolean => {
    try {
      return window.shelflux.startDrag?.(files) ?? false
    } catch {
      return false
    }
  },

  localList: (path: string) => invoke('local_list', path),
  localHome: () => invoke<string>('local_home'),
  /** 拖出到系统用的本机临时目录（主进程固定路径） */
  dndTempDir: () => invoke<string>('dnd_temp_dir'),
  localMkdir: (path: string) => invoke('local_mkdir', path),
  localCreateFile: (path: string) => invoke('local_create_file', path),
  localWriteFile: (path: string, data: number[]) => invoke('local_write_file', path, data),
  localRemove: (path: string, taskId?: string) => invoke('local_remove', path, taskId),
  localRename: (from: string, to: string) => invoke('local_rename', from, to),
  localMove: (from: string, to: string, overwrite?: boolean) =>
    invoke<'rename' | 'copy'>('local_move', from, to, overwrite),
  localCopy: (from: string, to: string, overwrite?: boolean) =>
    invoke('local_copy', from, to, overwrite),
  localExists: (path: string) => invoke<boolean>('local_exists', path),
  localStat: (path: string) => invoke('local_stat', path),
  localChmod: (path: string, mode: number) => invoke('local_chmod', path, mode),
  localChmodRecursive: (path: string, mode: number) => invoke('local_chmod_recursive', path, mode),
  localDirSize: (path: string) => invoke<number>('local_dir_size', path),
  remoteChmodRecursive: (server: unknown, path: string, mode: number) =>
    invoke('remote_chmod_recursive', server, path, mode),
  remoteDirSize: (server: unknown, path: string) => invoke<number>('remote_dir_size', server, path),

  archiveLocalCreate: (parentDir: string, names: string[], dest: string) =>
    invoke('archive_local_create', parentDir, names, dest),
  archiveLocalExtract: (archive: string, destDir: string) =>
    invoke('archive_local_extract', archive, destDir),
  archiveRemoteCreate: (server: unknown, parentDir: string, names: string[], dest: string) =>
    invoke('archive_remote_create', server, parentDir, names, dest),
  archiveRemoteExtract: (server: unknown, archive: string, destDir: string) =>
    invoke('archive_remote_extract', server, archive, destDir),

  knownHostsList: () => invoke('known_hosts_list'),
  knownHostsRemove: (host: string, port: number, keyType?: string) =>
    invoke('known_hosts_remove', host, port, keyType),
  knownHostsClear: () => invoke('known_hosts_clear'),
  knownHostsTrust: (challengeId: string, trust: boolean) =>
    invoke<boolean>('known_hosts_trust', challengeId, trust),
  onHostKeyChallenge: (listener: (challenge: HostKeyChallenge) => void) =>
    on('host-key-challenge', (value) => {
      const challenge = value as HostKeyChallenge
      if (challenge && typeof challenge.id === 'string') listener(challenge)
    }),
  poolInvalidateJump: (jumpServerId: string) => invoke('pool_invalidate_jump', jumpServerId),

  forwardStart: (server: unknown, config: unknown, owner?: 'global' | 'session') =>
    invoke('forward_start', server, config, owner),
  forwardStop: (id: string) => invoke('forward_stop', id),
  forwardList: () => invoke('forward_list'),
  forwardGet: (id: string) => invoke('forward_get', id),
  forwardStopAll: (serverId?: string) => invoke('forward_stop_all', serverId),
  forwardGc: (validServerIds: string[]) => invoke('forward_gc', validServerIds),
  tunnelSessionOpened: (server: unknown) => invoke('tunnel_session_opened', server),
  tunnelSessionClosed: (serverId: string) => invoke('tunnel_session_closed', serverId),

  openWithDefaultApp: (path: string) =>
    invoke<{ ok: boolean; message?: string }>('open_with_default_app', path),
  openWithProgram: (filePath: string, programPath: string) =>
    invoke<void>('open_with_program', filePath, programPath),
  openWithDialog: (path: string) => invoke<string | null>('open_with_dialog', path),
  revealInFolder: (path: string) =>
    invoke<{ ok: boolean; message?: string }>('reveal_in_folder', path),
  getOpenWithApps: (extension: string, force?: boolean) =>
    invoke<OpenWithApp[]>('get_open_with_apps', extension, !!force),
  getFileIcon: (kind: 'file' | 'dir' | 'symlink', name: string) =>
    invoke<string | null>('get_file_icon', kind, name),
  copyToClipboard: (text: string) => invoke('copy_to_clipboard', text),
  readFromClipboard: () => invoke<string>('read_from_clipboard'),
  getAppInfo: () => invoke<{ version: string; dataDir: string; homeDir: string }>('get_app_info'),
  openRemoteFile: (server: unknown, remote: string, local?: string, taskId?: string) =>
    invoke('open_remote_file', server, remote, local, taskId),
  openRemoteFileWith: (server: unknown, remote: string, local: string, program: string, taskId?: string) =>
    invoke('open_remote_file_with', server, remote, local, program, taskId),

  credentialsFlags: (id: string) => invoke<CredentialFlags>('credentials_flags', id),
  credentialsSave: (id: string, patch: CredentialPatch) =>
    invoke<CredentialFlags>('credentials_save', id, patch),
  credentialsDelete: (id: string) => invoke<boolean>('credentials_delete', id),
  credentialsClearAll: () => invoke<void>('credentials_clear_all'),
  credentialsMigrateLegacy: (entries: CredentialMigrationEntry[]) =>
    invoke<CredentialMigrationResult>('credentials_migrate_legacy', entries),
  serversExport: (groups: ServerGroup[], servers: Server[], includeSecrets: boolean) =>
    invoke<ServerExportResult>('servers_export', groups, servers, includeSecrets),
  serversImport: (existingGroupIds: string[], existingServerIds: string[]) =>
    invoke<ServerImportResult>('servers_import', existingGroupIds, existingServerIds),
  selectDirectory: () => invoke<string | null>('select_directory'),
  /** System save dialog for plain-text export; returns an approved write path */
  saveTextFile: (defaultName: string) => invoke<string | null>('save_text_file', defaultName),
  /** Write text to a path previously approved via saveTextFile (one-shot) */
  writeTextFile: (path: string, content: string) => invoke('write_text_file', path, content),

  sessionLogStart: (sessionId: string, host: string, logDirectory?: string) =>
    invoke<{ filePath: string }>('session_log_start', sessionId, host, logDirectory),
  sessionLogStop: (sessionId: string) => invoke('session_log_stop', sessionId),
  sessionLogOpenDir: (sessionId?: string) => invoke('session_log_open_dir', sessionId),

  checkUpdate: () => invoke<UpdateCheckResult>('check_update'),
  downloadUpdate: () => invoke<UpdateDownloadResult>('download_update'),
  installUpdate: () => invoke<void>('install_update'),
  openUpdateRelease: (url: string) => invoke<void>('open_update_release', url),
  onUpdateProgress: (listener: (event: UpdateProgressEvent) => void) =>
    on('update-progress', (raw) => listener(raw as UpdateProgressEvent)),
  netDiagnostics: (host: string, port?: number) => invoke<string>('net_diagnostics', host, port),
  appDiagnostics: (host: string, port?: number, errText?: string) =>
    invoke<string>('app_diagnostics', host, port, errText),
  openAppLogDir: () => invoke('open_app_log_dir'),
  readRecentLogs: (lines?: number) => invoke<string>('read_recent_logs', lines),
}
