const path = require('path')
const assert = require('assert')
const fs = require('fs')
const os = require('os')

// 批次 5 · 文件夹同步（§2.2）：planSync 纯比较 + relPath 守卫 + 远端 BFS 采集 +
// runSync 执行顺序 / 删除双确认门 / 取消 sticky / 失败收集。
// 生产链路（sftp/ssh-pool 动态 import）不在本套件执行，远端全部走 mock。
const esbuild = require('esbuild')
const { normalizeBuiltModule } = require('./build-helpers.cjs')
const out = path.join(__dirname, '.build', 'folder-sync.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'electron/services/folder-sync.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: out,
  logLevel: 'silent',
  external: ['ssh2', 'electron', './ssh-pool', './sftp', './logger', './local-fs', './sftp-cli'],
  absWorkingDir: path.join(__dirname, '..')
})
normalizeBuiltModule(out)
const {
  planSync, isSafeRelPath, joinSafe, walkRemote, walkLocal, runSync,
  beginSyncRun, cancelSyncRun, endSyncRun, activeFileTaskIds, MTIME_TOLERANCE_S
} = require(out)

let pass = 0, fail = 0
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

const F = (relPath, size, mtime, kind = 'file') => ({ relPath, size, mtime, kind })
const L2R = { direction: 'localToRemote', deleteMode: 'keep' }

