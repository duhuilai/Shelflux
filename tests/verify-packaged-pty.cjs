#!/usr/bin/env node
/**
 * 在打包后的 Electron 二进制中以 Node 模式运行，验证 app.asar 内的 node-pty
 * 能解析到原生模块与 spawn-helper，并真正启动一个 PTY 子进程。
 * 用法（macOS）：ELECTRON_RUN_AS_NODE=1 <app>/Contents/MacOS/Shelflux tests/verify-packaged-pty.cjs <app>
 */
const path = require('path')

const rawApp = process.argv[2]
if (!rawApp) {
  console.error('用法: verify-packaged-pty.cjs <Shelflux.app>')
  process.exit(2)
}
// 相对路径在 Electron 的 Node 模式下会被 require 当成包名，必须转成绝对路径。
const app = path.resolve(rawApp)

const modulePath = path.join(app, 'Contents/Resources/app.asar/node_modules/node-pty')
let pty
try {
  pty = require(modulePath)
} catch (err) {
  console.error('无法从 app.asar 加载 node-pty：', err)
  process.exit(1)
}

const child = pty.spawn('/bin/echo', ['shelflux-pty-ok'], {
  name: 'xterm-256color',
  cols: 80,
  rows: 24,
  cwd: process.cwd(),
  env: process.env
})

let output = ''
child.onData((data) => {
  output += data
})
child.onExit(({ exitCode }) => {
  if (exitCode === 0 && output.includes('shelflux-pty-ok')) {
    console.log('PASS packaged node-pty spawned:', JSON.stringify(output.trim()))
    process.exit(0)
  }
  console.error('FAIL packaged pty exit', exitCode, JSON.stringify(output))
  process.exit(1)
})

setTimeout(() => {
  console.error('FAIL packaged pty timeout')
  process.exit(3)
}, 10000).unref()
