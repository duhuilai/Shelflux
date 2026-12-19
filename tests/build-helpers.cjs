const fs = require('fs')

/**
 * 测试构建产物统一使用 .cjs 后缀，并显式补齐相对依赖的扩展名。
 *
 * esbuild 外置 `./ssh-pool` 这类相对依赖时会原样保留 `require("./ssh-pool")`。
 * Node 的 CommonJS 解析默认不会尝试 `.cjs`，因此只有在本地恰好残留旧版
 * `.js` 生成物时才能跑通；干净环境（例如 Windows CI）会直接报 MODULE_NOT_FOUND。
 *
 * 同时把保留的动态 `import("./x")` 转成可用的 CJS require，保证所有平台一致。
 */
function normalizeBuiltModule(outfile) {
  let code = fs.readFileSync(outfile, 'utf8')
  const localModules = 'ssh-pool|logger|local-fs|sftp-cli|known-hosts|ssh-system|sftp'

  code = code.replace(
    new RegExp(`import\\((["'])\\.\\/(${localModules})\\1\\)`, 'g'),
    (_, quote, mod) => `Promise.resolve(require(${quote}./${mod}.cjs${quote}))`
  )

  code = code.replace(
    new RegExp(`require\\((["'])\\.\\/(${localModules})\\1\\)`, 'g'),
    (_, quote, mod) => `require(${quote}./${mod}.cjs${quote})`
  )

  fs.writeFileSync(outfile, code)
}

module.exports = { normalizeBuiltModule }