async function main() {
  /* ---------- planSync：四态 + 容差 ---------- */
  await ok('planSync：四态 + 容差：新文件→add，大小不同→update，目标更新（超容差）→skip，一致→不列出', () => {
    const local = [F('a.txt', 10, 1000), F('b.txt', 20, 1000), F('c.txt', 30, 1000), F('d.txt', 5, 1000)]
    const remote = [F('b.txt', 99, 1000), F('c.txt', 30, 1000), F('d.txt', 5, 1000 + MTIME_TOLERANCE_S + 5)]
    const e = planSync(local, remote, L2R)
    assert.deepStrictEqual(
      e.map((x) => [x.path, x.action, x.reason]),
      [
        ['a.txt', 'add', '新文件'],
        ['b.txt', 'update', '大小不同'],
        ['d.txt', 'skip', '远端较新']
      ]
    )
  })

  await ok('planSync：源 mtime 更新（超容差）→update 本地较新；容差内→一致不列出', () => {
    const local = [F('x.log', 10, 2000), F('y.log', 10, 2000)]
    const remote = [F('x.log', 10, 1990), F('y.log', 10, 2000 + MTIME_TOLERANCE_S)]
    const e = planSync(local, remote, L2R)
    assert.strictEqual(e.length, 1)
    assert.deepStrictEqual([e[0].path, e[0].action, e[0].reason], ['x.log', 'update', '本地较新'])
  })

  await ok('planSync：目标多余文件 keep→skip / mirror→delete（仅远端存在）', () => {
    const local = [F('keep.txt', 1, 100)]
    const remote = [F('keep.txt', 1, 100), F('orphan.txt', 7, 100)]
    const e1 = planSync(local, remote, L2R)
    assert.deepStrictEqual(e1.map((x) => [x.path, x.action, x.reason]), [['orphan.txt', 'skip', '仅远端存在（保留）']])
    const e2 = planSync(local, remote, { direction: 'localToRemote', deleteMode: 'mirror' })
    const del = e2.find((x) => x.action === 'delete')
    assert.deepStrictEqual([del.path, del.reason, del.size], ['orphan.txt', '仅远端存在', 7])
  })

  await ok('planSync：方向对称（remoteToLocal 时源=远端，措辞换向）', () => {
    const local = [F('a', 10, 1000), F('extra', 3, 1000)]
    const remote = [F('a', 10, 1500), F('r.log', 4, 900)]
    const e = planSync(local, remote, { direction: 'remoteToLocal', deleteMode: 'mirror' })
    const by = Object.fromEntries(e.map((x) => [x.path, x]))
    assert.strictEqual(by.a.action, 'update')
    assert.strictEqual(by.a.reason, '远端较新')
    assert.strictEqual(by['r.log'].action, 'add')
    assert.strictEqual(by.extra.action, 'delete')
    assert.strictEqual(by.extra.reason, '仅本地存在')
  })

  await ok('planSync：任一侧符号链接→skip（永不跟随/复制/删除）', () => {
    const local = [F('link', 0, 100, 'symlink'), F('real', 1, 100)]
    const remote = [F('link', 1, 100), F('dirlink', 0, 100, 'symlink')]
    const e = planSync(local, remote, { direction: 'localToRemote', deleteMode: 'mirror' })
    const by = Object.fromEntries(e.map((x) => [x.path, x.action]))
    assert.strictEqual(by.link, 'skip')
    assert.strictEqual(by.dirlink, 'skip')
    assert.strictEqual(by.real, 'add')
  })

  await ok('planSync：目录节点不参与逐条比较（仅隐式建目录）', () => {
    const local = [F('sub', 0, 100, 'dir'), F('sub/a', 1, 100)]
    const remote = [F('sub', 0, 100, 'dir')]
    const e = planSync(local, remote, L2R)
    assert.deepStrictEqual(e.map((x) => x.path), ['sub/a'])
  })

  /* ---------- relPath 逃逸守卫 ---------- */
  await ok('isSafeRelPath/joinSafe：拒绝 .. / 绝对 / 空段 / 反斜杠；拼接不逃逸根目录', () => {
    assert.strictEqual(isSafeRelPath('a/b.txt'), true)
    assert.strictEqual(isSafeRelPath('../evil'), false)
    assert.strictEqual(isSafeRelPath('a/../../evil'), false)
    assert.strictEqual(isSafeRelPath('/abs'), false)
    assert.strictEqual(isSafeRelPath('a//b'), false)
    assert.strictEqual(isSafeRelPath('a\\b'), false)
    assert.strictEqual(isSafeRelPath(''), false)
    assert.strictEqual(joinSafe('/root/dir', 'x/y.txt'), '/root/dir/x/y.txt')
    assert.strictEqual(joinSafe('/root/dir/', 'x'), '/root/dir/x')
    assert.strictEqual(joinSafe('/', 'x'), '/x')
    assert.throws(() => joinSafe('/root', '../etc/passwd'), /非法相对路径/)
  })

  /* ---------- walkRemote：BFS + mock listDir ---------- */
  const mkTree = (spec) => {
    // spec: { '/root': [{filename, mode, size, mtime}] }；未知路径抛 ENOENT
    return async (p) => {
      const list = spec[p]
      if (!list) throw new Error(`ENOENT: ${p}`)
      return list
    }
  }
  const DIR = 0o040000
  const REG = 0o100000
  const LINK = 0o120000
  const ent = (filename, mode, size = 0, mtime = 100000) => ({ filename, attrs: { mode, size, mtime } })

  await ok('walkRemote：BFS 收集全树、符号链接不进入、秒/毫秒 mtime 统一为秒', async () => {
    const spec = {
      '/www': [ent('.', 0), ent('..', 0), ent('sub', DIR), ent('a.txt', REG, 120, 2_000_000), ent('ms.txt', REG, 1, 1_700_000_000_123), ent('sl', LINK, 8), ent('noaccess', DIR)],
      '/www/sub': [ent('b.txt', REG, 50, 1_000_000)]
    }
    const listDir = async (p) => {
      if (p === '/www/noaccess') throw new Error('Permission denied')
      if (!spec[p]) throw new Error(`ENOENT: ${p}`)
      return spec[p]
    }
    let scanned = 0
    const nodes = await walkRemote(listDir, '/www', () => false, (n) => { scanned = n }, 2)
    const by = Object.fromEntries(nodes.map((n) => [n.relPath, n]))
    assert.strictEqual(by['a.txt'].kind, 'file')
    assert.strictEqual(by['a.txt'].mtime, 2_000_000, '真实 SFTP 秒级时间戳不能被误除 1000')
    assert.strictEqual(by['ms.txt'].mtime, 1_700_000_000, '兼容毫秒级时间戳并归一为秒')
    assert.strictEqual(by['sub/b.txt'].relPath, 'sub/b.txt')
    assert.strictEqual(by['sl'].kind, 'symlink')
    assert.ok(!('sl/inside' in by), '符号链接目录不跟随')
    assert.ok(scanned >= 3, `每个进入的目录都上报 scanned（实际 ${scanned}）`)
  })

  await ok('walkRemote：权限错误目录跳过不影响整体；其他错误上抛；abort 提前结束', async () => {
    const withPerm = async (p) => {
      if (p === '/www/locked') throw new Error('Permission denied')
      if (p === '/www') return [ent('locked', DIR), ent('ok.txt', REG, 1)]
      if (p === '/www/ok-dir') return []
      throw new Error('BOOM')
    }
    const nodes = await walkRemote(withPerm, '/www', () => false, () => {}, 2)
    assert.ok(nodes.some((n) => n.relPath === 'ok.txt'))
    const boom = async () => { throw new Error('ECONNRESET') }
    await assert.rejects(() => walkRemote(boom, '/x', () => false, () => {}, 2), /ECONNRESET/)
    let called = 0
    const slow = async (p) => {
      called++
      await new Promise((r) => setTimeout(r, 5))
      return Array.from({ length: 40 }, (_, i) => ent(`d${p}-${i}`, DIR))
    }
    const started = Date.now()
    let abort = false
    setTimeout(() => { abort = true }, 20)
    await walkRemote(slow, '/r', () => abort, () => {}, 2)
    assert.ok(Date.now() - started < 3000, '取消后及时收敛')
    assert.ok(called > 0 && abort)
  })

  await ok('walkRemote：大目录树线性推进（6000 子目录）', async () => {
    const count = 6000
    const listDir = async (p) => {
      if (p === '/large') {
        return Array.from({ length: count }, (_, i) => ent(`d${i}`, DIR))
      }
      return []
    }
    const started = Date.now()
    const nodes = await walkRemote(listDir, '/large', () => false, () => {}, 4)
    assert.strictEqual(nodes.filter((n) => n.kind === 'dir').length, count)
    assert.ok(Date.now() - started < 5000, '大目录遍历不应退化为明显二次复杂度')
  })

  /* ---------- walkLocal：真实临时目录 ---------- */
  await ok('walkLocal：真实目录树采集 + 符号链接跳过 + relPath 正确', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-sync-'))
    fs.mkdirSync(path.join(dir, 'sub'))
    fs.writeFileSync(path.join(dir, 'a.txt'), 'hello')
    fs.writeFileSync(path.join(dir, 'sub', 'b.txt'), 'x')
    let hasSymlink = true
    try {
      fs.symlinkSync(path.join(dir, 'a.txt'), path.join(dir, 'link.txt'))
    } catch (e) {
      if (!e || (e.code !== 'EPERM' && e.code !== 'EACCES')) throw e
      hasSymlink = false // Windows 无符号链接权限时仍验证普通目录遍历
    }
    const nodes = walkLocal(dir)
    const by = Object.fromEntries(nodes.map((n) => [n.relPath, n]))
    assert.strictEqual(by['a.txt'].kind, 'file')
    assert.strictEqual(by['a.txt'].size, 5)
    assert.strictEqual(by['sub/b.txt'].relPath, 'sub/b.txt')
    if (hasSymlink) assert.strictEqual(by['link.txt'].kind, 'symlink')
    assert.strictEqual(by['sub'].kind, 'dir')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /* ---------- runSync：执行顺序 / 确认门 / 取消 / 失败收集 ---------- */
  const mkDeps = (opts = {}) => {
    const order = []
    const events = []
    let aborted = opts.abortedAfter != null ? false : false
    let n = 0
    const deps = {
      uploadFile: async (l, r, tid) => { order.push(['up', l, r]); if (opts.fail && opts.fail.has(r.split('/').pop())) throw new Error('磁盘已满') ; n++; if (opts.abortedAfter != null && n >= opts.abortedAfter) aborted = true },
      downloadFile: async (r, l, tid) => { order.push(['dn', r, l]); n++; if (opts.abortedAfter != null && n >= opts.abortedAfter) aborted = true },
      removeRemoteFile: async (r) => { order.push(['rmR', r]) },
      removeLocalFile: async (l) => { order.push(['rmL', l]) },
      ensureRemoteDir: async (d) => { order.push(['mkdirR', d]) },
      ensureLocalDir: async (d) => { order.push(['mkdirL', d]) },
      isAborted: () => aborted,
      emit: (ev) => events.push(ev)
    }
    return { deps, order, events }
  }
  const E = (path, action, size = 10) => ({ path, action, size, reason: '' })

  await ok('runSync：先复制（路径升序、父目录先建）后删除（路径降序）', async () => {
    const entries = [
      E('z.txt', 'add'), E('a.txt', 'update'), E('sub/b.txt', 'add'),
      E('old/x.png', 'delete'), E('old/deep/y.png', 'delete')
    ]
    const { deps, order } = mkDeps()
    const opts = { direction: 'localToRemote', deleteMode: 'mirror', localDir: '/root/', remoteDir: '/srv/' }
    const r = await runSync(entries, opts, deps, true, 'task1')
    assert.strictEqual(r.done, 5)
    assert.strictEqual(r.failed, 0)
    const ups = order.filter((x) => x[0] === 'up').map((x) => x[2])
    assert.deepStrictEqual(ups, ['/srv/a.txt', '/srv/sub/b.txt', '/srv/z.txt'], '复制按路径升序')
    const mkdirIdx = order.findIndex((x) => x[0] === 'mkdirR' && x[1] === '/srv/sub')
    const upIdx = order.findIndex((x) => x[0] === 'up' && x[2] === '/srv/sub/b.txt')
    assert.ok(mkdirIdx >= 0 && mkdirIdx < upIdx, '嵌套文件的父目录先建')
    const dels = order.filter((x) => x[0] === 'rmR').map((x) => x[1])
    assert.deepStrictEqual(dels, ['/srv/old/x.png', '/srv/old/deep/y.png'], '删除按路径降序、且在全部复制之后')
    assert.strictEqual(order[1][1], path.resolve('/root/a.txt'), '尾斜杠根归一化不产生双斜杠')
  })

  await ok('runSync：删除双保险 —— keep 模式或有删除但未确认 → 不执行任何删除', async () => {
    const entries = [E('a', 'add'), E('b', 'delete')]
    const a = mkDeps()
    const r1 = await runSync(entries, { direction: 'localToRemote', localDir: '/l', remoteDir: '/r' }, a.deps, false, 't')
    assert.strictEqual(r1.done, 1)
    assert.ok(!a.order.some((x) => x[0] === 'rmR'))
    const b = mkDeps()
    const r2 = await runSync(entries, { direction: 'localToRemote', localDir: '/l', remoteDir: '/r', deleteMode: 'keep' }, b.deps, true, 't')
    assert.strictEqual(r2.done, 1)
    assert.ok(!b.order.some((x) => x[0] === 'rmR'), 'keep 计划里不应有 delete 条目，即使传入也被拒')
  })

  await ok('runSync：取消 sticky —— 从第 N 条起剩余全部标记 cancelled，不中断已完成', async () => {
    const entries = [E('a', 'add'), E('b', 'add'), E('c', 'add'), E('d', 'add')]
    const { deps, events } = mkDeps({ abortedAfter: 2 })
    const r = await runSync(entries, { direction: 'localToRemote', localDir: '/l', remoteDir: '/r' }, deps, true, 't')
    assert.strictEqual(r.done, 2)
    assert.strictEqual(r.cancelled, true)
    const items = events.filter((e) => e.kind === 'item')
    const byPath = Object.fromEntries(items.map((e) => [e.path, e.status]))
    assert.deepStrictEqual([byPath.a, byPath.b, byPath.c, byPath.d], ['done', 'done', 'cancelled', 'cancelled'])
    const doneEv = events.find((e) => e.kind === 'done')
    assert.strictEqual(doneEv.cancelled, true)
  })

  await ok('runSync：单条失败不中断，错误上收 + 进度累计', async () => {
    const entries = [E('a', 'add', 100), E('bad.txt', 'update', 200), E('c', 'add', 50)]
    const { deps, events } = mkDeps({ fail: new Set(['bad.txt']) })
    const opts = { direction: 'localToRemote', localDir: '/l', remoteDir: '/r' }
    const r = await runSync(entries, opts, deps, true, 't')
    assert.strictEqual(r.done, 2)
    assert.strictEqual(r.failed, 1)
    const failedEv = events.filter((e) => e.kind === 'item' && e.status === 'failed')
    assert.strictEqual(failedEv.length, 1)
    assert.match(failedEv[0].error, /磁盘已满/)
    const prog = events.filter((e) => e.kind === 'progress')
    const last = prog[prog.length - 1]
    assert.strictEqual(last.completed, 2)
    assert.strictEqual(last.failed, 1)
    assert.strictEqual(last.total, 3)
    assert.strictEqual(last.bytes, 350)
    assert.strictEqual(last.transferred, 150, '失败条目不计入 transferred')
    assert.ok(last.speed >= 0)
  })

  await ok('runSync：复制阶段有失败时禁止执行 mirror 删除', async () => {
    const entries = [E('bad.txt', 'update', 10), E('orphan.txt', 'delete', 5)]
    const { deps, order, events } = mkDeps({ fail: new Set(['bad.txt']) })
    const opts = { direction: 'localToRemote', deleteMode: 'mirror', localDir: '/l', remoteDir: '/r' }
    const r = await runSync(entries, opts, deps, true, 't')
    assert.strictEqual(r.failed, 1)
    assert.ok(!order.some((x) => x[0] === 'rmR' || x[0] === 'rmL'), '复制失败后绝不能删除目标端文件')
    const del = events.find((e) => e.kind === 'item' && e.path === 'orphan.txt')
    assert.strictEqual(del.status, 'cancelled')
    assert.strictEqual(r.cancelled, false)
  })

  await ok('runSync：逃逸路径条目单条失败（不影响整体、不落盘到根外）', async () => {
    const entries = [E('../escape', 'add'), E('ok', 'add')]
    const { deps, order, events } = mkDeps()
    const r = await runSync(entries, { direction: 'localToRemote', localDir: '/l', remoteDir: '/r' }, deps, true, 't')
    assert.strictEqual(r.failed, 1)
    assert.strictEqual(r.done, 1)
    assert.ok(!order.some((x) => String(x[1] || '').includes('escape')))
    assert.ok(events.some((e) => e.kind === 'item' && e.status === 'failed' && /非法相对路径/.test(e.error)))
  })

  await ok('runSync：remoteToLocal 走下载链 + 本地删除 + 本地建目录', async () => {
    const entries = [E('sub/a', 'add'), E('gone', 'delete')]
    const { deps, order } = mkDeps()
    const r = await runSync(entries, { direction: 'remoteToLocal', deleteMode: 'mirror', localDir: '/l', remoteDir: '/r' }, deps, true, 't')
    assert.strictEqual(r.done, 2)
    assert.deepStrictEqual(order.filter((x) => x[0] === 'dn').map((x) => x[2]), [path.resolve('/l/sub/a')])
    assert.ok(order.some((x) => x[0] === 'mkdirL' && x[1] === path.resolve('/l/sub')))
    assert.ok(order.some((x) => x[0] === 'rmL' && x[1] === path.resolve('/l/gone')))
  })

  /* ---------- 取消注册表（sticky，防传输链 clearCancelled 误放行） ---------- */
  await ok('beginSyncRun/cancelSyncRun：取消标志 sticky，endSyncRun 后不可见', async () => {
    const ctl = beginSyncRun('sync-1')
    assert.strictEqual(ctl.isAborted(), false)
    ctl.noteFileTask('sync-1-f1')
    assert.deepStrictEqual(activeFileTaskIds('sync-1'), ['sync-1-f1'])
    assert.strictEqual(cancelSyncRun('sync-1'), true)
    assert.strictEqual(ctl.isAborted(), true, '标志在传输链 clearCancelled 后依然有效（本模块自持）')
    ctl.dropFileTask('sync-1-f1')
    assert.deepStrictEqual(activeFileTaskIds('sync-1'), [])
    endSyncRun('sync-1')
    assert.strictEqual(cancelSyncRun('sync-1'), false, '未知任务返回 false')
  })

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

void main()
