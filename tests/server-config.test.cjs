const Module = require('module')
const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')

const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron.cjs')
  return origResolve.call(this, request, ...args)
}
const config = require(path.join(BUILD, 'server-config-unit.cjs'))
const files = require(path.join(BUILD, 'config-files-unit.cjs'))

let pass = 0
let fail = 0
function ok(name, fn) {
  try {
    fn()
    console.log('PASS', name)
    pass++
  } catch (e) {
    console.log('FAIL', name, '-', e.message)
    fail++
  }
}

const server = (over = {}) => ({
  id: 'srv1',
  protocol: 'ssh',
  host: 'example.test',
  port: 22,
  username: 'alice',
  authMode: 'password',
  ...over
})

ok('导出过滤：密码模式只写入密码，私钥/口令不随文件泄露', () => {
  const payload = config.buildExportPayload(
    [],
    [
      server({
        password: 'plain-text-should-be-stripped',
        privateKey: 'KEY-should-not-leak',
        passphrase: 'pp-should-not-leak',
        proxy: { kind: 'socks5', host: '127.0.0.1', port: 1080, username: 'u', password: 'proxy-secret' }
      })
    ],
    true,
    () => ({
      password: 'pw',
      privateKey: 'KEY',
      passphrase: 'PP',
      proxyPassword: 'proxy-pw'
    })
  )
  const out = payload.servers[0]
  assert.strictEqual(out.password, 'pw')
  assert.strictEqual(out.privateKey, undefined)
  assert.strictEqual(out.passphrase, undefined)
  assert.strictEqual(out.proxy.password, 'proxy-pw')
  assert.strictEqual(out.proxy.username, 'u')
})

ok('导出过滤：私钥模式只写入私钥与口令，密码被排除', () => {
  const payload = config.buildExportPayload(
    [],
    [server({ authMode: 'key' })],
    true,
    () => ({ password: 'pw', privateKey: 'KEY', passphrase: 'PP', proxyPassword: 'proxy-pw' })
  )
  const out = payload.servers[0]
  assert.strictEqual(out.password, undefined)
  assert.strictEqual(out.privateKey, 'KEY')
  assert.strictEqual(out.passphrase, 'PP')
  assert.strictEqual(out.proxy, undefined)
})

ok('导出不含秘密时完全不附加凭据', () => {
  const payload = config.buildExportPayload(
    [],
    [server()],
    false,
    () => ({ password: 'pw', privateKey: 'KEY' })
  )
  const out = payload.servers[0]
  assert.strictEqual(out.password, undefined)
  assert.strictEqual(out.privateKey, undefined)
})

ok('导入旧配置：只有密码时推断 password 模式', () => {
  const res = config.prepareImport(
    {
      version: 1,
      groups: [],
      servers: [server({ authMode: undefined, password: 'pw', privateKey: undefined })]
    },
    new Set(),
    new Set()
  )
  assert.strictEqual(res.servers[0].authMode, 'password')
  assert.deepStrictEqual(res.credentials, [{ id: 'srv1', secrets: { password: 'pw' } }])
})

ok('导入旧配置：只有私钥时推断 key 模式并保留口令', () => {
  const res = config.prepareImport(
    {
      version: 1,
      groups: [],
      servers: [server({ authMode: undefined, privateKey: 'KEY', passphrase: 'PP', password: undefined })]
    },
    new Set(),
    new Set()
  )
  assert.strictEqual(res.servers[0].authMode, 'key')
  assert.deepStrictEqual(res.credentials, [
    { id: 'srv1', secrets: { privateKey: 'KEY', passphrase: 'PP' } }
  ])
})

ok('导入旧配置：密码与私钥同时存在时明确拒绝，避免静默猜私钥', () => {
  assert.throws(
    () =>
      config.prepareImport(
        {
          version: 1,
          groups: [],
          servers: [server({ alias: '生产机', authMode: undefined, password: 'pw', privateKey: 'KEY' })]
        },
        new Set(),
        new Set()
      ),
    /生产机.*密码与私钥.*重新导出/s
  )
})

ok('导入显式 authMode：严格按模式过滤多余秘密', () => {
  const res = config.prepareImport(
    {
      version: 1,
      groups: [],
      servers: [server({ authMode: 'password', password: 'pw', privateKey: 'KEY', passphrase: 'PP' })]
    },
    new Set(),
    new Set()
  )
  assert.deepStrictEqual(res.credentials, [{ id: 'srv1', secrets: { password: 'pw' } }])
})

ok('导入清洗：丢弃危险 ID、非法协议与重复服务器', () => {
  const res = config.prepareImport(
    {
      version: 1,
      groups: [{ id: '__proto__', name: 'bad' }, { id: 'g1', name: '组' }],
      servers: [
        { id: '__proto__', protocol: 'ssh', host: 'h' },
        { id: 'bad-proto', protocol: 'ftp', host: 'h' },
        server({ id: 'dup', groupId: 'g1' }),
        server({ id: 'dup' })
      ]
    },
    new Set(),
    new Set()
  )
  assert.deepStrictEqual(res.groups.map((g) => g.id), ['g1'])
  assert.deepStrictEqual(res.servers.map((s) => s.id), ['dup'])
  assert.strictEqual(res.servers[0].groupId, 'g1')
})

ok('读取导入文件：拒绝符号链接、目录与超限文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-import-'))
  try {
    const file = path.join(dir, 'cfg.json')
    fs.writeFileSync(file, '{"version":1}')
    assert.strictEqual(files.readImportFileStrict(file), '{"version":1}')
    assert.throws(() => files.readImportFileStrict(file, 4), /过大/)
    assert.throws(() => files.readImportFileStrict(dir), /普通 JSON 文件/)
    const link = path.join(dir, 'link.json')
    try {
      fs.symlinkSync(file, link)
    } catch (e) {
      if (!e || (e.code !== 'EPERM' && e.code !== 'EACCES')) throw e
      return
    }
    assert.throws(() => files.readImportFileStrict(link), /符号链接/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

ok('原子替换：正常覆盖与失败回滚都能保留旧文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-replace-'))
  try {
    const target = path.join(dir, 'servers.json')
    const tmp = `${target}.new`
    fs.writeFileSync(target, 'OLD')
    fs.writeFileSync(tmp, 'NEW')
    files.replaceFileAtomic(tmp, target)
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'NEW')

    fs.writeFileSync(tmp, 'NEWER')
    const ops = {
      existsSync: fs.existsSync,
      lstatSync: fs.lstatSync,
      unlinkSync: fs.unlinkSync,
      renameSync: (from, to) => {
        if (from === tmp) throw new Error('模拟替换失败')
        return fs.renameSync(from, to)
      }
    }
    assert.throws(() => files.replaceFileAtomic(tmp, target, ops), /模拟替换失败/)
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'NEW', '失败后必须恢复旧文件')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

ok('原子替换：拒绝覆盖符号链接目标', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-replace-'))
  try {
    const real = path.join(dir, 'real.json')
    const target = path.join(dir, 'link.json')
    const tmp = path.join(dir, 'tmp.json')
    fs.writeFileSync(real, 'REAL')
    fs.writeFileSync(tmp, 'NEW')
    try {
      fs.symlinkSync(real, target)
    } catch (e) {
      if (e && (e.code === 'EPERM' || e.code === 'EACCES')) return
      throw e
    }
    assert.throws(() => files.replaceFileAtomic(tmp, target), /不是普通文件/)
    assert.strictEqual(fs.readFileSync(real, 'utf8'), 'REAL')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
