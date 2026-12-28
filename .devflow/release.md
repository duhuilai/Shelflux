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
- 发布提交：`cbb74e8`（`fix: 修复 macOS 打包后 node-pty spawn-helper 权限`）
- Release：<https://github.com/duhuilai/Shelflux/releases/tag/v0.03>（非草稿、非预发布）
- Actions：<https://github.com/duhuilai/Shelflux/actions/runs/52271012028>（attempt 2；`windows`、`macos`、`release` 全部成功；完成于 `2026-12-28T10:16:56Z`）

### 发布前检查

- [x] 版本号、应用展示、产物命名与工作流默认版本统一为 0.03
- [x] `CHANGELOG.md` 与 `README.md` 已更新
- [x] `npm run typecheck` 通过
- [x] `npm test`：50 个套件、518 条断言全部通过（含新增字号令牌与打包布局回归）
- [x] 真实 `npm ci` 冷安装验证：仅生成 `node-pty/prebuilds` 时，`spawn-helper` 自动补齐为 `755`，随后 typecheck / test / build / 打包 / 打包后 PTY 启动全部通过
- [x] `npm run build` 与本地 macOS arm64 打包验证通过
- [x] 打包后真实 PTY 校验通过：`PASS packaged node-pty spawned: "shelflux-pty-ok"`
- [x] 证据日志：`.devflow/test-evidence/v003-npm-ci.log`、`.devflow/test-evidence/v003-local-release-check.log`

### 最终 Release 附件

| 文件 | 大小（bytes） | SHA-256 |
|---|---:|---|
| `Shelflux-0.03-x64.exe` | 86,360,742 | `6cbb9a7d36aea9aaa4bc1921c12d41de0771c128ba81764637da756945366b65` |
| `Shelflux-0.03-x64.exe.blockmap` | 88,606 | `5b74fd129b34c009401cd7cec57b12363f34b035656ccdd17bf12cc573fcef35` |
| `Shelflux-0.03-x64.exe.sha256` | 88 | `0d76edadb0a18ac3f9c76eef70c462b9b9b7261b44172136cd7faabf74fe4ccb` |
| `Shelflux-0.03-arm64.dmg` | 104,237,775 | `6d6a786075d6848f45559f67030f7a0c2adeb347091901aa143cbfbcdcd93e43` |
| `Shelflux-0.03-arm64.dmg.sha256` | 90 | `b63ed0e029ce969e0143cb76255518d23eb7c34e10de521525fe77a621a8cf5e` |
| `Shelflux-0.03-arm64.zip` | 98,906,797 | `4886645b9144a692c7bf07e522beae9c16f2b2a68590d69d51d761528eaf4c41` |
| `Shelflux-0.03-arm64.zip.sha256` | 90 | `fe2a41c68d65868e6260d2ea9ca7245ab29ca533358d4c84a5383590ae834ddc` |

### 下载与安装包复核

- 重新下载全部 7 个 Release 附件；实际文件大小、计算出的 SHA-256 与 GitHub API digest 完全一致，3 个安装包的 `.sha256` 文件内容也与对应安装包一致。
- `Shelflux-0.03-x64.exe` 经 `file` 识别为 `PE32 ... Nullsoft Installer self-extracting archive`。
- 挂载 Release 的 dmg：bundle `com.shelflux.app`、版本 `0.3.0`、minOS `11.0`、主程序为 arm64 Mach-O；仅含 `prebuilds`、无 `build/Release`，`prebuilds/darwin-arm64/spawn-helper` 权限为 `-rwxr-xr-x`；从 dmg 内的应用启动真实 PTY 成功。
- 解压 Release 的 zip：版本 `0.3.0`，`spawn-helper` 权限为 `755`；从 zip 内的应用启动真实 PTY 成功。

### 未签名说明

- Windows 与 macOS 安装包均未做代码签名/公证；Windows 首次运行可能触发 SmartScreen，macOS 首次打开需在「系统设置 → 隐私与安全性」允许或右键选择「打开」。

### 回滚

- 保留 `v0.01`、`v0.02` Release 与对应安装包，可从 Releases 页面下载回滚。
- 本轮无配置结构变更，0.03 与旧版配置互相兼容。

## v0.04 发布记录（2026-12-28）

### 版本与范围

- 对外版本：**0.04**（GitHub 标签 `v0.04`，Release 展示名 `0.04`）
- 内部 SemVer：`package.json` / `package-lock.json` 为 `0.4.0`
- 主要变更：修复 macOS 安装包签名不完整导致的“Shelflux.app 已损坏，无法打开”误报——`build.afterPack` 在未配置 `CSC_LINK` / `CSC_NAME` 时执行完整 ad-hoc 签名（`codesign --force --deep --sign - --timestamp=none`）并立即做 `codesign --verify --deep --strict`，拒绝 `Info.plist=not bound` 与 `Sealed Resources=none` 的不完整签名；macOS CI 增加独立签名完整性门禁
- 产物命名：Windows `Shelflux-0.04-x64.exe`（+ `.blockmap`、`.sha256`）；macOS `Shelflux-0.04-arm64.dmg`、`Shelflux-0.04-arm64.zip`（各带 `.sha256`）
- 发布提交：`5cc9f02`（`fix: 修复 macOS 安装包签名导致的应用损坏误报`，完整 `5cc9f02409c8a3325901d646d48c2bf63d09566b`）
- Release：<https://github.com/duhuilai/Shelflux/releases/tag/v0.04>（非草稿、非预发布，发布于 `2026-12-28T12:11:50Z`）
- Actions：<https://github.com/duhuilai/Shelflux/actions/runs/52282289521>（attempt 4；`windows`、`macos`、`release` 全部成功；完成于 `2026-12-28T12:11:52Z`）

