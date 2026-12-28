#!/usr/bin/env node
/**
 * Shelflux 自动化测试入口。
 * 1) 用 esbuild 把 electron/services 下被测模块打成 CJS（依赖打桩）
 * 2) 依次运行隧道/会话/SOCKS/传输/终端/设置/页签/日志等单元测试
 * 纯前端模块（terminal-status、settings-merge、tab-order、term-search、
 * quick-commands、terminal-session-store、reconnect）
 * 由各测试文件自行现场编译。
 */
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { normalizeBuiltModule } = require('./build-helpers.cjs')

const ROOT = path.join(__dirname, '..')
const BUILD = path.join(__dirname, '.build')

function build() {
  let esbuild
  try {
    esbuild = require('esbuild')
  } catch {
    console.error('✖ 缺少 esbuild，请先 npm install')
    process.exit(2)
  }
  // 每次从干净目录构建，避免旧版 .js 生成物掩盖跨平台解析问题。
  fs.rmSync(BUILD, { recursive: true, force: true })
  fs.mkdirSync(BUILD, { recursive: true })
  const common = {
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['ssh2', 'electron', './ssh-pool', './logger', './local-fs', './sftp-cli'],
    logLevel: 'silent'
  }
  esbuild.buildSync({
    ...common,
    entryPoints: [path.join(ROOT, 'electron/services/port-forward.ts')],
    outfile: path.join(BUILD, 'port-forward.cjs')
  })
  esbuild.buildSync({
    ...common,
    entryPoints: [path.join(ROOT, 'electron/services/sftp.ts')],
    outfile: path.join(BUILD, 'sftp.cjs')
  })
  // keepalive 测试：打包真实 ssh-pool（输出名避开其它套件用的 ssh-pool 桩）
  esbuild.buildSync({
    ...common,
    external: [...common.external, './known-hosts', './ssh-system'],
    entryPoints: [path.join(ROOT, 'electron/services/ssh-pool.ts')],
    outfile: path.join(BUILD, 'ssh-pool-real.cjs')
  })
  // 会话日志测试：打包真实 session-log
  esbuild.buildSync({
    ...common,
    entryPoints: [path.join(ROOT, 'electron/services/session-log.ts')],
    outfile: path.join(BUILD, 'session-log.cjs')
  })
  // 已知主机存储测试：打包真实 known-hosts（electron 走测试桩）
  esbuild.buildSync({
    ...common,
    entryPoints: [path.join(ROOT, 'electron/services/known-hosts.ts')],
    outfile: path.join(BUILD, 'known-hosts-real.cjs')
  })
  // 批次 3（传输增强）：暂停门 + 令牌桶、磁盘预检、校验和解析、远端搜索
  for (const mod of ['transfer-gate', 'disk-space', 'checksum', 'remote-search']) {
    esbuild.buildSync({
      ...common,
      entryPoints: [path.join(ROOT, `electron/services/${mod}.ts`)],
      outfile: path.join(BUILD, `${mod}.cjs`)
    })
  }
  esbuild.buildSync({
    ...common,
    entryPoints: [path.join(ROOT, 'electron/services/telnet-iac.ts')],
    outfile: path.join(BUILD, 'telnet-iac.cjs')
  })
  // 批次 4（视图与预览）：缩略图缓存 / UTF-8 截断（electron/ssh-pool 走桩，仅测纯函数）
  for (const mod of ['thumb', 'preview']) {
    esbuild.buildSync({
      ...common,
      entryPoints: [path.join(ROOT, `electron/services/${mod}.ts`)],
      outfile: path.join(BUILD, `${mod}.cjs`)
    })
  }
  // 安全/配置/平台逻辑单元测试：仅外置 electron，使测试可用桩替换。
  const unitCommon = {
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    logLevel: 'silent'
  }
  for (const [outfile, entry] of [
    ['local-shell-unit.cjs', 'electron/services/local-shell.ts'],
    ['config-files-unit.cjs', 'electron/services/config-files.ts'],
    ['server-config-unit.cjs', 'electron/services/server-config.ts'],
    ['ipc-security-unit.cjs', 'electron/services/ipc-security.ts'],
    ['updater-unit.cjs', 'electron/services/updater.ts'],
    ['system-unit.cjs', 'electron/services/system.ts'],
    ['local-path-unit.cjs', 'src/lib/local-path.ts'],
    ['server-auth-unit.cjs', 'src/lib/server-auth.ts'],
    ['credential-store-unit.cjs', 'electron/services/credential-store.ts']
  ]) {
    esbuild.buildSync({
      ...unitCommon,
      entryPoints: [path.join(ROOT, entry)],
      outfile: path.join(BUILD, outfile)
    })
  }
  // 主机密钥挑战只测状态机与持久化协作，known-hosts/logger 使用可注入测试桩。
  esbuild.buildSync({
    ...unitCommon,
    external: ['electron', './known-hosts', './logger'],
    entryPoints: [path.join(ROOT, 'electron/services/host-key-challenge.ts')],
    outfile: path.join(BUILD, 'host-key-challenge-unit.cjs')
  })
  for (const f of [
    'ssh-pool.cjs', 'logger.cjs', 'electron.cjs', 'local-fs.cjs', 'sftp-cli.cjs',
    'known-hosts.cjs', 'ssh-system.cjs', 'ssh2.cjs', 'electron-session.cjs'
  ]) {
    fs.copyFileSync(path.join(__dirname, 'stubs', f), path.join(BUILD, f))
  }
  // esbuild 保留了相对动态 import，且外置相对依赖默认不带扩展名。
  // 统一改写为带 .cjs 的 CJS require，避免 Windows 干净环境无法解析。
  for (const f of fs.readdirSync(BUILD)) {
    if (f.endsWith('.cjs')) normalizeBuiltModule(path.join(BUILD, f))
  }
}

