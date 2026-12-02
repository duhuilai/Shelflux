// Fake SSH client implementing the subset port-forward.ts uses.
const { EventEmitter } = require('events')
class FakeClient extends EventEmitter {
  constructor(opts) {
    super()
    this.opts = opts || {}
    this.destroyed = false
    this.forwardInCalls = []
    this.unforwardInCalls = []
    this.endCalls = 0
    this.assignedPort = 18111
  }
  forwardOut(srcHost, srcPort, destHost, destPort, cb) {
    const { PassThrough } = require('stream')
    if (this.failForwardOut) return setImmediate(() => cb(new Error('forward-out denied')))
    const stream = new PassThrough()
    stream.on('data', () => {}) // flowing
    setImmediate(() => {
      if (this.remoteEcho) stream.on('data', (d) => stream.write(d))
      cb(null, stream)
    })
  }
  forwardIn(addr, port, cb) {
    this.forwardInCalls.push([addr, port])
    if (this.failForwardIn) return setImmediate(() => cb(new Error('administratively prohibited')))
    setImmediate(() => cb(null, port || this.assignedPort))
  }
  unforwardIn(addr, port, cb) {
    this.unforwardInCalls.push([addr, port])
    if (cb) setImmediate(cb)
  }
  end() {
    this.endCalls++
    this.destroyed = true
    this.emit('close')
  }
  destroy() {
    this.destroyed = true
  }
}
const state = { clients: [], failNextConnect: null, delayMs: 0 }
async function createDedicatedClient(server) {
  if (state.failNextConnect) {
    const e = state.failNextConnect
    state.failNextConnect = null
    throw e
  }
  if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs))
  const c = new FakeClient({ server })
  state.clients.push(c)
  return c
}
module.exports = { createDedicatedClient, FakeClient, __state: state }

// ---- SFTP 传输测试所需的额外导出 ----
const { Readable } = require('stream')

function remoteDirname(p) {
  const i = p.lastIndexOf('/')
  return i <= 0 ? '/' : p.slice(0, i)
}

function remoteBase(p) {
  return p.slice(p.lastIndexOf('/') + 1)
}

class FakeSftp {
  constructor() {
    this.calls = []
    this.files = new Map()
    this.dirs = new Set(['/'])
    this.symlinks = new Set()
    this.mtimes = new Map()
    this.stats = null
    this.handles = new Map()
    this.nextHandle = 1
    this.failWrite = null
    this.failWriteAfter = false
    this.failWriteOnce = false
    this.failClose = null
    this.statErr = null
    this.rplusUnsupported = false
    this.failRename = null
    this.posixRenameUnsupported = false
    this.openCount = 0
    this.maxOpen = 0
    this.failReadAlways = null
    this.failReadAfterBytes = 0
    this.readDelayMs = 0
    this.readChunkSize = 16 * 1024
    this.activeReads = 0
    this.maxActiveReads = 0
    this.readCalls = []
  }

  stat(p, cb) {
    setImmediate(() => this._stat(p, cb))
  }

  lstat(p, cb) {
    setImmediate(() => this._stat(p, cb))
  }

  _stat(p, cb) {
    if (this.statErr) return cb(this.statErr)
    const custom = this.stats && this.stats[p] !== undefined ? this.stats[p] : null
    const file = this.files.get(p)
    const isDir = custom ? !!custom.directory : this.dirs.has(p)
    const isLink = custom ? !!custom.symlink : this.symlinks.has(p)
    if (!file && !isDir && !isLink) return cb(null, undefined)
    const size = custom && custom.size !== undefined ? custom.size : file ? file.length : 0
    const mtime = custom && custom.mtime !== undefined ? custom.mtime : this.mtimes.get(p) || 1700000000
    cb(null, {
      size,
      mtime,
      mode: isLink ? 0o120777 : isDir ? 0o040755 : 0o100644,
      isDirectory: () => isDir,
      isSymbolicLink: () => isLink,
      isFile: () => !isDir && !isLink
    })
  }

  readdir(p, cb) {
    setImmediate(() => {
      const names = new Set()
      for (const key of [...this.files.keys(), ...this.dirs, ...this.symlinks]) {
        if (key === p) continue
        if (remoteDirname(key) === p) names.add(remoteBase(key))
      }
      const list = [...names].map((filename) => {
        const path = p === '/' ? `/${filename}` : `${p}/${filename}`
        const file = this.files.get(path)
        const isDir = this.dirs.has(path)
        const isLink = this.symlinks.has(path)
        return {
          filename,
          attrs: {
            size: file ? file.length : 0,
            mtime: this.mtimes.get(path) || 1700000000,
            mode: isLink ? 0o120777 : isDir ? 0o040755 : 0o100644
          }
        }
      })
      cb(null, list)
    })
  }

  mkdir(p, cb) {
    setImmediate(() => {
      if (this.dirs.has(p)) return cb(new Error('Failure: already exists'))
      this.dirs.add(p)
      this.calls.push(['mkdir', p])
      cb(null)
    })
  }

  open(p, flags, cb) {
    setImmediate(() => {
      this.calls.push(['open', p, flags])
      if (flags === 'r+' && this.rplusUnsupported) return cb(new Error('r+ unsupported'))
      if (flags === 'r+' && !this.files.has(p)) return cb(new Error('No such file'))
      if (flags === 'w') this.files.set(p, Buffer.alloc(0))
      const handle = Buffer.from(`h${this.nextHandle++}`)
      this.handles.set(handle.toString('hex'), p)
      this.openCount++
      this.maxOpen = Math.max(this.maxOpen, this.openCount)
      cb(null, handle)
    })
  }

