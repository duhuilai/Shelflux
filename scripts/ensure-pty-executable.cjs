#!/usr/bin/env node
/**
 * node-pty 1.1.0 的 npm 包中，prebuilds/<platform>/spawn-helper 缺少可执行位。
 * 当环境没有 build/Release（例如 CI 的 npm ci 只命中预编译包）时，运行时加载
 * prebuilds 里的 spawn-helper 会触发 posix_spawnp failed。安装后统一补齐权限。
 */
const fs = require('fs')
const path = require('path')

const SPAWN_HELPER = 'spawn-helper'

function ensureSpawnHelperExecutable(nodePtyRoot, platform = process.platform) {
  if (platform === 'win32') return []

  const candidates = [path.join(nodePtyRoot, 'build', 'Release', SPAWN_HELPER)]
  const prebuilds = path.join(nodePtyRoot, 'prebuilds')
  if (fs.existsSync(prebuilds)) {
    for (const entry of fs.readdirSync(prebuilds, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        candidates.push(path.join(prebuilds, entry.name, SPAWN_HELPER))
      }
    }
  }

  const changed = []
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue
    const stat = fs.statSync(file)
    if (!stat.isFile()) continue
    const mode = stat.mode & 0o777
    const next = mode | 0o111
    if (next !== mode) {
      fs.chmodSync(file, next)
      changed.push(file)
    }
  }
  return changed
}

if (require.main === module) {
  const nodePtyRoot = path.join(__dirname, '..', 'node_modules', 'node-pty')
  const changed = ensureSpawnHelperExecutable(nodePtyRoot)
  for (const file of changed) {
    console.log(`已补可执行权限: ${path.relative(process.cwd(), file)}`)
  }
}

module.exports = { ensureSpawnHelperExecutable }
