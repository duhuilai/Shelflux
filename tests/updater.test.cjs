const Module = require('module')
const path = require('path')
const fs = require('fs')
const os = require('os')
const crypto = require('crypto')
const assert = require('assert')

const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron.cjs')
  return origResolve.call(this, request, ...args)
}
const updater = require(path.join(BUILD, 'updater-unit.cjs'))

let pass = 0
let fail = 0
async function ok(name, fn) {
  try {
    await fn()
    console.log('PASS', name)
    pass++
  } catch (e) {
    console.log('FAIL', name, '-', e.message)
    fail++
  }
}

function makeResponse({ status = 200, body = '', headers = {} } = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  let offset = 0
  const reader = {
    read: async () => {
      if (offset >= buf.length) return { done: true }
      const value = buf.subarray(offset, offset + 7)
      offset += value.length
      return { done: false, value }
    },
    cancel: async () => {}
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
    body: { getReader: () => reader },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  }
}

function makeServer(opts = {}) {
  const tag = opts.tag || 'v0.02'
  const exeName = opts.exeName || 'Shelflux-0.02-x64.exe'
  const payload = opts.payload || Buffer.from('MZ-fake-installer-v0.02')
  const sha = crypto.createHash('sha256').update(payload).digest('hex')
  const release = {
    tag_name: tag,
    name: `Shelflux ${opts.versionName || '0.02'}`,
    draft: false,
    prerelease: false,
    body: 'release notes',
    published_at: '2026-12-19T00:00:00Z',
    assets: opts.assets || [
      {
        name: exeName,
        size: payload.length,
        browser_download_url: `https://github.com/duhuilai/Shelflux/releases/download/${tag}/${exeName}`
      },
      {
        name: `${exeName}.sha256`,
        size: 100,
        browser_download_url: `https://github.com/duhuilai/Shelflux/releases/download/${tag}/${exeName}.sha256`
      }
    ]
  }
  const requests = []
  const fetchImpl = async (url) => {
    requests.push(url)
    if (url === updater.RELEASES_API_URL) {
      const json = JSON.stringify(release)
      return makeResponse({ body: json, headers: { 'content-length': String(Buffer.byteLength(json)) } })
    }
    if (url.endsWith('.sha256')) {
      return makeResponse({ body: opts.checksumText ?? `${sha}  ${exeName}\n` })
    }
    if (url.endsWith('.exe')) {
      const headers = {}
      if (opts.declaredLength !== undefined) headers['content-length'] = String(opts.declaredLength)
      else headers['content-length'] = String(payload.length)
      return makeResponse({ body: payload, headers })
    }
    return makeResponse({ status: 404, body: 'not found' })
  }
  return { release, sha, payload, requests, fetchImpl, opts }
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-updater-'))
}

