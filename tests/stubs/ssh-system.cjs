// ssh-system 桩：测试环境不提供 launchd 隧道
module.exports = {
  getLaunchdTunnel: async () => {
    throw new Error('ssh-system stub: launchd tunnel unavailable in tests')
  }
}