### 发布前检查

- [x] 版本号、应用展示（关于页 `0.04`）、产物命名与工作流默认版本统一为 0.04
- [x] `CHANGELOG.md`、`README.md`、Release notes 已更新
- [x] `npm run typecheck` 通过
- [x] `npm test`：50 个套件、520 条断言全部通过（新增 2 条签名打包配置回归）
- [x] `npm run build` 与本地 macOS arm64 打包验证通过
- [x] 本地原始 `.app`、zip 解包 `.app`、dmg 挂载 `.app` 均 `codesign --verify --deep --strict` 通过且打包后 PTY 通过
- [x] 证据日志：`.devflow/test-evidence/v004-npm-test.log`、`.devflow/test-evidence/v004-local-signature-check.log`
- [x] devflow `code` / `review` / `test` / `bugs` / `polish` / `release` 门禁通过，P1 bug #85 已关闭

### 最终 Release 附件

| 文件 | 大小（bytes） | SHA-256 |
|---|---:|---|
| `Shelflux-0.04-x64.exe` | 86,360,590 | `17c2e1672c594bec07e974c760347fbbaaba5b4bd00c08a6af019eb317a86a22` |
| `Shelflux-0.04-x64.exe.blockmap` | 88,736 | `ac2f7b3bcc81081211ee18a879cd6e7fa38ce61be7c0acb9be1c705ba95affe4` |
| `Shelflux-0.04-x64.exe.sha256` | 88 | `25a47b643b1fec33528d26b7dd5eb28f62f4803aaadbe82e581447a6306cc4b9` |
| `Shelflux-0.04-arm64.dmg` | 103,372,945 | `dbac2154202e9903a74369f301d8a5219daffe6faba4ac738cbfd562b8b3df5b` |
| `Shelflux-0.04-arm64.dmg.sha256` | 90 | `124a4072bdcd4aa87c29669c7f51ad41627e58eb22a779f4ff83318f6bfe3e4e` |
| `Shelflux-0.04-arm64.zip` | 98,048,847 | `6b6718bf9ab3776b04493fa7ee322f102e4edcfb5a7c121eabe2f36f2482eddf` |
| `Shelflux-0.04-arm64.zip.sha256` | 90 | `d8aad3ce7edbe41fe57134a1f45f3bc63f6e4c3f71c42a54e22213fecd2bbc1b` |

### 下载与安装包复核

- 重新下载全部 7 个 Release 附件；实际文件大小、计算出的 SHA-256 与 GitHub API digest 完全一致，3 个 `.sha256` 附件内容与对应安装包 SHA-256 一致。
- `Shelflux-0.04-x64.exe` 经 `file` 识别为 `PE32 ... Nullsoft Installer self-extracting archive`（Nullsoft Install System v3.04）。
- 挂载 Release 的 dmg：bundle `com.shelflux.app`、版本 `0.4.0`、minOS `11.0`、主程序 arm64；`prebuilds/darwin-arm64/spawn-helper` 权限 `755`；`codesign --verify --deep --strict` 输出 `valid on disk` / `satisfies its Designated Requirement`，签名详情 `Signature=adhoc`、`Info.plist entries=33`、`Sealed Resources version=2 rules=13 files=205`；从 dmg 内应用启动真实 PTY 成功。
- 用 `ditto -x -k` 解压 Release 的 zip：版本 `0.4.0`、arm64，签名详情与 dmg 一致（`Info.plist entries=33`、`Sealed Resources version=2 rules=13 files=205`）；从 zip 内应用启动真实 PTY 成功。
- CI 侧 `macos` 任务日志同样确认了 `codesign` 门禁与打包后 PTY 输出；`release` 任务确认 3 个安装包 `sha256sum -c` 均 `OK`。
- 证据日志：`.devflow/test-evidence/v004-release-assets-verification.log`

### 发布流水线过程说明

- 标签推送后 run `52282289521` 的 attempt 1 中 `macos` 任务排队约 15 分钟后被 GitHub 取消（免费 macOS runner 池拥堵），attempt 2、3 重跑均出现同样情况；attempt 4 使用 `rerun-failed-jobs`（复用已成功的 `windows` 结果）后 `macos` 任务立即获得 runner 并成功。标签 `v0.04` 与提交未做任何改动。

### 签名与公证说明

- 本机与 CI 均无 Apple Developer ID 证书，因此未做 Developer ID 签名，也未提交 Apple 公证。
- 本轮修复的是安装包签名结构完整性（ad-hoc 签名 + 资源封印 + 严格校验），用于消除下载后“应用已损坏，无法打开”的误报；由于未公证，首次打开仍可能出现在「系统设置 → 隐私与安全性」中允许，或右键应用选择「打开」的提示，这是 Gatekeeper 正常流程。

### 回滚

- 保留 `v0.03`、`v0.02`、`v0.01` Release 与对应安装包，可从 <https://github.com/duhuilai/Shelflux/releases> 下载回滚。
- 本轮无配置结构变更，0.04 与旧版配置互相兼容。