function run(file) {
  const r = spawnSync(process.execPath, [path.join(__dirname, file)], { stdio: 'inherit' })
  return r.status === 0
}

build()
const suites = [
  'tunnel.test.cjs', 'session.test.cjs', 'socks.test.cjs', 'transfer.test.cjs',
  'fallback.test.cjs', 'terminal-status.test.cjs', 'cache-path.test.cjs', 'shell-quote.test.cjs',
  'settings-merge.test.cjs', 'tab-order.test.cjs', 'group-order.test.cjs', 'term-search.test.cjs',
  'keepalive.test.cjs', 'session-log.test.cjs',
  'quick-commands.test.cjs', 'terminal-session.test.cjs', 'reconnect.test.cjs', 'proxyjump.test.cjs',
  'transfer-enhance.test.cjs', 'view-preview.test.cjs',
  'pane-tree.test.cjs', 'folder-sync.test.cjs',
  'telnet-iac.test.cjs',
  'hotkey-guards.test.cjs', 'sync-wizard-flow.test.cjs', 'term-theme.test.cjs',
  'host-identity.test.cjs', 'known-hosts.test.cjs', 'archive.test.cjs', 'bookmarks.test.cjs',
  'thumb-cache.test.cjs', 'upload-pipeline.test.cjs', 'download-pipeline.test.cjs',
  'copy-remote.test.cjs', 'errors.test.cjs', 'upload-verify.test.cjs',
  'highlight-rules.test.cjs', 'move-plan.test.cjs', 'toast-store.test.cjs',
  'queue-runner.test.cjs', 'local-shell.test.cjs', 'updater.test.cjs',
  'system-open.test.cjs', 'server-config.test.cjs', 'ipc-security.test.cjs',
  'host-key-challenge.test.cjs', 'server-auth.test.cjs', 'credential-store.test.cjs',
  'font-scale.test.cjs', 'packaging.test.cjs'
]
let failed = 0
for (const s of suites) {
  console.log(`\n===== ${s} =====`)
  if (!run(s)) failed++
}
if (failed) {
  console.error(`\n✖ ${failed} 个测试套件失败`)
  process.exit(1)
}
console.log('\n✓ 全部测试通过')
