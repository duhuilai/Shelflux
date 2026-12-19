// known-hosts 桩：keepalive 测试只验证 buildConnectConfig，不触发主机密钥逻辑
let trustHandler = () => {}
module.exports = {
  findKnownHost: () => null,
  knownHostsFor: () => [],
  trustHost: (entry) => trustHandler(entry),
  removeKnownHost: () => {},
  clearKnownHosts: () => {},
  writeCliKnownHostsFile: () => { throw new Error('stub: no trusted host') },
  __setTrustHandler: (fn) => { trustHandler = typeof fn === 'function' ? fn : () => {} },
  __reset: () => { trustHandler = () => {} }
}
