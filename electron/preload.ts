import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

// 纵深防御：即便渲染进程被注入，也只能调用白名单内的 IPC 命令 / 订阅白名单事件，
// 不能触达任意 ipcMain handler 或内部通道。
const ALLOWED_INVOKE = new Set<string>([
  'set_connection_settings',
  'test_connection',
  'ssh_shell_connect',
  'ssh_shell_write',
  'ssh_shell_resize',
  'ssh_shell_close',
  'local_shell_connect',
  'local_shell_write',
  'local_shell_resize',
  'local_shell_close',
  'sftp_list',
  'sftp_stat',
  'sftp_exists',
  'sftp_mkdir',
  'sftp_create_file',
  'sftp_remove',
  'sftp_rename',
  'sftp_move',
  'sftp_chmod',
  'archive_local_create',
  'archive_local_extract',
  'archive_remote_create',
  'archive_remote_extract',
  'sftp_symlink',
  'sftp_readlink',
  'sftp_copy',
  'sftp_download',
  'sftp_upload',
  'cancel_transfer',
  'transfer_pause',
  'transfer_resume',
  'set_speed_limit',
  'notify_transfer_complete',
  'transfer_queue_save',
  'transfer_queue_load',
  'checksum_local',
  'checksum_remote',
  'remote_search_start',
  'remote_search_cancel',
  'sync_compare_start',
  'sync_run_start',
  'sync_cancel',
  'thumb_local',
  'thumb_remote',
  'preview_text_local',
  'preview_text_remote',
  'preview_image_local',
  'preview_image_remote',
  'quicklook_open',
  'dnd_temp_dir',
  'local_list',
  'local_home',
  'local_mkdir',
  'local_create_file',
  'local_write_file',
  'local_remove',
  'local_rename',
  'local_move',
  'local_copy',
  'local_exists',
  'local_stat',
  'local_chmod',
  'local_chmod_recursive',
  'local_dir_size',
  'remote_chmod_recursive',
  'remote_dir_size',
  'known_hosts_list',
  'known_hosts_remove',
  'known_hosts_clear',
  'known_hosts_trust',
  'pool_invalidate_jump',
  'forward_start',
  'forward_stop',
  'forward_list',
  'forward_get',
  'forward_stop_all',
  'forward_gc',
  'tunnel_session_opened',
  'tunnel_session_closed',
  'open_with_default_app',
  'open_with_program',
  'open_with_dialog',
  'reveal_in_folder',
  'get_open_with_apps',
  'get_file_icon',
  'copy_to_clipboard',
  'read_from_clipboard',
  'get_app_info',
  'open_remote_file',
  'open_remote_file_with',
  'credentials_flags',
  'credentials_save',
  'credentials_delete',
  'credentials_clear_all',
  'credentials_migrate_legacy',
  'servers_export',
  'servers_import',
  'select_directory',
  'save_text_file',
  'write_text_file',
  'session_log_start',
  'session_log_stop',
  'session_log_open_dir',
  'check_update',
  'download_update',
  'install_update',
  'open_update_release',
  'net_diagnostics',
  'app_diagnostics',
  'open_app_log_dir',
  'read_recent_logs'
])

const ALLOWED_EVENTS = new Set<string>([
  'ssh-output',
  'ssh-closed',
  'sftp-dir-changed',
  'remote-file-synced',
  'forward-status',
  'session-log-error',
  'host-key-challenge',
  'update-progress'
])

function eventAllowed(channel: string): boolean {
  // 传输进度 / 远端搜索结果 / 文件夹同步事件通道按 taskId 动态命名，只放行这三个前缀
  return (
    ALLOWED_EVENTS.has(channel) ||
    channel.startsWith('transfer-progress-') ||
    channel.startsWith('remote-search-') ||
    channel.startsWith('folder-sync-')
  )
}

function on(channel: string, listener: (...args: unknown[]) => void) {
  if (!eventAllowed(channel)) return () => {}
  const wrapped = (_e: IpcRendererEvent, ...args: unknown[]) => listener(...args)
  ipcRenderer.on(channel, wrapped)
  return () => ipcRenderer.removeListener(channel, wrapped)
}

const api = {
  invoke: (cmd: string, ...args: unknown[]) => {
    if (!ALLOWED_INVOKE.has(cmd)) {
      return Promise.reject(new Error(`IPC command not allowed: ${cmd}`))
    }
    return ipcRenderer.invoke(cmd, ...args)
  },
  on,
  // 拖出到系统必须在 dragstart 手势内同步触发，因此走 sendSync（主进程校验路径存在）。
  startDrag: (filePaths: unknown) => {
    if (!Array.isArray(filePaths)) return false
    const files = filePaths.filter((f): f is string => typeof f === 'string').slice(0, 32)
    if (!files.length) return false
    return ipcRenderer.sendSync('start_drag', files) === true
  },
  // 沙箱 preload 不能可靠读取 process.env；由主进程校验发送方后同步返回布尔值。
  hasSSHAgent: () => ipcRenderer.sendSync('has_ssh_agent') === true
}

export type ShelfluxApi = typeof api

contextBridge.exposeInMainWorld('shelflux', api)
