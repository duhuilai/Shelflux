#!/usr/bin/env node
/**
 * 批次 3 · 传输增强单测：
 *  - 令牌桶节流 / 限速开关 / 突发容量
 *  - pause/resume 闸门状态机（含取消唤醒）
 *  - 磁盘预检计算（df -k 解析、剩余空间判定、远端预检不可用不阻断）
 *  - 校验和输出解析（GNU / macOS / 裸摘要 / 非法）
 *  - 远端搜索 globToRe + walkSearch（深度、权限跳过、分批、取消）
 *  - 队列持久化筛选与恢复合并（凭据不落盘、running→paused、缺服务器降级）
 *  - 批量重命名预览与冲突跳过
 *  - 拖出到系统的分流与路径收敛
 */
const path = require('path')
const fs = require('fs')
const assert = require('assert')
const esbuild = require('esbuild')

const BUILD = path.join(__dirname, '.build')
const ROOT = path.join(__dirname, '..')
fs.mkdirSync(BUILD, { recursive: true })

const gate = require(path.join(BUILD, 'transfer-gate.cjs'))
const disk = require(path.join(BUILD, 'disk-space.cjs'))
const sum = require(path.join(BUILD, 'checksum.cjs'))
const search = require(path.join(BUILD, 'remote-search.cjs'))

