const fs = require('fs')
const path = require('path')
const assert = require('assert')

// 字号设计令牌回归：src/ 下的 CSS 与 TSX 只允许使用 --fs-* 阶梯令牌。
// 终端内容字号属于用户设置项（src/types、PaneTerminal/TerminalView 的运行期变量），不在本扫描范围内。
const SRC = path.join(__dirname, '..', 'src')
const SCALE = ['xs', 'sm', 'md', 'lg', 'xl', '2xl']
const TOKEN_RE = new RegExp(`^var\\(--fs-(?:${SCALE.join('|')})\\)$`)

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(css|tsx)$/.test(entry.name)) out.push(full)
  }
  return out
}

const files = walk(SRC)
const cssViolations = []
const tsxViolations = []
let cssFontSizes = 0
let tsxFontSizes = 0

for (const file of files) {
  const rel = path.relative(path.join(__dirname, '..'), file)
  const text = fs.readFileSync(file, 'utf8')
  if (file.endsWith('.css')) {
    for (const m of text.matchAll(/font-size\s*:\s*([^;]+);/g)) {
      cssFontSizes++
      const value = m[1].replace(/!important/i, '').trim()
      // inherit 用于覆盖父级继承值（如按钮/输入框），不是字号阶梯成员。
      if (value === 'inherit') continue
      if (!TOKEN_RE.test(value)) cssViolations.push(`${rel}: font-size: ${value}`)
    }
  } else {
    for (const m of text.matchAll(/fontSize\s*:\s*([^,}\n]+)/g)) {
      tsxFontSizes++
      const raw = m[1].trim()
      const value = raw.replace(/^['"]|['"]$/g, '')
      // 仅校验字面量字号：运行期变量（如终端设置项 termSettings.fontSize）由用户配置决定，不属于 UI 阶梯。
      const isLiteral = /^['"]/.test(raw) || /^\d/.test(raw)
      if (isLiteral && !TOKEN_RE.test(value)) tsxViolations.push(`${rel}: fontSize: ${raw}`)
    }
  }
}

let pass = 0
let fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

ok('global.css 定义 6 级字号令牌阶梯', () => {
  const css = fs.readFileSync(path.join(SRC, 'styles/global.css'), 'utf8')
  const expected = { xs: '11px', sm: '12px', md: '13px', lg: '14px', xl: '16px', '2xl': '22px' }
  for (const [name, value] of Object.entries(expected)) {
    assert.ok(new RegExp(`--fs-${name}:\\s*${value};`).test(css), `缺少 --fs-${name}: ${value}`)
  }
})

ok('扫描范围覆盖全部样式与界面文件', () => {
  assert.ok(files.length >= 30, `期望扫描至少 30 个文件，实际 ${files.length}`)
  assert.ok(cssFontSizes >= 60, `期望至少 60 处 CSS font-size，实际 ${cssFontSizes}`)
  assert.ok(tsxFontSizes >= 80, `期望至少 80 处 TSX fontSize，实际 ${tsxFontSizes}`)
})

ok('CSS 不含阶梯外裸字号', () => {
  assert.deepStrictEqual(cssViolations, [])
})

ok('TSX 内联样式不含阶梯外裸字号', () => {
  assert.deepStrictEqual(tsxViolations, [])
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
