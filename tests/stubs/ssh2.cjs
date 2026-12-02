// ssh2 桩：keepalive 测试只调用 buildConnectConfig / setKeepaliveSettings，
// 不建立真实连接。Client 仅需可构造。
const { EventEmitter } = require('events')
class Client extends EventEmitter {
  connect() {}
  end() {}
  destroy() {}
  sftp(cb) {
    setImmediate(() => cb(new Error('ssh2 stub: no sftp')))
  }
}
module.exports = { Client }