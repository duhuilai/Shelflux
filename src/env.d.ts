/// <reference types="vite/client" />

import type {
  FileEntry,
  ForwardRuntime,
  KnownHostEntry,
  OpenWithApp,
  PortForwardConfig,
  Server,
  TestConnectionResult
} from '../src/types'

export interface ElectronAPI {
  invoke(cmd: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, listener: (...args: unknown[]) => void): () => void
  /** 本机是否存在 SSH_AUTH_SOCK（preload 直读环境变量，仅返回布尔） */
  hasSSHAgent?(): boolean
  /** dragstart 手势内同步发起系统拖拽（主进程校验路径），成功返回 true */
  startDrag?(filePaths: unknown): boolean
}

declare global {
  interface Window {
    shelflux: ElectronAPI
  }
}

export type {
  FileEntry,
  ForwardRuntime,
  KnownHostEntry,
  OpenWithApp,
  PortForwardConfig,
  Server,
  TestConnectionResult
}
