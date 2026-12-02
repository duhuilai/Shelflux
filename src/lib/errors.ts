/** Map raw SSH/network errors to user-friendly Chinese messages */
export function friendlyNetError(raw: string): string {
  // Electron IPC 会把错误包成：Error invoking remote method 'x': Error: 真实原因
  let msg = String(raw || '')
  msg = msg.replace(/^Error invoking remote method '[^']*':\s*/i, '').replace(/^Error:\s*/i, '')
  if (/EHOSTUNREACH/i.test(msg)) {
    return '目标主机不可达。可能是：VPN/终端管控拦截了本应用、未授予「本地网络」权限，或主机/防火墙不可达。\n请检查：系统设置 → 隐私与安全性 → 本地网络 中是否允许 Shelflux。\n' + msg
  }
  if (/ECONNRESET|socket hang up|read ECONNRESET/i.test(msg)) {
    return (
      '连接被服务器或网络重置（ECONNRESET）。常见原因：服务器/防火墙中断连接、服务器禁用了 SSH 端口转发，或本应用被 macOS「本地网络」权限限制。\n' +
      '可尝试：重新连接；在「系统设置 → 隐私与安全性 → 本地网络」中允许 Shelflux；或联系管理员检查 sshd 配置（AllowTcpForwarding 等）。\n' +
      msg
    )
  }
  if (/ETIMEDOUT|Timed out|timeout/i.test(msg)) {
    return '连接超时。主机可能离线、端口不通，或网络延迟过高。\n' + msg
  }
  if (/ECONNREFUSED/i.test(msg)) {
    return '连接被拒绝。请确认 SSH 端口是否正确、sshd 是否已启动。\n' + msg
  }
  if (/ENETUNREACH|ENETDOWN/i.test(msg)) {
    return '网络不可用。请检查本机网络连接。\n' + msg
  }
  if (/handshake/i.test(msg)) {
    return 'SSH 握手超时。请检查服务器负载、密钥交换算法，或稍后重试。\n' + msg
  }
  if (/authentication|Auth fail|All configured authentication/i.test(msg)) {
    return '认证失败。请检查用户名、密码或私钥是否正确。\n' + msg
  }
  if (/reply was never sent|Channel closed|Channel not open|SFTP channel closed|No response from server|Bad message/i.test(msg)) {
    return (
      'SFTP 连接通道已断开（服务器或网络中断）。\n' +
      '传输会在可用时自动重试一次；若仍失败，请重新连接该服务器后再试。\n' +
      msg
    )
  }
  if (/host key|HOST_KEY|fingerprint|Host denied|verification failed/i.test(msg)) {
    return (
      '主机密钥校验未通过：该地址与账号下记录的指纹和本次收到的不一致。\n' +
      '如果这是同一 IP 下的另一台服务器/账号（或服务器重装过系统），请在「设置 → 安全」中删除对应的指纹记录后重连；' +
      '删除后每个账号会独立记指纹，不会互相干扰。\n' +
      msg
    )
  }
  if (/No route to host|EHOSTUNREACH/i.test(msg)) {
    return '目标主机不可达。若其他 SSH 软件可连，请检查本应用「本地网络」权限；或稍后重试（已自动走 launchd 隧道）。\n' + msg
  }
  if (/EPERM|EACCES/i.test(msg)) {
    return '没有权限访问该路径。\n' + msg
  }
  return msg
}
