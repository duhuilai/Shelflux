# 发布交付记录 · Shelflux 0.01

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
