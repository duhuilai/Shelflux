# 发布检查清单 · Shelflux v1.11.0（2026-11-27）

## 版本

- [x] 版本号已更新：`package.json` / `package-lock.json` = 1.11.0
- [x] `CHANGELOG.md` 已写 `[1.11.0]`
- [x] README 功能与快捷键已同步

## 构建

- [x] `npm run typecheck` 通过
- [x] `npm test` 通过（35 套件 / 约 311 条断言）
- [x] `npm run build` 通过
- [x] `npm run dist` 通过（macOS arm64）
- [x] 目标平台/架构：macOS 14+ arm64（Apple Silicon）
- [x] native 依赖可用：node-pty / cpu-features

## 验证

- [x] 打包应用冷启动成功：页面标题 `Shelflux`，DOM `readyState=complete`
- [x] 打包应用空态、侧边栏、按钮渲染正常；1280 宽无横向滚动
- [x] 核心回归：上传 9/9、下载 8/8、远端复制 7/7、上传核验 4/4、
      高亮规则 13/13、设置迁移 18/18
- [x] 三档窗口（1280/1024/900）截图均满足 `scrollWidth === innerWidth`
- [x] 覆盖安装不清理 userData（服务器配置与设置保留）
- [x] 回滚产物保留：release/ 下保留 1.10.1、1.10.2 安装包

## 签名（本次未完成）

- [ ] macOS 签名 + 公证：本次 `CSC_IDENTITY_AUTO_DISCOVERY=false`，identity=null
- [ ] Windows 代码签名（本次未构建 Windows 包）

> 未签名分发：首次打开需右键 →「打开」，或在「系统设置 → 隐私与安全性」中允许。

## 交付记录

| 产物 | 大小 | SHA256 |
|------|------|--------|
| `release/Shelflux-1.11.0-arm64.dmg` | 104.4 MB（99.6 MiB） | `e7d13d479caf54d5faf994db4a40dd4edd58eec8e9d5f51847929fc022554958` |
| `release/Shelflux-1.11.0-arm64-mac.zip` | 99.2 MB（94.6 MiB） | `77d11c00f7ee355ed01c989e2b844d1d4913364255ee577da6ec7c2937153b7b` |

冒烟结论：packaged app 冷启动成功，主界面渲染正常、无横向滚动；
未签名，分发需提示右键打开。截图见 `.devflow/screens/` 中「打包应用-1.11.0冷启动」。

## 已知边界与补测项

- 自动化使用 mock SFTP/SSH 通道与组件场景；真实服务器弱网、超时、权限、
  服务端 SFTP 实现差异（OpenSSH / ProFTPD / Windows OpenSSH）仍需目标环境补测。
- 大文件（>10 GB）、超长路径、海量小文件目录、中文/Emoji 文件名需实机压测。
- 未覆盖的对标项：Xftp 快速连接/站点管理器导入、定时同步、多标签双栏对比；
  Xshell 触发器脚本、键映射、会话日志回放、ZMODEM。已登记后续路线图。
- macOS 未签名；Windows/Linux 安装包本轮未产出。

## 回滚

- 安装旧版 DMG 覆盖即可回滚；userData 不做迁移删除，配置向后兼容。
- 若传输异常，可回退到 `release/Shelflux-1.10.2-arm64.dmg`。

---

# 发布检查清单 · Shelflux v1.11.1（2026-11-28）

## 版本

- [x] `package.json` / `package-lock.json` = 1.11.1
- [x] `CHANGELOG.md` 新增 `[1.11.1]`（打开方式优化 + 扩展名键修复）
- [x] README 功能行补充「打开方式」

## 构建

- [x] `npm run typecheck`（renderer + node）通过
- [x] `npm test` 全量通过
- [x] `npm run build` 通过
- [x] `npm run dist` 通过（macOS arm64，`CSC_IDENTITY_AUTO_DISCOVERY=false`）
- [x] native 依赖：node-pty / cpu-features 重新编译成功

## 验证

- [x] 打包应用冷启动：`title=Shelflux`、`readyState=complete`、无渲染异常
- [x] 打包应用 1280 宽：`scrollWidth=1280`，无横向滚动
- [x] `ft-open-with` 15 条断言全绿（含冷缓存两段式刷新、无扩展名空态、双击默认应用回归）
- [x] 回归：`ft-sftp-archive` 10/10、`ft-sftp-select` 13/13、`ft-open-large` 3/3
- [x] 双主题截图：深色 / Sand 亮色，默认应用态，900 最小窗口

## 签名（本次未完成）

- [ ] macOS 签名 + 公证（identity=null）
- [ ] Windows 代码签名（本轮未构建 Windows 包）

> 未签名分发：首次打开需右键 →「打开」，或在「系统设置 → 隐私与安全性」中允许。

## 交付记录

| 产物 | 大小 | SHA256 |
|------|------|--------|
| `release/Shelflux-1.11.1-arm64.dmg` | 100 MB | `24b64da404e408bed214f4ba14ae676a72299baa9a83c290c6d1d49c92447db5` |
| `release/Shelflux-1.11.1-arm64-mac.zip` | 95 MB | `a14542da75fba83f327115aa5ad4aae40b769af9aab0e66c5c25f2a327bd8697` |

