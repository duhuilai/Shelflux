# 发布交付记录 · Shelflux

## 版本与范围

- 对外版本：**0.01**（GitHub 标签 `v0.01`，Release 展示名 `0.01`）
- 内部 SemVer：`package.json` / `package-lock.json` 为 `0.1.0`（SemVer 不允许前导零）
- 状态：已完成最终安全复核、Windows 原生构建、GitHub Release 发布与产物校验
- 构建完成时间：2026-12-19 10:52:11（Asia/Shanghai，UTC `2026-12-19T02:52:11Z`）
- GitHub Actions 运行：<https://github.com/duhuilai/Shelflux/actions/runs/50433842202>（提交 `44984ab`，结论 `success`）

## 构建矩阵

| 平台 | 架构 | 产物 | 构建方式 |
|---|---|---|---|
| Windows | x64 | `Shelflux-0.01-x64.exe`、`.exe.blockmap`、`.exe.sha256` | GitHub Actions `windows-latest` + NSIS |
| macOS | arm64 | 本地开发构建验证；未纳入本次 Windows GitHub Release | electron-builder |

## 发布前检查

- [x] `CHANGELOG.md` 只保留 0.01 当前版本记录
- [x] 删除历史 GitHub Release、历史标签与 Actions artifacts，再重新发布 `v0.01`
- [x] 删除本地旧 `release/` 打包产物后再执行干净构建
- [x] Windows 工作流执行 `npm ci` → `typecheck` → `test` → `build` → NSIS 打包
- [x] Release 同时上传安装包、blockmap 与 SHA-256 校验文件
- [x] GitHub Actions Windows 构建成功并核对下载文件与校验值
- [x] 使用 `node-pty 1.1.0` 自带 win32-x64 N-API 预编译模块；打包时跳过 `@electron/rebuild` 二次编译

## 质量证据

- `npm run typecheck`：通过
- `npm test`：47 套件全部通过
- `npm run build`：通过
- `npm audit --omit=dev --registry=https://registry.npmjs.org`：0 个已知漏洞
- UI 截图证据继续使用 `.devflow/screens/`，覆盖主界面、空态、错误态、最小窗口与亮暗主题

## 交付产物

GitHub Release：<https://github.com/duhuilai/Shelflux/releases/tag/v0.01>

| 产物 | 大小 | SHA-256 |
|---|---|---|
| `Shelflux-0.01-x64.exe` | 86,365,754 bytes（82.36 MiB） | `b4222815d76197463ad494955e615d8cc58f3680c736d593b9d487ff76438162` |
| `Shelflux-0.01-x64.exe.blockmap` | 88,653 bytes（86.6 KiB） | — |
| `Shelflux-0.01-x64.exe.sha256` | 88 bytes | 内容指向上述安装包 SHA-256 |

下载复核：从 Release 重新流式下载安装包计算 SHA-256，结果与 `.sha256` 文件完全一致。

## 未签名说明

- Windows 安装包未做代码签名，首次运行可能触发 SmartScreen 提示；请先核对发布页 `.sha256` 校验值。
- macOS 本地构建沿用未签名说明：首次打开需右键 →「打开」。

## 回滚与恢复

- 应用配置不随更新包删除，旧版本可覆盖安装回滚。
- 凭据使用系统安全存储加密；若目标系统安全存储不可用，程序会拒绝保存而不是退回明文。
- 更新器在安装前重新核对 SHA-256、剩余文件大小与文件身份，校验失败会清理下载包并保留当前版本。

## v0.01 功能增补 · 分组排序调整本地交付记录（2026-12-21）

### 交付范围

- 分组标题鼠标拖拽排序、右键上移/下移、`Alt+↑/↓` 键盘排序
- 搜索态可见分组重排、折叠状态保留、排序持久化
- 服务器拖入分组兼容与拖拽状态隔离
- 本轮为功能交付：不改对外版本号、不重新打包安装包、不创建 GitHub Release

### 质量证据

- `npm run typecheck`：通过
- `npm test`：48 个套件、509 条断言全部通过
- 组件功能测试 `ft-group-order`：34 条分组断言 + Z0 异常检查全部 PASS
- `npm run build`：通过
- `git diff --check`：通过
- 截图证据：主界面、沙色主题、1024、900 最小窗口、右键菜单、拖拽插入线、键盘焦点、空态、搜索无匹错误态共 9 张，均已在 `.devflow/screens/` 登记

### 兼容与回滚

