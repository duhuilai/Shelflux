const path = require('path')
const assert = require('assert')
const esbuild = require('esbuild')
const fs = require('fs')
const { execFileSync } = require('child_process')

// Windows 没有 /bin/sh：仅在具备 POSIX shell 的平台上做"实跑验证"
const SH = fs.existsSync('/bin/sh') ? '/bin/sh' : null

const BUILD = path.join(__dirname, '.build')
fs.mkdirSync(BUILD, { recursive: true })
const out = path.join(BUILD, 'shell-quote.cjs')

const run = async () => {
  await esbuild.build({
    entryPoints: [path.join(__dirname, '..', 'electron/services/shell-quote.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent'
  })
  const { shellQuote } = require(out)

  let pass = 0, fail = 0, skip = 0
  function ok(name, fn) {
    try { fn(); console.log('PASS', name); pass++ }
    catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
  }
  function skipNoSh(name) {
    if (SH) return false
    console.log('SKIP', name, '- 当前平台无 /bin/sh')
    skip++
    return true
  }

  ok('普通字符串原样包裹', () => {
    assert.strictEqual(shellQuote('abc'), "'abc'")
  })

  ok('单引号被正确转义', () => {
    assert.strictEqual(shellQuote("a'b"), "'a'\\''b'")
  })

  ok('双引号/反引号/$ 不被 shell 展开（实跑 sh 验证）', () => {
    if (skipNoSh('双引号/反引号/$ 不被 shell 展开')) return
    const payload = `"; echo PWNED; \`echo PWNED\`; $(echo PWNED); $HOME`
    const quoted = shellQuote(payload)
    const got = execFileSync(SH, ['-c', `printf '%s' ${quoted}`]).toString()
    // 逐字一致即证明 `echo PWNED`/$(...)/反引号 未被执行（若被展开输出必然不同）
    assert.strictEqual(got, payload, 'shell 展开后必须与原文逐字一致')
  })

  ok('换行/空格作为字面量保留', () => {
    if (skipNoSh('换行/空格作为字面量保留')) return
    const payload = 'a b\nc\td'
    const got = execFileSync(SH, ['-c', `printf '%s' ${shellQuote(payload)}`]).toString()
    assert.strictEqual(got, payload)
  })

  ok('空字符串安全', () => {
    assert.strictEqual(shellQuote(''), "''")
    if (skipNoSh('空字符串实跑验证')) return
    const got = execFileSync(SH, ['-c', `printf '%s' ${shellQuote('')}`]).toString()
    assert.strictEqual(got, '')
  })

  console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`)
  process.exit(fail ? 1 : 0)
}
run().catch((e) => { console.error('HARNESS', e); process.exit(2) })