  write(handle, buf, off, len, position, cb) {
    setImmediate(() => {
      const p = this.handles.get(handle.toString('hex'))
      if (!p) return cb(new Error('No such handle'))
      if (this.failWrite && !this.failWriteAfter) {
        const msg = this.failWrite
        if (this.failWriteOnce) this.failWrite = null
        return cb(new Error(msg))
      }
      const cur = this.files.get(p) || Buffer.alloc(0)
      const end = position + len
      const next = Buffer.alloc(Math.max(cur.length, end))
      cur.copy(next)
      buf.copy(next, position, off, off + len)
      this.files.set(p, next)
      this.calls.push(['write', position, len, p])
      if (this.failWrite && this.failWriteAfter) return cb(new Error(this.failWrite))
      cb(null)
    })
  }

  close(handle, cb) {
    setImmediate(() => {
      this.handles.delete(handle.toString('hex'))
      this.openCount = Math.max(0, this.openCount - 1)
      if (this.failClose) return cb(new Error(this.failClose))
      cb(null)
    })
  }

  unlink(p, cb) {
    setImmediate(() => {
      this.files.delete(p)
      this.calls.push(['unlink', p])
      cb(null)
    })
  }

  rename(from, to, cb) {
    setImmediate(() => {
      if (this.failRename) return cb(new Error(this.failRename))
      if (this.files.has(to) || this.dirs.has(to)) return cb(new Error('Failure'))
      const data = this.files.get(from)
      if (!data) return cb(new Error('No such file'))
      this.files.set(to, data)
      this.files.delete(from)
      this.calls.push(['rename', from, to])
      cb(null)
    })
  }

  ext_openssh_rename(from, to, cb) {
    setImmediate(() => {
      if (this.posixRenameUnsupported) return cb(new Error('Unsupported extension'))
      if (this.failRename) return cb(new Error(this.failRename))
      const data = this.files.get(from)
      if (!data) return cb(new Error('No such file'))
      this.files.set(to, data)
      this.files.delete(from)
      this.calls.push(['ext_rename', from, to])
      cb(null)
    })
  }

  createReadStream(p, opts = {}) {
    const data = this.files.get(p)
    if (!data) {
      const rs = new Readable({ read() {} })
      setImmediate(() => rs.destroy(new Error('No such file')))
      return rs
    }
    const start = opts.start || 0
    const end = opts.end === undefined ? data.length - 1 : Math.min(opts.end, data.length - 1)
    this.readCalls.push({ path: p, start, end })
    this.activeReads++
    this.maxActiveReads = Math.max(this.maxActiveReads, this.activeReads)
    let pos = start
    let sent = 0
    let pending = false
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      this.activeReads = Math.max(0, this.activeReads - 1)
    }
    const rs = new Readable({
      read: () => {
        if (pending || finished) return
        pending = true
        setTimeout(() => {
          pending = false
          if (finished || rs.destroyed) return finish()
          if (pos > end) {
            finish()
            rs.push(null)
            return
          }
          if (this.failReadAlways && sent >= this.failReadAfterBytes) {
            finish()
            rs.destroy(new Error(this.failReadAlways))
            return
          }
          const n = Math.min(this.readChunkSize, end - pos + 1)
          const chunk = data.subarray(pos, pos + n)
          pos += n
          sent += n
          rs.push(chunk)
          if (pos > end) {
            finish()
            rs.push(null)
          }
        }, this.readDelayMs)
      }
    })
    rs.on('close', finish)
    return rs
  }

  /** 写流：同目录暂存复制的落盘语义（无 flags 截断，'a' 追加） */
  createWriteStream(p, opts = {}) {
    const { Writable } = require('stream')
    const append = opts.flags === 'a'
    let offset = append ? (this.files.get(p) || Buffer.alloc(0)).length : 0
    this.files.set(p, append ? this.files.get(p) || Buffer.alloc(0) : Buffer.alloc(0))
    const self = this
    const ws = new Writable({
      highWaterMark: 4 * 1024,
      write(chunk, _enc, cb) {
        setImmediate(() => {
          if (self.failWriteStream) return cb(new Error(self.failWriteStream))
          const cur = self.files.get(p) || Buffer.alloc(0)
          const end = offset + chunk.length
          const next = Buffer.alloc(Math.max(cur.length, end))
          cur.copy(next)
          chunk.copy(next, offset)
          self.files.set(p, next)
          self.calls.push(['writeStream', offset, chunk.length, p])
          offset = end
          cb()
        })
      }
    })
    return ws
  }

  utimes(p, a, m, cb) {
    setImmediate(cb)
  }
}
const state2 = { cancelled: new Set(), invalidated: 0, getSftpCalls: 0, nextError: null, fake: null }
async function getSftp() {
  state2.getSftpCalls++
  if (state2.nextError) throw state2.nextError
  return state2.fake || new FakeSftp()
}
function isCancelled(id) { return state2.cancelled.has(id) }
function clearCancelled(id) { state2.cancelled.delete(id) }
function invalidateSftp() { state2.invalidated++ }
module.exports.getSftp = getSftp
module.exports.isCancelled = isCancelled
module.exports.clearCancelled = clearCancelled
module.exports.invalidateSftp = invalidateSftp
module.exports.sshExec = async () => {
  throw new Error('sshExec unavailable in stub')
}
module.exports.__tstate = state2
module.exports.FakeSftp = FakeSftp