- 排序直接沿用 `ServerGroup[]` 数组顺序与现有 `shelflux:server-data` 持久化键，不新增字段，不破坏旧配置、导入与导出格式。
- 交互只涉及 Electron 渲染层 TypeScript/CSS，无新增原生依赖或平台专用路径；Windows 构建继续走既有 GitHub Actions 流水线。
- 回退本轮代码后，既有分组顺序仍可正常读取，无需数据修复。

## v0.02 发布记录（2026-12-23）

### 版本与范围

- 对外版本：**0.02**（GitHub 标签 `v0.02`，Release 展示名 `0.02`）
- 内部 SemVer：`package.json` / `package-lock.json` 为 `0.2.0`
- 主要变更：服务器分组拖拽/右键/键盘排序、搜索态排序、折叠状态保留与拖拽插入线修复
- 发布方式：Windows x64 NSIS 由 GitHub Actions 原生 Windows 环境构建并发布
- 产物：`Shelflux-0.02-x64.exe`、`.exe.blockmap`、`.exe.sha256`
- 发布提交：`f5e280b25539fa7324814cfce8c267cb43b11a33`
- GitHub Actions 运行：<https://github.com/duhuilai/Shelflux/actions/runs/51220996831>（结论 `success`）
- 构建完成时间：2026-12-23 09:46:36（Asia/Shanghai，UTC `2026-12-23T01:46:36Z`）
- GitHub Release：<https://github.com/duhuilai/Shelflux/releases/tag/v0.02>（非草稿、非预发布）

### 发布前检查

- [x] 版本号、应用展示、产物命名与工作流默认版本统一为 0.02
- [x] `CHANGELOG.md` 与 `README.md` 已更新
- [x] `npm run typecheck` 通过
- [x] `npm test`：48 个套件全部通过
- [x] `npm run build` 与本地打包通过
- [x] GitHub Actions Windows 0.02 构建与 Release 发布
- [x] 下载安装包复核 SHA-256 与附件清单

### 交付产物

| 产物 | 大小 | SHA-256 |
|---|---|---|
| `Shelflux-0.02-x64.exe` | 86,367,178 bytes（82.37 MiB） | `e21bbc719937095f79c54cf3e9e950198ad01b57d75c3adbc450b6a951a2392d` |
| `Shelflux-0.02-x64.exe.blockmap` | 88,670 bytes（86.6 KiB） | `37499324e36a710249734ea1b3dcd1b8ecd631bb023d6d35f6717b3602c949d2` |
| `Shelflux-0.02-x64.exe.sha256` | 88 bytes | 内容指向上述安装包 SHA-256 |

下载复核：通过 GitHub Release API 重新下载三个附件并计算 SHA-256；安装包与 `.sha256` 文件内容完全一致，附件清单、大小与 API digest 一致。

### 未签名说明

- Windows 安装包未做代码签名，首次运行可能触发 SmartScreen 提示；请先核对发布页 `.sha256` 校验值。

### 回滚

- 保留 `v0.01` Release 与对应安装包，可从 <https://github.com/duhuilai/Shelflux/releases/tag/v0.01> 下载并覆盖安装回滚。
- 分组顺序沿用既有配置结构，0.02 与 0.01 配置互相兼容。

## v0.03 发布记录（2026-12-28）

### 版本与范围

- 对外版本：**0.03**（GitHub 标签 `v0.03`，Release 展示名 `0.03`）
- 内部 SemVer：`package.json` / `package-lock.json` 为 `0.3.0`
- 主要变更：新增 macOS arm64 安装包发布（dmg/zip + SHA-256）；发布工作流改为双平台构建 + 独立发布任务；全应用字号统一为 6 级设计令牌
- 产物命名：Windows `Shelflux-0.03-x64.exe`（+ `.blockmap`、`.sha256`）；macOS `Shelflux-0.03-arm64.dmg`、`Shelflux-0.03-arm64.zip`（各带 `.sha256`）

### 发布前检查

- [x] 版本号、应用展示、产物命名与工作流默认版本统一为 0.03
- [x] `CHANGELOG.md` 与 `README.md` 已更新
- [x] `npm run typecheck` 通过
- [x] `npm test`：49 个套件全部通过（含新增字号令牌回归）
- [x] `npm run build` 与本地 macOS arm64 打包验证通过

### 未签名说明

- Windows 与 macOS 安装包均未做代码签名/公证；Windows 首次运行可能触发 SmartScreen，macOS 首次打开需在「系统设置 → 隐私与安全性」允许或右键选择「打开」。

### 回滚

- 保留 `v0.01`、`v0.02` Release 与对应安装包，可从 Releases 页面下载回滚。
- 本轮无配置结构变更，0.03 与旧版配置互相兼容。
