// known-hosts 桩：keepalive 测试只验证 buildConnectConfig，不触发主机密钥逻辑
module.exports = {
  findKnownHost: () => null,
  knownHostsFor: () => [],
  trustHost: () => {},
  upgradeKnownHost: () => {},
  removeKnownHost: () => {},
  clearKnownHosts: () => {}
}