// 纯前端模块现场编译（仅类型导入，无运行时依赖）
function fe(mod) {
  const out = path.join(BUILD, `b3-${mod}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(ROOT, `src/lib/${mod}.ts`)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    logLevel: 'silent'
  })
  return require(out)
}
const qp = fe('queue-persist')
const br = fe('batch-rename')
const dnd = fe('drag-out')

let pass = 0
let fail = 0
const jobs = []
function ok(name, fn) {
  jobs.push({ name, fn })
}
async function flush() {
  for (const j of jobs) {
    try {
      await j.fn()
      console.log('PASS', j.name)
      pass++
    } catch (e) {
      console.log('FAIL', j.name, '-', e && e.message)
      fail++
    }
  }
}

/* ---------------- 令牌桶 ---------------- */

function fakeClock() {
  let t = 0
  const pending = []
  return {
    now: () => t,
    sleep: (ms) =>
      new Promise((resolve) => {
        pending.push({ at: t + ms, resolve })
      }),
    /** 推进虚拟时间并把到期的 sleep 全部放行 */
    advance(ms) {
      t += ms
      for (;;) {
        const ready = pending.filter((p) => p.at <= t)
        if (!ready.length) return
        ready.forEach((p) => {
          const i = pending.indexOf(p)
          if (i >= 0) pending.splice(i, 1)
          p.resolve()
        })
      }
    }
  }
}

ok('令牌桶：限速关闭时 acquire 立即返回', async () => {
  const c = fakeClock()
  const b = new gate.TokenBucket(c)
  b.setLimitKBs(0)
  assert.strictEqual(b.enabled, false)
  await b.acquire(1024 * 1024)
  assert.strictEqual(c.now(), 0)
})

ok('令牌桶：10KB/s 下取 10KB 需等待约 1 秒', async () => {
  const c = fakeClock()
  const b = new gate.TokenBucket(c)
  b.setLimitKBs(10)
  assert.strictEqual(b.rate, 10 * 1024)
  let done = false
  const p = b.acquire(10 * 1024).then(() => {
    done = true
  })
  await Promise.resolve()
  assert.strictEqual(done, false, '首次 acquire 不应立即完成')
  c.advance(500)
  await Promise.resolve()
  assert.strictEqual(done, false, '补充不足时不应完成')
  c.advance(600)
  await p
  assert.strictEqual(done, true)
})

ok('令牌桶：容量下限 64KB，小块可突发取走而不等待', async () => {
  const c = fakeClock()
  const b = new gate.TokenBucket(c)
  b.setLimitKBs(1) // rate=1KB/s，但 capacity 仍为 64KB
  c.advance(70 * 1000) // 补充到容量上限
  const start = c.now()
  assert.strictEqual(b.tryAcquire(8 * 1024), true)
  assert.strictEqual(b.tryAcquire(8 * 1024), true)
  assert.strictEqual(c.now(), start, '突发额度内不应推进时间')
})

ok('令牌桶：单次等待被限制在 500ms 内并循环重试', async () => {
  const c = fakeClock()
  const sleeps = []
  const b = new gate.TokenBucket(c)
  const orig = c.sleep
  c.sleep = (ms) => {
    sleeps.push(ms)
    return orig(ms)
  }
  b.setLimitKBs(1) // 1KB/s
  const p = b.acquire(64 * 1024) // 需 64 秒
  await Promise.resolve()
  assert.ok(sleeps.length >= 1)
  assert.ok(sleeps.every((s) => s >= 1 && s <= 500), `等待步长应在 1..500ms：${sleeps}`)
  for (let i = 0; i < 200 && sleeps.length < 200; i++) c.advance(500)
  await p
})

ok('限速设置：setSpeedLimitKBs 作用于全局桶，0 关闭', () => {
  gate.setSpeedLimitKBs(512)
  assert.strictEqual(gate.globalBucket.rate, 512 * 1024)
  gate.setSpeedLimitKBs(0)
  assert.strictEqual(gate.globalBucket.enabled, false)
})

/* ---------------- 暂停/恢复闸门 ---------------- */

ok('闸门：pauseTask 后 isTaskPaused 为真，resumeTask 复位', () => {
  gate.pauseTask('t1')
  assert.strictEqual(gate.isTaskPaused('t1'), true)
  gate.resumeTask('t1')
  assert.strictEqual(gate.isTaskPaused('t1'), false)
})

ok('闸门：waitWhilePaused 在暂停期间挂起，恢复后被唤醒', async () => {
  gate.pauseTask('t2')
  let woke = false
  const p = gate.waitWhilePaused('t2').then(() => {
    woke = true
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.strictEqual(woke, false)
  gate.resumeTask('t2')
  await p
  assert.strictEqual(woke, true)
})

ok('闸门：取消（isAborted）能唤醒暂停中的等待者', async () => {
  gate.pauseTask('t3')
  let aborted = false
  await gate.waitWhilePaused('t3', () => true)
  aborted = true
  assert.strictEqual(aborted, true, 'isAborted 为真时不应继续等待')
  gate.releaseTask('t3')
  assert.strictEqual(gate.isTaskPaused('t3'), false)
})

ok('闸门：未暂停的任务直接通过；releaseTask 对不存在的 id 幂等', async () => {
  await gate.waitWhilePaused('never-paused')
  gate.releaseTask('never-paused')
})

ok('闸门：暂停状态跨“重试”保持（同一 taskId 不被清除）', async () => {
  gate.pauseTask('t4')
  let woke = false
  const p = gate.waitWhilePaused('t4').then(() => {
    woke = true
  })
  await new Promise((r) => setTimeout(r, 5))
  // 模拟 withStreamRetry 的新一次尝试：仍读同一闸门
  assert.strictEqual(gate.isTaskPaused('t4'), true)
  gate.resumeTask('t4')
  await p
  assert.strictEqual(woke, true)
})

/* ---------------- 磁盘预检 ---------------- */

ok('df -k：取最后一行的 Available 列并换算为字节', () => {
  const out = 'Filesystem     1K-blocks    Used Available Use% Mounted on\n/dev/sda1     40960000 30000000  10960000  74% /data\n'
  assert.strictEqual(disk.parseDfK(out), 10960000 * 1024)
})

ok('df -k：多设备时以最后一行为准；无法解析返回 null', () => {
  const multi =
    'Filesystem 1K-blocks Used Available Use% Mounted\nnone 1 1 0 100% /\n/dev/md0 999 1 500 1% /mnt\n'
  assert.strictEqual(disk.parseDfK(multi), 500 * 1024)
  assert.strictEqual(disk.parseDfK('df: no such thing'), null)
  assert.strictEqual(disk.parseDfK(''), null)
})

ok('空间判定：预留 1MB 余量，不足时给出中文提示', () => {
  const MB = 1024 * 1024
  assert.strictEqual(disk.spaceInsufficientMessage(10 * MB, 11 * MB + MB), null)
  const msg = disk.spaceInsufficientMessage(10 * MB, 10 * MB)
  assert.ok(msg && msg.startsWith('空间不足：需要 '), msg)
  assert.ok(/剩余/.test(msg), msg)
})

ok('空间判定：预检不可用（free=null）不阻断传输', () => {
  assert.strictEqual(disk.spaceInsufficientMessage(1024 * 1024 * 1024, null), null)
  assert.strictEqual(disk.spaceInsufficientMessage(0, 0), null)
})

ok('远端预检：df 执行失败时仅告警放行（sftp-only 账号）', async () => {
  // 桩 ssh-pool 的 sshExec 必抛错 → 应 resolve 而非 reject
  await disk.checkRemoteSpace({ id: 's', host: 'h', port: 22, username: 'u' }, '/data', 1024 * 1024)
})

ok('本地预检：目录不可 statfs 时放行（仅告警不阻断）', () => {
  assert.doesNotThrow(() => disk.checkLocalSpace('/definitely/not/here/__x__', 1024))
})

ok('本地预检：现有目录空间不够时抛出「空间不足」', () => {
  const os = require('os')
  assert.throws(
    () => disk.checkLocalSpace(os.tmpdir(), 1024 * 1024 * 1024 * 1024 * 64),
    /空间不足：需要/
  )
})

/* ---------------- 校验和解析 ---------------- */

ok('md5sum / sha256sum GNU 输出（两空格与 * 二进制标记）', () => {
  assert.strictEqual(sum.parseHashOutput('d41d8cd98f00b204e9800998ecf8427e  /tmp/a'), 'd41d8cd98f00b204e9800998ecf8427e')
  assert.strictEqual(sum.parseHashOutput('0123456789abcdef0123456789abcdef *data.bin'), '0123456789abcdef0123456789abcdef')
  const sha = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  assert.strictEqual(sum.parseHashOutput(`${sha}  -`), sha)
})

ok('macOS md5 / BSD shasum 输出', () => {
  assert.strictEqual(sum.parseHashOutput('MD5 (a.txt) = d41d8cd98f00b204e9800998ecf8427e'), 'd41d8cd98f00b204e9800998ecf8427e')
  assert.strictEqual(
    sum.parseHashOutput('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  a.txt'),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  )
})

ok('裸摘要与噪声/非法输出', () => {
  assert.strictEqual(sum.parseHashOutput('  d41d8cd98f00b204e9800998ecf8427e\n'), 'd41d8cd98f00b204e9800998ecf8427e')
  assert.strictEqual(sum.parseHashOutput('md5sum: missing: No such file'), null)
  assert.strictEqual(sum.parseHashOutput(''), null)
  assert.strictEqual(sum.parseHashOutput('zz1d8cd98f00b204e9800998ecf8427e'), null)
})

ok('本地文件摘要：与 node crypto 一致（流式）', async () => {
  const crypto = require('crypto')
  const os = require('os')
  const f = path.join(os.tmpdir(), `b3-sum-${Date.now()}`)
  fs.writeFileSync(f, 'shelflux')
  const expect = crypto.createHash('md5').update('shelflux').digest('hex')
  assert.strictEqual(await sum.localFileHash(f, 'md5'), expect)
  const expect256 = crypto.createHash('sha256').update('shelflux').digest('hex')
  assert.strictEqual(await sum.localFileHash(f, 'sha256'), expect256)
  fs.unlinkSync(f)
})

ok('远端摘要：无法执行 shell 时给出可读错误（含 sftp-only 提示）', async () => {
  const err = await sum.remoteFileHash({ id: 's', host: 'h', port: 22, username: 'u' }, '/tmp/a', 'md5').then(
    () => null,
    (e) => e
  )
  assert.ok(err instanceof Error, '应抛错')
  assert.ok(/无法在远端执行 md5sum/.test(err.message), err.message)
  assert.ok(/禁用了 shell 执行/.test(err.message), err.message)
})

/* ---------------- 远端搜索 ---------------- */

ok('globToRe：*.log 全名匹配且大小写不敏感', () => {
  const re = search.globToRe('*.log')
  assert.ok(re.test('app.LOG'))
  assert.ok(re.test('nested/dir/app.log'))
  assert.ok(!re.test('app.log.1'))
})

ok('globToRe：无通配符按子串匹配；正则元字符被转义', () => {
  assert.ok(search.globToRe('readme').test('README.md'))
  assert.ok(search.globToRe('a+b').test('x a+b y'))
  assert.ok(!search.globToRe('a+b').test('aab'))
  assert.ok(search.globToRe('?.txt').test('1.txt'))
})

const DIR_MODE = 0o040755
const FILE_MODE = 0o100644
const item = (filename, mode, size = 1, mtime = 1700000000) => ({ filename, attrs: { mode, size, mtime } })

ok('walkSearch：depth=1 只扫 root 一层', async () => {
  const calls = []
  const listDir = async (p) => {
    calls.push(p)
    if (p === '/root') return [item('a.log', FILE_MODE), item('sub', DIR_MODE)]
    return [item('b.log', FILE_MODE)]
  }
  const hits = []
  const r = await search.walkSearch(listDir, '/root', search.globToRe('*.log'), 1, () => false, (b) => hits.push(...b))
  assert.deepStrictEqual(
    hits.map((h) => h.path),
    ['/root/a.log']
  )
  assert.deepStrictEqual(calls, ['/root'])
  assert.strictEqual(r.scanned, 1)
})

ok('walkSearch：depth=0 不限深度，按层级递归命中', async () => {
  const listDir = async (p) => {
    if (p === '/r') return [item('x.log', FILE_MODE), item('d1', DIR_MODE)]
    if (p === '/r/d1') return [item('d2', DIR_MODE)]
    if (p === '/r/d1/d2') return [item('deep.log', FILE_MODE)]
    return []
  }
  const hits = []
  await search.walkSearch(listDir, '/r', search.globToRe('*.log'), 0, () => false, (b) => hits.push(...b))
  assert.deepStrictEqual(hits.map((h) => h.path).sort(), ['/r/d1/d2/deep.log', '/r/x.log'])
})

ok('walkSearch：单个目录无权限不影响整体搜索', async () => {
  const listDir = async (p) => {
    if (p === '/r') return [item('ok.log', FILE_MODE), item('locked', DIR_MODE)]
    throw Object.assign(new Error('Permission denied'), { code: 4 })
  }
  const hits = []
  const r = await search.walkSearch(listDir, '/r', search.globToRe('*.log'), 0, () => false, (b) => hits.push(...b))
  assert.strictEqual(hits.length, 1)
  assert.ok(r.scanned >= 1)
})

ok('walkSearch：命中按 50 条一批回调', async () => {
  const batches = []
  const listDir = async () => Array.from({ length: 120 }, (_, i) => item(`f${i}.log`, FILE_MODE))
  await search.walkSearch(listDir, '/r', search.globToRe('*.log'), 1, () => false, (b) => batches.push(b.length))
  assert.ok(batches.every((n) => n <= 50), `批次大小超限：${batches}`)
  assert.strictEqual(batches.reduce((a, b) => a + b, 0), 120)
})

ok('walkSearch：取消后立即停止', async () => {
  let aborted = false
  const listDir = async (p) => {
    if (aborted) throw new Error('不应继续列目录')
    if (p === '/r') {
      aborted = true
      return [item('a.log', FILE_MODE), item('d', DIR_MODE)]
    }
    return [item('b.log', FILE_MODE)]
  }
  const hits = []
  const r = await search.walkSearch(listDir, '/r', search.globToRe('*.log'), 0, () => aborted, (b) => hits.push(...b))
  assert.ok(hits.length <= 1, `取消后仍产生命中：${hits.length}`)
  assert.ok(Number.isFinite(r.hits))
})

ok('walkSearch：秒/毫秒 mtime 均归一为秒', async () => {
  const hits = []
  const listDir = async () => [
    item('seconds.log', FILE_MODE, 1, 1700000000),
    item('millis.log', FILE_MODE, 2, 1700000012123)
  ]
  await search.walkSearch(listDir, '/r', search.globToRe('*.log'), 1, () => false, (b) => hits.push(...b))
  const by = Object.fromEntries(hits.map((h) => [h.name, h.modified]))
  assert.strictEqual(by['seconds.log'], 1700000000)
  assert.strictEqual(by['millis.log'], 1700000012)
})

ok('walkSearch：大目录树线性推进（6000 子目录）', async () => {
  const count = 6000
  const listDir = async (p) => {
    if (p === '/large') {
      return Array.from({ length: count }, (_, i) => item(`d${i}`, DIR_MODE, 0, 1700000000))
    }
    return []
  }
  const started = Date.now()
  const r = await search.walkSearch(listDir, '/large', search.globToRe('never-match'), 0, () => false, () => {}, 4)
  assert.strictEqual(r.scanned, count + 1)
  assert.ok(Date.now() - started < 5000, '大目录搜索不应退化为明显二次复杂度')
})

ok('hitToEntry：搜索命中可直接喂给面板 FileEntry', () => {
  const e = search.hitToEntry({ name: 'a.log', path: '/r/a.log', kind: 'file', size: 10, modified: 1 })
  assert.strictEqual(e.name, 'a.log')
  assert.strictEqual(e.kind, 'file')
  assert.strictEqual(e.isSymlink, false)
  assert.strictEqual(e.size, 10)
})

/* ---------------- 队列持久化 ---------------- */

const T = (over) => ({
  id: 'id1',
  name: 'a.bin',
  direction: 'upload',
  transferred: 10,
  total: 100,
  speed: 0,
  status: 'running',
  ...over
})

ok('持久化筛选：仅保留未完成任务（running/paused/queued + 可续传 error）', () => {
  const items = [
    T({ id: 'r' }),
    T({ id: 'p', status: 'paused' }),
    T({ id: 'q', status: 'queued' }),
    T({ id: 'e', status: 'error', canResume: true }),
    T({ id: 'x', status: 'error', canResume: false }),
    T({ id: 'd', status: 'done' }),
    T({ id: 'c', status: 'cancelled' })
  ]
  assert.deepStrictEqual(qp.unfinishedTransfers(items).map((i) => i.id).sort(), ['e', 'p', 'q', 'r'])
})

ok('持久化形态：只写 serverId，凭据/服务器对象不落盘', () => {
  const [one] = qp.unfinishedTransfers([T({ server: { id: 'srv1', password: 'p@ss', private_key: 'K' } })])
  assert.strictEqual(one.serverId, 'srv1')
  assert.strictEqual('server' in one, false)
  const json = JSON.stringify(qp.unfinishedTransfers([T({ server: { id: 'srv1', password: 'p@ss' } })]))
  assert.ok(!/p@ss|"server"/.test(json), json)
})

ok('持久化失败原因（≤300 字符，重启后可见）', () => {
  const [one] = qp.unfinishedTransfers([
    T({ id: 'e2', status: 'error', canResume: true, message: '上传失败（js/a.js）：Permission denied' })
  ])
  assert.strictEqual(one.message, '上传失败（js/a.js）：Permission denied')
  const [two] = qp.unfinishedTransfers([
    T({ id: 'e3', status: 'error', canResume: true, message: 'x'.repeat(500) })
  ])
  assert.strictEqual(two.message.length, 300)
})

ok('恢复去重：同路径重复条目保留进度最远的一条', () => {
  const server = { id: 'srv1', host: 'h', port: 22, username: 'u' }
  const persisted = [
    { id: 'd1', name: 'f', direction: 'upload', transferred: 100, total: 200, status: 'paused', canResume: true, sourcePath: '/l', destPath: '/r', serverId: 'srv1' },
    { id: 'd2', name: 'f', direction: 'upload', transferred: 150, total: 200, status: 'error', canResume: true, sourcePath: '/l', destPath: '/r', serverId: 'srv1' }
  ]
  const list = qp.mergeRestoredQueue(new Set(), persisted, () => server)
  assert.strictEqual(list.length, 1)
  assert.strictEqual(list[0].transferred, 150)
})

ok('恢复去重：不同服务器/路径不合并', () => {
  const server = { id: 'srv1', host: 'h', port: 22, username: 'u' }
  const persisted = [
    { id: 'e1', name: 'f', direction: 'upload', transferred: 10, total: 20, status: 'paused', canResume: true, sourcePath: '/l', destPath: '/r', serverId: 'srv1' },
    { id: 'e2', name: 'f', direction: 'upload', transferred: 10, total: 20, status: 'paused', canResume: true, sourcePath: '/l', destPath: '/r2', serverId: 'srv1' },
    { id: 'e3', name: 'f', direction: 'upload', transferred: 10, total: 20, status: 'paused', canResume: true, sourcePath: '/l', destPath: '/r', serverId: 'srv2' }
  ]
  const list = qp.mergeRestoredQueue(new Set(), persisted, () => server)
  assert.strictEqual(list.length, 3)
})

ok('恢复失败原因：读回转写（缺省回退「上次退出前失败」）', () => {
  const server = { id: 'srv1', host: 'h', port: 22, username: 'u' }
  const list = qp.mergeRestoredQueue(
    new Set(),
    [
      { id: 'e4', name: 'n.js', direction: 'upload', status: 'error', canResume: true, sourcePath: '/l/n.js', destPath: '/r/n.js', serverId: 'srv1', message: '上传失败（x）：Permission denied' },
      { id: 'e5', name: 'm.js', direction: 'upload', status: 'error', canResume: true, sourcePath: '/l/m.js', destPath: '/r/m.js', serverId: 'srv1' }
    ],
    () => server
  )
  assert.strictEqual(list[0].message, '上传失败（x）：Permission denied')
  assert.strictEqual(list[1].message, '上次退出前失败')
})

ok('恢复合并：running/queued 一律转 paused 且可续传', () => {
  const server = { id: 'srv1', host: 'h', port: 22, username: 'u' }
  const persisted = [
    { id: 'a', name: 'a', direction: 'upload', transferred: 1, total: 2, status: 'running', canResume: true, sourcePath: '/l', destPath: '/r', serverId: 'srv1' },
    { id: 'b', name: 'b', direction: 'download', transferred: 0, total: 9, status: 'queued', canResume: true, serverId: 'srv1' }
  ]
  const out = qp.mergeRestoredQueue(new Set(), persisted, (id) => (id === 'srv1' ? server : undefined))
  assert.deepStrictEqual(out.map((t) => t.status), ['paused', 'paused'])
  assert.ok(out.every((t) => t.canResume))
  assert.strictEqual(out[0].server, server)
})

ok('恢复合并：找不到原服务器 → error 行且不可续传（不静默丢弃）', () => {
  const out = qp.mergeRestoredQueue(
    new Set(),
    [{ id: 'a', name: 'a', direction: 'upload', transferred: 0, total: 1, status: 'paused', canResume: true, serverId: 'gone' }],
    () => undefined
  )
  assert.strictEqual(out.length, 1)
  assert.strictEqual(out[0].status, 'error')
  assert.strictEqual(out[0].canResume, false)
  assert.match(out[0].message, /找不到原服务器/)
})

ok('恢复合并：与现有队列 id 重复的条目跳过（幂等）', () => {
  const persisted = [
    { id: 'dup', name: 'x', direction: 'upload', transferred: 0, total: 1, status: 'paused', canResume: true, serverId: 's' },
    { id: 'new', name: 'y', direction: 'upload', transferred: 0, total: 1, status: 'paused', canResume: true, serverId: 's' }
  ]
  const out = qp.mergeRestoredQueue(new Set(['dup']), persisted, () => ({ id: 's', host: 'h', port: 22, username: 'u' }))
  assert.deepStrictEqual(out.map((t) => t.id), ['new'])
})

ok('恢复合并：脏数据（未知方向/负数/超长字符串）被吸收，不崩溃', () => {
  const out = qp.mergeRestoredQueue(
    new Set(),
    [
      null,
      'nope',
      { id: 'a', name: 'n', direction: 'teleport', transferred: -5, total: NaN, status: 'weird', serverId: 's' },
      { id: 'b', name: 'n2', direction: 'upload', transferred: 1.7, total: 3, status: 'paused', canResume: true, serverId: 's' }
    ],
    () => ({ id: 's', host: 'h', port: 22, username: 'u' })
  )
  assert.strictEqual(out.length, 1)
  assert.strictEqual(out[0].transferred, 1)
  assert.strictEqual(out[0].status, 'paused')
})

ok('恢复合并：删除任务无需服务器即可恢复为 paused', () => {
  const out = qp.mergeRestoredQueue(
    new Set(),
    [{ id: 'd', name: 'rm', direction: 'delete', transferred: 3, total: 10, status: 'running', canResume: false, serverId: '' }],
    () => undefined
  )
  assert.strictEqual(out.length, 1)
  assert.strictEqual(out[0].status, 'paused')
})

/* ---------------- 批量重命名 ---------------- */

const names = (...ns) => ns.map((n) => ({ name: n }))
const OPT = (over) => ({ mode: 'findreplace', find: '', replace: '', caseSensitive: true, multiline: false, ...over })

ok('查找替换：大小写敏感与全量替换', () => {
  const p = br.planBatchRename(names('IMG_1_IMG.png'), [], OPT({ find: 'IMG', replace: '照片' }))
  assert.strictEqual(p.rows[0].to, '照片_1_照片.png')
  assert.strictEqual(p.ok, 1)
  const insensitive = br.planBatchRename(names('Ab-ab.txt'), [], OPT({ find: 'AB', replace: 'x', caseSensitive: false }))
  assert.strictEqual(insensitive.rows[0].to, 'x-x.txt')
})

ok('正则：捕获组模板 + 多行 + 非法表达式报错', () => {
  const p = br.planBatchRename(names('IMG_0001.jpg'), [], OPT({ mode: 'regex', find: '^IMG_(\\d+)', replace: 'photo-$1' }))
  assert.strictEqual(p.rows[0].to, 'photo-0001.jpg')
  const bad = br.planBatchRename(names('a'), [], OPT({ mode: 'regex', find: '([' }))
  assert.ok(bad.error, '非法正则应返回 error')
  assert.strictEqual(bad.ok, 0)
  const empty = br.planBatchRename(names('a'), [], OPT({ mode: 'regex', find: '' }))
  assert.ok(empty.error)
})

ok('前后缀：空查找也可执行，前缀+后缀同时生效', () => {
  const p = br.planBatchRename(names('a.txt'), [], OPT({ mode: 'affix', find: '2026-', replace: '.bak' }))
  assert.strictEqual(p.rows[0].to, '2026-a.txt.bak')
  assert.strictEqual(p.ok, 1)
})

ok('冲突：批次内新名重复 → 后者跳过并给出原因', () => {
  const p = br.planBatchRename(names('IMG_1.log', 'IMG_1.LOG'), [], OPT({ find: '.log', replace: '.txt', caseSensitive: false }))
  assert.strictEqual(p.ok, 1)
  assert.strictEqual(p.conflicts, 1)
  assert.strictEqual(p.rows[0].to, 'IMG_1.txt')
  assert.strictEqual(p.rows[1].to, 'IMG_1.txt')
  assert.match(p.rows[1].conflict, /新名称重复/)
})

ok('冲突：与未选中文件撞名 → 跳过（大小写不敏感文件系统）', () => {
  const p = br.planBatchRename(names('a.txt'), ['README.TXT'], OPT({ find: 'a', replace: 'readme' }))
  assert.strictEqual(p.conflicts, 1)
  assert.match(p.rows[0].conflict, /与现有文件重名/)
})

ok('冲突：非法字符（斜杠 / 空名 / 点号）→ 跳过', () => {
  const p = br.planBatchRename(names('a.txt', 'b.txt', 'c.txt'), [], OPT({ find: '.', replace: '/' }))
  assert.strictEqual(p.ok, 0)
  assert.ok(p.rows.every((r) => /非法/.test(r.conflict || '')), JSON.stringify(p.rows))
  const emptyTo = br.planBatchRename(names('x.txt'), [], OPT({ find: 'x.txt', replace: '' }))
  assert.match(emptyTo.rows[0].conflict, /非法/)
})

ok('未变化项不计入可执行也不计入冲突', () => {
  const p = br.planBatchRename(names('a.txt', 'b.txt'), [], OPT({ find: 'zzz', replace: 'y' }))
  assert.strictEqual(p.ok, 0)
  assert.strictEqual(p.conflicts, 0)
  assert.ok(p.rows.every((r) => r.unchanged))
})

ok('M/K 统计：可执行数与跳过数分别累计', () => {
  // 三个文件都收敛到同名 → 1 项可执行，2 项重复跳过
  const p = br.planBatchRename(names('1.log', '2.log', '3.log'), [], OPT({ mode: 'regex', find: '^\\d', replace: '0' }))
  assert.strictEqual(p.ok, 1)
  assert.strictEqual(p.conflicts, 2)
  assert.strictEqual(p.rows.filter((r) => r.unchanged).length, 0)
})

/* ---------------- 拖出到系统 ---------------- */

ok('拖出：32MB 以上需要确认，以下自动准备', () => {
  const MB = 1024 * 1024
  const r = dnd.splitByAutoLimit([
    { name: 'small', size: 5 * MB },
    { name: 'edge', size: 32 * MB },
    { name: 'big', size: 80 * MB }
  ])
  assert.deepStrictEqual(r.auto.map((i) => i.name), ['small', 'edge'])
  assert.deepStrictEqual(r.needConfirm.map((i) => i.name), ['big'])
})

ok('拖出：临时路径只取文件名，拒绝路径逃逸', () => {
  assert.strictEqual(dnd.dndLocalPath('/tmp/dnd', 'a.txt'), '/tmp/dnd/a.txt')
  assert.strictEqual(dnd.dndLocalPath('/tmp/dnd', '../../etc/passwd'), '/tmp/dnd/passwd')
  assert.strictEqual(dnd.dndLocalPath('/tmp/dnd/', 'C:\\x\\y.log'), '/tmp/dnd/y.log')
  assert.strictEqual(dnd.dndLocalPath('/tmp/dnd', '..'), '/tmp/dnd/file')
})

ok('拖出：指针越出窗口即判定为拖出意图', () => {
  assert.strictEqual(dnd.isOutsideWindow(10, 10, 900, 600), false)
  assert.strictEqual(dnd.isOutsideWindow(-1, 10, 900, 600), true)
  assert.strictEqual(dnd.isOutsideWindow(901, 10, 900, 600), true)
  assert.strictEqual(dnd.isOutsideWindow(10, 601, 900, 600), true)
  assert.strictEqual(dnd.DND_MAX_FILES, 32)
})

ok('removalNeedsCancel：仅 paused/queued 需先通知主进程（审查 #59）', () => {
  assert.strictEqual(qp.removalNeedsCancel('paused'), true)
  assert.strictEqual(qp.removalNeedsCancel('queued'), true)
  assert.strictEqual(qp.removalNeedsCancel('running'), false)
  assert.strictEqual(qp.removalNeedsCancel('done'), false)
  assert.strictEqual(qp.removalNeedsCancel('error'), false)
  assert.strictEqual(qp.removalNeedsCancel(''), false)
})

ok('clearShouldNotifyMain：清空横幅对真暂停项要 cancel、对重启幽灵项跳过（审查 #88）', () => {
  // 本会话真 paused（不在 restoredIdsRef）→ 必须唤醒闸门
  assert.strictEqual(qp.clearShouldNotifyMain('paused', false), true)
  assert.strictEqual(qp.clearShouldNotifyMain('queued', false), true)
  // 纯重启幽灵项（主进程无任务）→ 跳过
  assert.strictEqual(qp.clearShouldNotifyMain('paused', true), false)
  assert.strictEqual(qp.clearShouldNotifyMain('queued', true), false)
  // error/done 主进程已结束，无论来源都不通知
  assert.strictEqual(qp.clearShouldNotifyMain('error', false), false)
  assert.strictEqual(qp.clearShouldNotifyMain('done', false), false)
})

flush().then(() => {
  console.log(`\n${fail ? '✖' : '✓'} transfer-enhance: ${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
})
