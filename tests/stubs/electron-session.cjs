// session-log 测试专用 electron 桩：
// - app.getPath('userData') 指向固定测试目录（不触碰真实用户数据）
// - shell.openPath 记录调用而不真正打开文件管理器
// - BrowserWindow.getAllWindows 返回可注入的假窗口，用于捕获 session-log-error 事件
const state = {
  opened: [],
  events: [],
  windows: []
}
module.exports = {
  app: {
    getPath: (name) => (name === 'userData' ? '/tmp/shelflux-test-userdata' : '/tmp')
  },
  shell: {
    openPath: async (p) => {
      state.opened.push(p)
      return ''
    }
  },
  BrowserWindow: {
    getAllWindows: () => state.windows
  },
  __state: state
}