async function main() {
  await ok('版本映射：v0.01 ↔ 0.1.0，展示名 0.01', () => {
    assert.deepStrictEqual(updater.parseReleaseVersion('v0.01'), [0, 1, 0])
    assert.deepStrictEqual(updater.parseReleaseVersion('0.1.0'), [0, 1, 0])
    assert.strictEqual(updater.versionToDisplay('0.1.0'), '0.01')
    assert.strictEqual(updater.versionToDisplay('0.2.0'), '0.02')
    assert.strictEqual(updater.isNewerRelease('v0.01', '0.1.0'), false)
    assert.strictEqual(updater.isNewerRelease('v0.02', '0.1.0'), true)
    assert.strictEqual(updater.parseReleaseVersion('not-a-version'), null)
  })

  await ok('更新地址白名单：仅 HTTPS GitHub 域名，拒绝 userinfo/非标准端口/伪造域名', () => {
    assert.strictEqual(updater.isAllowedUpdateUrl('https://api.github.com/repos/duhuilai/Shelflux/releases/latest'), true)
    assert.strictEqual(updater.isAllowedUpdateUrl('https://objects.githubusercontent.com/x'), true)
    assert.strictEqual(updater.isAllowedUpdateUrl('https://github.com/duhuilai/Shelflux/releases/download/v0.01/a.exe'), true)
    assert.strictEqual(updater.isAllowedUpdateUrl('http://github.com/x'), false)
    assert.strictEqual(updater.isAllowedUpdateUrl('https://user:pass@github.com/x'), false)
    assert.strictEqual(updater.isAllowedUpdateUrl('https://github.com:8443/x'), false)
    assert.strictEqual(updater.isAllowedUpdateUrl('https://github.com.evil.example/x'), false)
    assert.strictEqual(updater.isAllowedUpdateUrl('javascript:alert(1)'), false)
    assert.strictEqual(updater.isAllowedUpdateUrl('not a url'), false)
  })

  await ok('发布页地址：只允许本仓库 Releases 页面', () => {
    assert.strictEqual(
      updater.isAllowedReleasePageUrl('https://github.com/duhuilai/Shelflux/releases/tag/v0.01'),
      true
    )
    assert.strictEqual(
      updater.isAllowedReleasePageUrl('https://github.com/other/repo/releases/tag/v0.01'),
      false
    )
    assert.strictEqual(updater.isAllowedReleasePageUrl('https://github.com/duhuilai/Shelflux/issues'), false)
  })

  await ok('发布解析：只选 Shelflux 安装包，优先版本化架构包，绝不误选其他 .exe', () => {
    const raw = {
      tag_name: 'v0.02',
      name: 'Shelflux 0.02',
      draft: false,
      prerelease: false,
      assets: [
        { name: 'other-tool-x64.exe', size: 10, browser_download_url: 'https://github.com/duhuilai/Shelflux/releases/download/v0.02/other-tool-x64.exe' },
        { name: 'Shelflux-x64.exe', size: 11, browser_download_url: 'https://github.com/duhuilai/Shelflux/releases/download/v0.02/Shelflux-x64.exe' },
        { name: 'Shelflux-0.02-x64.exe', size: 12, browser_download_url: 'https://github.com/duhuilai/Shelflux/releases/download/v0.02/Shelflux-0.02-x64.exe' },
        { name: 'Shelflux-0.02-x64.exe.sha256', size: 65, browser_download_url: 'https://github.com/duhuilai/Shelflux/releases/download/v0.02/Shelflux-0.02-x64.exe.sha256' },
        { name: 'Shelflux-0.02-arm64.exe', size: 13, browser_download_url: 'https://github.com/duhuilai/Shelflux/releases/download/v0.02/Shelflux-0.02-arm64.exe' }
      ]
    }
    const parsed = updater.parseReleasePayload(raw, '0.1.0', 'win32', 'x64')
    assert.strictEqual(parsed.exe.name, 'Shelflux-0.02-x64.exe')
    assert.strictEqual(parsed.checksum.name, 'Shelflux-0.02-x64.exe.sha256')
    assert.strictEqual(parsed.canInstall, true)

    const arm = updater.parseReleasePayload(raw, '0.1.0', 'win32', 'arm64')
    assert.strictEqual(arm.exe.name, 'Shelflux-0.02-arm64.exe')
    assert.strictEqual(arm.checksum, undefined, 'arm64 包没有校验文件时不得误用 x64 的校验文件')
    assert.strictEqual(arm.canInstall, false)
  })

  await ok('发布解析：缺少 Shelflux 安装包或校验文件时禁用自动安装', () => {
    const onlyOther = {
      tag_name: 'v0.02',
      assets: [{ name: 'evil.exe', size: 1, browser_download_url: 'https://github.com/duhuilai/Shelflux/releases/download/v0.02/evil.exe' }]
    }
    const p1 = updater.parseReleasePayload(onlyOther, '0.1.0', 'win32', 'x64')
    assert.strictEqual(p1.canInstall, false)
    assert.ok(/未提供/.test(p1.message))

    const noChecksum = {
      tag_name: 'v0.02',
      assets: [{ name: 'Shelflux-0.02-x64.exe', size: 1, browser_download_url: 'https://github.com/duhuilai/Shelflux/releases/download/v0.02/Shelflux-0.02-x64.exe' }]
    }
    const p2 = updater.parseReleasePayload(noChecksum, '0.1.0', 'win32', 'x64')
    assert.strictEqual(p2.canInstall, false)
    assert.ok(/SHA-256/.test(p2.message))
  })

  await ok('发布解析：拒绝草稿/预发布与非 Windows 自动安装', () => {
    assert.throws(
      () => updater.parseReleasePayload({ tag_name: 'v0.02', draft: true }, '0.1.0', 'win32', 'x64'),
      /尚未正式发布/
    )
    assert.throws(
      () => updater.parseReleasePayload({ tag_name: 'v0.02', prerelease: true }, '0.1.0', 'win32', 'x64'),
      /尚未正式发布/
    )
    const mac = updater.parseReleasePayload({ tag_name: 'v0.02', assets: [] }, '0.1.0', 'darwin', 'arm64')
    assert.strictEqual(mac.canInstall, false)
    assert.ok(/GitHub Releases/.test(mac.message))
    assert.ok(/macOS arm64/.test(mac.message))
    assert.ok(/\.dmg/.test(mac.message))
    const linux = updater.parseReleasePayload({ tag_name: 'v0.02', assets: [] }, '0.1.0', 'linux', 'x64')
    assert.strictEqual(linux.canInstall, false)
    assert.ok(/Windows 与 macOS arm64/.test(linux.message))
  })

  await ok('校验文件解析：匹配文件名，拒绝冲突哈希与文件名不匹配', () => {
    const h1 = 'a'.repeat(64)
    const h2 = 'b'.repeat(64)
    assert.strictEqual(updater.parseChecksumFile(`${h1}  Shelflux-0.01-x64.exe\n`, 'Shelflux-0.01-x64.exe'), h1)
    assert.strictEqual(updater.parseChecksumFile(`${h1}\n`, 'Shelflux-0.01-x64.exe'), h1)
    assert.throws(
      () => updater.parseChecksumFile(`${h1}  Shelflux-0.01-x64.exe\n${h2}  Shelflux-0.01-x64.exe\n`, 'Shelflux-0.01-x64.exe'),
      /冲突/
    )
    assert.throws(
      () => updater.parseChecksumFile(`${h1}  Shelflux-0.01-arm64.exe\n`, 'Shelflux-0.01-x64.exe'),
      /不匹配/
    )
    assert.throws(() => updater.parseChecksumFile('', 'Shelflux-0.01-x64.exe'), /没有匹配/)
  })

  await ok('安装包文件名与缓存清理规则严格限定本应用产物', () => {
    assert.strictEqual(updater.isSafeInstallerName('Shelflux-0.01-x64.exe'), true)
    assert.strictEqual(updater.isSafeInstallerName('evil.exe'), false)
    assert.strictEqual(updater.isSafeInstallerName('Shelflux-0.01-x64.exe.bat'), false)
    assert.strictEqual(updater.isSafeInstallerName('Shelflux-..exe'), false)
    assert.strictEqual(updater.isGeneratedUpdateFileName('1700000000000-deadbeef-Shelflux-0.01-x64.exe'), true)
    assert.strictEqual(updater.isGeneratedUpdateFileName('1700000000000-deadbeef-Shelflux-0.01-x64.exe.part'), true)
    assert.strictEqual(updater.isGeneratedUpdateFileName('Shelflux-0.01-x64.exe'), false)
  })

  await ok('下载 → 校验 → 安装全链路成功，并记录启动路径', async () => {
    const srv = makeServer()
    const dir = tempDir()
    let launched = null
    const svc = new updater.UpdateService({
      currentVersion: '0.1.0',
      platform: 'win32',
      arch: 'x64',
      fetchImpl: srv.fetchImpl,
      updateDir: dir,
      launcher: async (p) => { launched = p }
    })
    const check = await svc.check()
    assert.strictEqual(check.hasUpdate, true)
    assert.strictEqual(check.canInstall, true)
    assert.strictEqual(check.latestVersion, '0.02')
    const dl = await svc.download()
    assert.strictEqual(dl.ready, true)
    assert.strictEqual(dl.sha256, srv.sha)
    const exeFile = fs.readdirSync(dir).find((f) => f.endsWith('.exe'))
    assert.ok(exeFile, '安装包已落盘')
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.part')), '.part 已重命名')
    await svc.install()
    assert.strictEqual(launched, path.join(dir, exeFile))
  })

  await ok('发布信息变化后拒绝安装旧包', async () => {
    const srv = makeServer()
    const dir = tempDir()
    let releaseCalls = 0
    const fetchImpl = async (url, init) => {
      if (url === updater.RELEASES_API_URL) {
        releaseCalls++
        if (releaseCalls > 1) {
          const srv2 = makeServer({ tag: 'v0.03', versionName: '0.03', payload: Buffer.from('MZ-v3') })
          return makeResponse({ body: JSON.stringify(srv2.release) })
        }
      }
      return srv.fetchImpl(url, init)
    }
    const svc = new updater.UpdateService({
      currentVersion: '0.1.0', platform: 'win32', arch: 'x64',
      fetchImpl, updateDir: dir, launcher: async () => { throw new Error('不应启动旧包') }
    })
    await svc.check()
    await svc.download()
    await svc.check()
    await assert.rejects(() => svc.install(), /请先下载|发布信息已变化/)
  })

  await ok('安装包被篡改后拒绝安装', async () => {
    const srv = makeServer()
    const dir = tempDir()
    const svc = new updater.UpdateService({
      currentVersion: '0.1.0', platform: 'win32', arch: 'x64',
      fetchImpl: srv.fetchImpl, updateDir: dir, launcher: async () => { throw new Error('不应启动') }
    })
    await svc.check()
    await svc.download()
    const exe = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.exe')))
    fs.writeFileSync(exe, 'tampered-installer')
    await assert.rejects(() => svc.install(), /被修改/)
  })

  await ok('安装包被替换为符号链接时拒绝安装', async () => {
    const srv = makeServer()
    const dir = tempDir()
    const svc = new updater.UpdateService({
      currentVersion: '0.1.0', platform: 'win32', arch: 'x64',
      fetchImpl: srv.fetchImpl, updateDir: dir, launcher: async () => { throw new Error('不应启动') }
    })
    await svc.check()
    await svc.download()
    const exe = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.exe')))
    const target = path.join(dir, 'symlink-target.bin')
    fs.writeFileSync(target, srv.payload)
    try {
      fs.unlinkSync(exe)
      fs.symlinkSync(target, exe)
    } catch (e) {
      if (e && (e.code === 'EPERM' || e.code === 'EACCES')) return
      throw e
    }
    await assert.rejects(() => svc.install(), /符号链接|类型异常|被修改/)
  })

  await ok('SHA-256 不匹配时下载失败并清理 .part 与安装包', async () => {
    const srv = makeServer()
    srv.opts.checksumText = `${'0'.repeat(64)}  Shelflux-0.02-x64.exe\n`
    const dir = tempDir()
    const svc = new updater.UpdateService({
      currentVersion: '0.1.0', platform: 'win32', arch: 'x64',
      fetchImpl: srv.fetchImpl, updateDir: dir, launcher: async () => {}
    })
    await svc.check()
    await assert.rejects(() => svc.download(), /SHA-256 校验失败/)
    assert.deepStrictEqual(fs.readdirSync(dir), [])
  })

  await ok('安装包超过大小限制或与发布大小不符时拒绝下载', async () => {
    const dir = tempDir()
    const big = makeServer({ declaredLength: updater.MAX_INSTALLER_BYTES + 1 })
    const svc1 = new updater.UpdateService({
      currentVersion: '0.1.0', platform: 'win32', arch: 'x64',
      fetchImpl: big.fetchImpl, updateDir: dir, launcher: async () => {}
    })
    await svc1.check()
    await assert.rejects(() => svc1.download(), /超过安全大小限制|大小与发布信息不一致/)

    const dir2 = tempDir()
    const mismatch = makeServer({ declaredLength: 1 })
    const svc2 = new updater.UpdateService({
      currentVersion: '0.1.0', platform: 'win32', arch: 'x64',
      fetchImpl: mismatch.fetchImpl, updateDir: dir2, launcher: async () => {}
    })
    await svc2.check()
    await assert.rejects(() => svc2.download(), /大小与发布信息不一致/)
  })

  await ok('重定向：允许跳转到白名单主机，拒绝跳转到不受信任地址', async () => {
    const srv = makeServer()
    let first = true
    const allowFetch = async (url, init) => {
      if (url === updater.RELEASES_API_URL && first) {
        first = false
        return makeResponse({ status: 302, headers: { location: 'https://api.github.com/repos/duhuilai/Shelflux/releases/latest' } })
      }
      return srv.fetchImpl(url, init)
    }
    const dir = tempDir()
    const svc = new updater.UpdateService({
      currentVersion: '0.1.0', platform: 'win32', arch: 'x64',
      fetchImpl: allowFetch, updateDir: dir, launcher: async () => {}
    })
    const res = await svc.check()
    assert.strictEqual(res.hasUpdate, true)

    const badSvc = new updater.UpdateService({
      currentVersion: '0.1.0', platform: 'win32', arch: 'x64',
      fetchImpl: async () => makeResponse({ status: 302, headers: { location: 'https://evil.example/release' } }),
      updateDir: tempDir(), launcher: async () => {}
    })
    await assert.rejects(() => badSvc.check(), /不受信任/)
  })

  await ok('发布 JSON 超过大小上限时拒绝解析', async () => {
    const svc = new updater.UpdateService({
      currentVersion: '0.1.0', platform: 'win32', arch: 'x64',
      fetchImpl: async () => makeResponse({ body: '{}', headers: { 'content-length': String(updater.MAX_RELEASE_JSON_BYTES + 1) } }),
      updateDir: tempDir(), launcher: async () => {}
    })
    await assert.rejects(() => svc.check(), /超过安全大小限制/)
  })

  await ok('清理旧安装包：仅删除本应用生成且超过保留期的文件', () => {
    const dir = tempDir()
    const oldName = '1600000000000-aaaaaaaa-Shelflux-0.01-x64.exe'
    const freshName = '1700000000000-bbbbbbbb-Shelflux-0.02-x64.exe'
    const partName = '1600000000000-cccccccc-Shelflux-0.01-x64.exe.part'
    const unrelated = 'keep.txt'
    for (const name of [oldName, freshName, partName, unrelated]) {
      fs.writeFileSync(path.join(dir, name), 'x')
    }
    const oldTime = new Date(Date.now() - updater.UPDATE_RETENTION_MS - 60000)
    fs.utimesSync(path.join(dir, oldName), oldTime, oldTime)
    fs.utimesSync(path.join(dir, partName), oldTime, oldTime)
    const removed = updater.pruneUpdateDir(dir, Date.now() - updater.UPDATE_RETENTION_MS)
    assert.deepStrictEqual(removed.map((p) => path.basename(p)).sort(), [oldName, partName].sort())
    const left = fs.readdirSync(dir).sort()
    assert.deepStrictEqual(left, [freshName, unrelated].sort())
  })

  await ok('清理旧安装包支持排除当前已就绪文件', () => {
    const dir = tempDir()
    const name = '1600000000000-aaaaaaaa-Shelflux-0.01-x64.exe'
    const full = path.join(dir, name)
    fs.writeFileSync(full, 'x')
    const oldTime = new Date(Date.now() - updater.UPDATE_RETENTION_MS - 60000)
    fs.utimesSync(full, oldTime, oldTime)
    const removed = updater.pruneUpdateDir(dir, Date.now() - updater.UPDATE_RETENTION_MS, [full])
    assert.deepStrictEqual(removed, [])
    assert.ok(fs.existsSync(full))
  })

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
