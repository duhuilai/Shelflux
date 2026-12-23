// 通用 Electron 测试桩：覆盖本项目主进程用到的 API，避免触碰真实用户数据或打开外部程序。
const os = require('os')
const path = require('path')

const state = {
  userData: path.join(os.tmpdir(), 'shelflux-test-userdata'),
  version: '0.2.0',
  opened: [],
  external: [],
  revealed: [],
  trashed: [],
  clipboard: ''
}

const emptyImage = {
  isEmpty: () => true,
  resize: () => emptyImage,
  toDataURL: () => '',
  toPNG: () => Buffer.alloc(0)
}

module.exports = {
  app: {
    getPath: (name) => {
      if (name === 'userData') return state.userData
      if (name === 'appData') return path.join(state.userData, 'AppData', 'Roaming')
      if (name === 'downloads') return os.tmpdir()
      return os.tmpdir()
    },
    getVersion: () => state.version
  },
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null,
    fromWebContents: () => null
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
    showMessageBox: async () => ({ response: 0, checkboxChecked: false })
  },
  shell: {
    openPath: async (p) => {
      state.opened.push(p)
      return ''
    },
    openExternal: async (url) => {
      state.external.push(url)
      return ''
    },
    showItemInFolder: (p) => {
      state.revealed.push(p)
    },
    trashItem: async (p) => {
      state.trashed.push(p)
    }
  },
  nativeImage: {
    createFromPath: () => emptyImage,
    createFromBuffer: () => emptyImage,
    createEmpty: () => emptyImage
  },
  clipboard: {
    writeText: (text) => {
      state.clipboard = String(text)
    },
    readText: () => state.clipboard
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`enc:${text}`, 'utf8'),
    decryptString: (buf) => {
      const text = Buffer.from(buf).toString('utf8')
      if (!text.startsWith('enc:')) throw new Error('无法解密')
      return text.slice(4)
    }
  },
  __state: state,
  __reset: () => {
    state.opened = []
    state.external = []
    state.revealed = []
    state.trashed = []
    state.clipboard = ''
  }
}
