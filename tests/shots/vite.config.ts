/**
 * UI 截图专用 dev server（不进入 electron-vite 构建产物）。
 * 用法：npx vite -c tests/shots/vite.config.ts
 * 访问：http://localhost:5599/tests/shots/harness.html#<view>
 *   view: settings-terminal | tabs-menu | search | logging |
 *         qc-palette | broadcast | settings-quickcommands | serverform-jump |
 *         panes | sync-step2 | sync-step3
 */
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

export default defineConfig({
  root: resolve(__dirname, '../..'),
  resolve: { alias: { '@': resolve(__dirname, '../../src') } },
  plugins: [react()],
  server: { port: 5599, strictPort: true }
})