冒烟：packaged app 冷启动成功、主界面渲染正常、无横向滚动，截图见
`.devflow/screens/打包应用-1.11.1冷启动-1280x800-110001.png`。

## 已知边界与补测项

- 「打开方式」自动化基于 mock 通道：真实 macOS 关联应用列表/图标、Windows 回退列表需目标机复核。
- 真实服务器权限拒绝、应用被卸载/移动后的系统报错文案需真机验证。
- 其余传输与终端能力边界同 v1.11.0。

## 回滚

- 覆盖安装 `release/Shelflux-1.11.0-arm64.dmg` 即可回滚；userData 向后兼容
  （`defaultApps` 旧 `js` 键读取时自动迁移，不回写脏数据）。

## v1.11.6 发布检查（2026-12-01）

- [x] 版本号 `package.json` / `package-lock.json` 升至 1.11.6，CHANGELOG 已记录
- [x] 全量单元测试通过；`ft-sidebar-selection` 12/12
- [x] 回归：`ft-sftp-move` 11/11、`ft-hotkey` 24/24、`ft-queue-keyboard` 27/27
- [x] 截图：深色/沙色 1280×800、1024×768、900×700，均无横向滚动
- [ ] macOS 签名 + 公证（identity=null，沿用未签名分发说明）

## v1.11.7 发布检查（2026-12-02）

### 版本与文档

- [x] `package.json` / `package-lock.json` = 1.11.7
- [x] `CHANGELOG.md` 已写 `[1.11.7]`
- [x] README 侧边栏说明与快捷键表已同步
- [x] `.devflow/design.md` / `review.md` / `test-plan.md` / `polish.md` 已更新

### 构建与产物

- [x] `npm run typecheck` 通过
- [x] `npm test` 通过（38 套件 / 338 断言）
- [x] `npm run build` 通过
- [x] `npm run pack` 通过（macOS arm64）
- [x] `release/mac-arm64/Shelflux.app` 版本号 1.11.7，bundle 约 245 MB

### 验证

- [x] 组件级 `ft-sidebar-nav` 19/19（N1–N18 + Z0）
- [x] 回归：`ft-sidebar-selection` 12/12、`ft-sftp-move` 11/11、
      `ft-hotkey` 24/24、`ft-queue-keyboard` 27/27
- [x] 打包应用冷启动成功：`title=Shelflux`、`readyState=complete`、侧边栏渲染、
      13 台真实配置行可读，1280 宽 `scrollWidth=1280` 无横向滚动
- [x] 截图证据：`v1.11.7-nav-1280-dark/sand.png`、`v1.11.7-nav-1024.png`、
      `v1.11.7-nav-900.png`、`v1.11.7-packaged-1280.png`
- [x] 覆盖安装保留 userData：沿用既有 Electron userData 路径，本次未改存储结构

### 交付记录

| 产物 | 大小 | SHA256 |
|------|------|--------|
| `release/Shelflux-0.01-arm64.dmg` | 99.6 MB | `2811207eb2fcddf9ab5f36109fa9e2287c3cec59f566f2c2b14890b43fca7fc1` |
| `release/Shelflux-0.01-arm64.zip` | 94.6 MB | `249a6ae0c316ef56707fa576e5f35ee3a261c85f49e63d34188f8074857c8652` |

### GitHub 交付

- [x] 历史 Release（25 个，含 2 个 Draft）与 26 个标签全部删除，核对后均为 0
- [x] `main` 已更新为 Electron 实现（旧 Tauri 源码与构建脚本移除）
- [x] 发布 `v0.01`（Latest），上传 DMG + ZIP，下载校验 HTTP 200
- [x] 发布地址：https://github.com/duhuilai/Shelflux/releases/tag/v0.01

### 签名

- [ ] macOS 签名 + 公证：本次未签名（identity=null）

> 未签名分发：首次打开需右键 →「打开」，或在「系统设置 → 隐私与安全性」中允许。

### 回滚

- 覆盖安装 `release/Shelflux-1.11.1-arm64.dmg` 可回滚；配置与快捷键结构向后兼容。
- 本次仅改渲染层列表交互与分组折叠逻辑，无主进程 IPC / 存储结构变更。

## v0.01 重新发布检查（2026-12-02）

### 版本与文档

- [x] 对外发布版本：**0.01**（GitHub 标签 `v0.01`，安装包名 `Shelflux-0.01-arm64.*`）
- [x] 内部 SemVer：`package.json` / `package-lock.json` = 0.1.0（SemVer 不允许前导零）
- [x] 应用内展示版本映射为 0.01（About / 诊断信息 / 更新桩）
- [x] `CHANGELOG.md` 清空历史记录，仅保留 0.01
- [x] `README.md` 标注当前版本 0.01

### 构建与产物

- [x] `npm run typecheck` 通过
- [x] `npm test` 通过（38 套件 / 338 断言）
- [x] `npm run dist` 通过（macOS arm64，DMG + ZIP）
- [x] 旧打包产物已从 `release/` 移出，目录只保留 0.01

### 签名

- [ ] macOS 签名 + 公证：本次未签名（identity=null）
