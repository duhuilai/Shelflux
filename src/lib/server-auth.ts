import type { CredentialFlags, CredentialPatch } from '@/types'

export type ServerAuthMode = 'password' | 'key'

export interface AuthCredentialInput {
  password?: string
  privateKey?: string
  passphrase?: string
  proxyPassword?: string
}

export interface AuthCredentialPlan {
  patch: CredentialPatch
  error?: string
}

/**
 * 旧版配置没有 authMode。仅在读取到唯一一种已保存凭据时做一次性显式推断，
 * 不把猜测逻辑留在每次连接中。
 */
export function inferLegacyAuthMode(
  flags: Pick<CredentialFlags, 'password' | 'privateKey'> | null | undefined
): ServerAuthMode | null {
  if (!flags) return null
  if (flags.privateKey && !flags.password) return 'key'
  if (flags.password && !flags.privateKey) return 'password'
  // 同时存在密码与私钥时无法安全推断，保留给用户明确选择。
  return null
}

/** 旧配置同时保存了两种认证凭据时提示用户确认，不做静默猜测。 */
export function hasAmbiguousLegacyCredentials(
  flags: Pick<CredentialFlags, 'password' | 'privateKey'> | null | undefined
): boolean {
  return !!flags?.password && !!flags?.privateKey
}

/**
 * 生成凭据补丁：
 * - 空输入保留该模式已保存凭据；
 * - 切换认证模式时清除旧模式凭据，避免界面显示与实际认证不一致；
 * - 私钥模式既无新私钥、也无已保存私钥时，只有本机 Agent 可用才允许保存。
 */
export function planAuthCredentials(opts: {
  previousMode?: ServerAuthMode | null
  currentMode: ServerAuthMode
  input: AuthCredentialInput
  savedFlags?: CredentialFlags | null
  agentAvailable: boolean
}): AuthCredentialPlan {
  const { previousMode, currentMode, input, savedFlags, agentAvailable } = opts
  const patch: CredentialPatch = {}
  const modeChanged = !!previousMode && previousMode !== currentMode
  const password = typeof input.password === 'string' ? input.password : ''
  const privateKey = typeof input.privateKey === 'string' ? input.privateKey : ''
  const passphrase = typeof input.passphrase === 'string' ? input.passphrase : ''
  const proxyPassword = typeof input.proxyPassword === 'string' ? input.proxyPassword : ''

  if (currentMode === 'password') {
    if (modeChanged || (password && savedFlags?.privateKey)) {
      patch.privateKey = null
      patch.passphrase = null
    }
    if (password) patch.password = password
  } else {
    if (modeChanged || (privateKey && savedFlags?.password)) patch.password = null
    if (privateKey) {
      patch.privateKey = privateKey
      // 新私钥必须搭配本次输入的口令；留空表示新私钥无口令，不能用旧口令猜测。
      patch.passphrase = passphrase || null
    } else if (passphrase) {
      patch.passphrase = passphrase
    }

    const hasPrivateKey = !!privateKey || !!savedFlags?.privateKey
    if (!hasPrivateKey && !agentAvailable) {
      return {
        patch: {},
        error: '请粘贴登录私钥，或确保本机 SSH Agent 可用（系统已运行 ssh-agent 且已添加密钥）。'
      }
    }
  }

  if (proxyPassword) patch.proxyPassword = proxyPassword
  return { patch }
}
