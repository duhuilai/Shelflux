// ProxyJump 测试用 ssh2 桩：可编程的 Client（ready / error / forwardOut），
// 记录全部实例与 forwardOut 调用，供断言跳板流程。
const { EventEmitter } = require('events')
const { Duplex } = require('stream')

const ctrl = {
  failConnectByUsername: null, // 指定 username 的连接直接失败
  failForward: null, // 非空则 forwardOut 报错
  forwardCalls: [],
  clients: [],
  streams: [],
  reset() {
    this.failConnectByUsername = null
    this.failForward = null
    this.forwardCalls = []
    this.clients = []
    this.streams = []
  }
}

class FakeStream extends Duplex {
  constructor() {
    super()
    this.isFakeJumpStream = true
  }
  _read() {}
  _write(_chunk, _enc, cb) {
    cb()
  }
}

class Client extends EventEmitter {
  constructor() {
    super()
    this.cfg = null
    this.ended = false
    ctrl.clients.push(this)
  }
  connect(cfg) {
    this.cfg = cfg
    setImmediate(() => {
      if (ctrl.failConnectByUsername && cfg.username === ctrl.failConnectByUsername) {
        this.emit('error', new Error('All configured authentication methods failed'))
      } else {
        this.emit('ready')
      }
    })
  }
  forwardOut(origIp, origPort, destHost, destPort, cb) {
    ctrl.forwardCalls.push({ origIp, origPort, destHost, destPort })
    setImmediate(() => {
      if (ctrl.failForward) {
        cb(new Error(ctrl.failForward))
        return
      }
      const stream = new FakeStream()
      ctrl.streams.push(stream)
      cb(null, stream)
    })
  }
  end() {
    if (this.ended) return
    this.ended = true
    this.emit('close')
  }
  destroy() {
    this.ended = true
  }
  sftp(cb) {
    setImmediate(() => cb(new Error('ssh2 jump stub: no sftp')))
  }
}

module.exports = { Client, __ctrl: ctrl }
