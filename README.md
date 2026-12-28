# Shelflux

轻量化、跨平台的多协议远程连接与文件传输桌面客户端。

> 当前版本：**0.04**

## 功能

- **协议**：SSH / SFTP / Telnet / Rlogin
- **侧边栏**：服务器分组（可折叠）、单击选中、搜索、拖拽排序、导入导出；Tab 只进入一次，
  `↑/↓/Home/End` 在可见服务器间浏览
- **终端**：xterm.js、分屏、广播输入、搜索、日志记录、断线重连、快捷命令、Xshell 式输出高亮
- **SFTP**：双栏本地/远端、多文件夹页签、同侧拖拽移动/多选、拖拽上传下载、排序、列宽拖拽、右键菜单、书签、权限、预览、远端编辑
- **打开方式**：右键列出系统关联应用（带图标/系统建议），可记住某扩展名的默认应用，双击即用；远端文件走传输队列并回传保存
- **传输队列**：整批入队（排队项可见/可暂停/可取消）、行右键菜单（复制双路径/取消排队/续传/定位源文件）、失败项一键筛选、批量清除排队、头部总速度与整批剩余时间、高度可拖拽调整并记忆
- **队列键盘**：Tab 进入一次后用 ↑/↓/Home/End 浏览，Enter 打开行菜单，Delete 安全移除；长队列离屏行跳过绘制，菜单动作后焦点自动续接
- **传输控制**：真实字节进度、并发/限速、断点续传、暂停/恢复、冲突策略、失败重试与续传
- **可靠传输**：同目录暂存 + 校验 + 原子提交；中断不破坏旧文件，续传前核对大小/时间/首尾字节
- **进阶文件操作**：文件夹同步、远端搜索、压缩/解压、跨服务器复制、校验和、隐藏文件开关
- **端口转发**：本地 / 远程 / 动态（SOCKS5）
- **设置**：主题（暗/亮/系统）、终端字体配色、传输选项、主机密钥（TOFU）
- **完全离线**：配置与凭据仅存本地

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面壳 | Electron |
| 构建 | electron-vite + Vite |
| 前端 | React 18 + TypeScript + Zustand |
| 终端 | xterm.js |
| SSH/SFTP | ssh2 |

> 规格书推荐 Tauri 2 + Rust。本实现改用 Electron + Node `ssh2`，在 SSH/SFTP/Telnet 语义等价的前提下开发与调试成本更低。

## 开发

```bash
npm install
npm run dev
```

## 构建

```bash
npm run build          # 产出 out/
npm run typecheck      # TypeScript 检查
npm run dist           # 打包安装包（需 electron-builder 环境）
```

Windows x64 与 macOS arm64 安装包由 GitHub Actions 的 `build-release` 工作流分别在原生
`windows-latest` 与 `macos-latest` 环境构建，再由独立的发布任务统一上传到
[Releases](https://github.com/duhuilai/Shelflux/releases)。手动运行工作流时使用默认版本 `0.04`，发布产物：

- Windows x64：`Shelflux-0.04-x64.exe`（NSIS 安装程序）、`.blockmap` 与 `.sha256` 校验文件；
- macOS arm64（Apple Silicon）：`Shelflux-0.04-arm64.dmg`、`Shelflux-0.04-arm64.zip` 及各自的 `.sha256` 校验文件。

macOS 安装包已执行完整 ad-hoc 完整性签名，但未使用 Apple Developer ID 签名且未公证；首次打开可能仍需在「系统设置 → 隐私与安全性」中允许，或右键应用选择「打开」。

## 目录结构

```
electron/           # 主进程
  main.ts           # 窗口 + IPC 注册
  preload.ts        # contextBridge
  services/         # SSH 池、Shell、SFTP、本地 FS、端口转发、系统
src/                # 渲染进程
  components/       # UI 模块
  stores/           # Zustand
  lib/              # IPC 封装、路径工具
  types/            # 共享类型
```

## 快捷键

| 快捷键 | 行为 |
| --- | --- |
| `Ctrl/Cmd+N` / `T` | 新建连接 |
| `Ctrl/Cmd+Shift+N` | 新建服务器 |
| `Ctrl/Cmd+W` | 关闭页签 |
| `Ctrl/Cmd+,` | 设置 |
| `Ctrl/Cmd+Shift+L` | 端口转发 |
| `Ctrl/Cmd+Tab` | 切换页签 |
| `Ctrl/Cmd+F` | 终端搜索 |
| `Ctrl/Cmd+Shift+.`（Win/Linux `Ctrl+H`） | SFTP 显示/隐藏点文件 |
| `↑` / `↓` / `Home` / `End`（焦点在服务器列表） | 在可见服务器间移动选中，不发起连接 |
| `Enter` / `Space`（焦点在服务器行） | 按协议打开 Shell 或 SFTP |
