# 代码审查记录 · Shelflux v1.0.0（SSH 隧道）

## 范围

- `electron/services/port-forward.ts`：隧道生命周期、重连、本地/远程/动态转发、session 引用计数、状态广播
- `electron/services/ssh-pool.ts`：`dialServerSocket` / `createDedicatedClient` / `verifyHost`
- `src/stores/tab-store.ts`：页签开闭与 session 隧道引用
- `src/components/TunnelManager.tsx` / `TunnelEditor.tsx` / `ServerForm.tsx` / `SettingsModal.tsx` / `Sidebar.tsx` / `TabBar.tsx` / `App.tsx`
- `electron/main.ts`：IPC；`index.html` 与 `package.json`

审查方式：作者自检 + 独立代理交叉审查（未参与实现），共 21 条发现，逐一修复/登记。

## 发现

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 1 | 阻塞 | index.html | 入口文件被误删，构建失败 | 已恢复（514B，与原文件一致） |
| 2 | 阻塞 | port-forward.ts:validate | remote 端口 0 被误拒，与"服务端分配"语义冲突 | 已修复：按类型取最小值 |
| 3 | 阻塞 | ssh-pool.ts:createDedicatedClient | 握手成功后调用共享 launchd 隧道的 stop，会杀掉 Shell/SFTP 复用连接 | 已修复：dedicated 路径不再 stop，统一退出清理 |
| 4 | 阻塞 | tab-store.ts | 每页签 +1、仅最后页签 -1，引用计数泄漏，隧道永不停止 | 已修复：open/close 严格成对 |
| 5 | 阻塞 | ssh-pool.ts:verifyHost | 指纹不匹配自动覆盖信任，自动隧道放大 MITM 风险 | 已修复：拒绝握手并记录新旧指纹 |
| 6 | 阻塞 | TunnelManager.tsx | starting/reconnecting 时删除不停止、也无法手动停止 | 已修复：无条件 stop + 运行/启动中均显示停止 |
| 7 | 阻塞 | port-forward.ts:forwardStart | 启动/重连中 stop 后仍可能绑定并广播 running | 已修复：stillWanted 校验 + 监听关闭 + 远端撤销 |
| 8 | 建议 | port-forward.ts:detachRemoteBind | 端口 0 时按 0 解绑，远端端口残留 | 已修复：使用 remoteBoundPort |
| 9 | 建议 | port-forward.ts:handleConnectionLost | 丢弃 client 未 end/destroy，半关闭可能触发未处理 error | 已修复：保留 no-op error + 显式关闭 + 实例校验 |
| 10 | 建议 | port-forward.ts:validate | 动态 SOCKS 允许 0.0.0.0，等于开放匿名代理 | 已修复：仅允许回环 |
| 11 | 建议 | ServerForm.tsx | 保存服务器不同步已打开会话的隧道增删 | 已修复：保存后按差异 stop/start |
| 12 | 建议 | TunnelManager.tsx | "配置…"打开服务器表单时被隧道面板遮挡 | 已修复：先关闭面板 |
| 13 | 建议 | port-forward.ts:emitStatus | 高频连接/断开全量广播，渲染层持续重渲染 | 已修复：150ms trailing 合并，状态切换立即发 |
| 14 | 建议 | port-forward.ts:GC | 删除服务器未清理 sessionRefs，重新导入后计数错乱 | 已修复：GC 时一并删除 |
| 15 | 建议 | ServerForm/Settings/App | Esc 不关闭、模态框无焦点陷阱 | 已修复并实测 |
| 16 | 建议 | Sidebar.tsx | 服务器行/分组键盘不可达 | 已修复：role/tabIndex/Enter/Space |
| 17 | 建议 | global.css | Sand 次要文字 2.29:1；暗色 text-3 3.2–3.8:1 | 已修复：全部 ≥4.5:1 |
| 18 | 建议 | 全局 | 字号阶梯碎片化（9.5–13.5 十几种） | 登记 P3，未重构 |
| 19 | 建议 | SftpView.tsx | 虚拟列表无键盘导航 | 登记 P2，未实现 |
| 20 | 建议 | server-store/tab-store | 删除服务器后 session 引用残留（已随 #14 覆盖） | 已修复 |
| 21 | 建议 | tests | 缺少"多页签开关"回归用例 | 已补：open×2 / close×2、GC 引用清理 |

### 正确性 / 边界

- 端口 0 仅 remote 允许；local/dynamic 拒绝 0 与越界；动态仅回环。
- 远程转发独立连接 + `destPort` 过滤，避免多隧道串流。
- 重连指数退避 1s→30s；重连期间本地端口保持；停止时关闭 listener/sockets/定时器/远端绑定。
- `stillWanted`（desiredRunning + map 实例）在每个 await 后校验，避免停止竞态。

### 安全 / 资源

- 主机指纹不匹配直接拒绝，用户需在设置中显式清除后重连。
- 动态 SOCKS 不允许绑定非回环地址。
- 凭据不写日志；隧道日志仅 host/port/错误。
- 独立连接不干扰 shell/SFTP；launchd 共享隧道不再被误杀。

### 性能

- 字节统计仅在 data 事件累加；状态广播 150ms 合并。

## 结论

通过（附风险）：
1. 独立审查的 6 个阻塞项全部修复，并有单测/实测覆盖；
2. 遗留 P2（SFTP 键盘导航）与 P3（字号体系）已登记，不阻塞本次交付；
3. 环境无真实 SSH 服务器，终端/SFTP 端到端仍需目标环境补测。

## 未解决风险

- SFTP 虚拟列表键盘导航缺失（P2）。
- 字号阶梯未收敛（P3）。
- 主机指纹变更现在会拒绝连接，用户需手动清除 known_hosts（行为变更，已在发布说明标注）。
- 未签名/公证，分发需提示右键打开。

---

## 追加审查 · 文件传输偶发失败（2026-10-27，v1.0.1）

### 证据

生产日志（`shelflux.log`）反复出现：
- `watch upload failed read ECONNRESET`（远端编辑回传）
- `sftpList native failed, try CLI ... read ECONNRESET`
- 大量 `remote-file-sync upload` 记录显示同一文件被反复重传

### 发现与修复

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 22 | 阻塞 | sftp.ts downloadFile/uploadFile | 传输中连接被重置/超时 → 整个任务直接失败，无任何重试 | 已修复：`withStreamRetry` 单文件粒度最多 3 次退避重试，重试前 `invalidateSftp` 丢弃半死连接 |
| 23 | 阻塞 | sftp.ts offset 语义 | 续传偏移信任 UI 传入值；远端文件变化后按旧偏移追加可能拼出损坏内容 | 已修复：两端实际大小计算权威续传点（`computeUploadStart/computeDownloadStart`），不一致则从头覆盖 |
| 24 | 建议 | file-watch.ts | 编辑回传同样受瞬时断连影响 | 已受益：走同一条 `sftpUpload` 重试路径 |

CLI 兜底正则未加入 ECONNRESET：瞬时错误应先原生重试，而非静默切到系统 ssh CLI。

### 测试

新增 `tests/transfer.test.cjs` 7 项：续传边界（相等/超出/不存在）、瞬时 vs 永久错误分类。全套 37 项通过。

### 结论

通过。遗留：目录扫描阶段（walkRemoteTree）仍使用单一连接，极端情况下需整任务手动重试（P3）。

---

## 追加审查 · CLI 兜底不支持目录（2026-11-04，v1.0.2）

### 证据

日志链：`Host denied (verification failed)` → `sftpDownload native failed, try CLI .../demo` → 失败。
用户截图：传输队列 demo/common 全部 `0 B / 0 B · 失败`。

### 发现与修复

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 25 | 阻塞 | sftp-cli.ts | CLI 兜底只有单文件 cat/base64 通道，目录下载必然空输出失败 | 已修复：新增 cliIsDir/cliDownloadDir/cliUploadDir（tar czf 管道 + 本地解包），sftp.ts 按目录/文件分派 |
| 26 | 建议 | sftp.ts | 密钥变更错误为裸英文 "Host denied"，用户不知所措 | 已修复：抛出可操作中文提示，指向「设置 → 安全」删除该主机记录 |

### 测试

新增 `tests/fallback.test.cjs` 5 项：CLI 兜底目录/文件分派（上传+下载）、错误文案可读性。全套 42 项通过。

### 结论

通过。遗留：cliUploadFileRaw 对超大文件仍整读 base64（P3，极端大目录建议修复服务器密钥后走原生 SFTP）。

---

## 追加审查 · Shell 断线重连（2026-11-05，v1.0.3）

### 发现与修复

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 27 | 阻塞 | TerminalView.tsx | `ssh-closed` 只置 status，`error` 恒为 null；浮层条件 `status==='closed' && error` 永不成立 → 断线后无任何重连入口 | 已修复：断开即写入可读原因并渲染浮层 |
| 28 | 建议 | TerminalView.tsx | 重连清屏丢失上下文；重连后新会话尺寸可能过期 | 已修复：保留滚屏历史 + 重连后 sync resize |
| 29 | 建议 | errors.ts | 错误含 IPC 包装前缀不可读 | 已修复：剥离 `Error invoking remote method` |

### 验证

- 用 mock ssh2 服务端（3 秒主动断开）实测连接可用、会话可关闭；
- 应用内实测失败态：工具栏与浮层均出现「重新连接」，快捷键提示可见；
- `terminal-status` 6 项单测覆盖状态→UI 映射；全套 43 项通过。

### 结论

通过。

---

## 追加审查 · 同名文件编辑内容串号（2026-11-05，v1.0.4）

### 根因

缓存路径 = `remotePath.replace(/[/\\]/g,'_')`：
- `/app/admin/index.html` → `_app_admin_index.html`
- `/a_b/c/main.js` 与 `/a/b_c/main.js` → 同一个 `_a_b_c_main.js`

不同远端文件命中同一本地缓存 → 编辑器两个窗口写同一文件 → 保存互相覆盖。
同时渲染层与主进程各自拼缓存路径（`/tmp/shelflux-cache-*`、`/tmp/shelflux-open-*`、`~/.shelflux-cache/<alias>/`），同一文件可能出现多份缓存与多个 watch。

### 发现与修复

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 30 | 阻塞 | local-fs.ts cachePathFor | 路径分隔符替换导致不同 remote 命中同一缓存，保存互相覆盖 | 已修复：remote 全路径 SHA-256 前缀 + 文件名 |
| 31 | 建议 | main.ts / SftpView.tsx | 缓存路径三套来源不一致 | 已修复：统一主进程生成，渲染层不再自拼 |
| 32 | 建议 | file-watch.ts | 同 local 被不同 remote 复用时静默替换 | 已修复：一致性校验 + 日志 |

### 测试

`tests/cache-path.test.cjs` 6 项：同路径幂等、同名不同目录、下划线碰撞、跨服务器、可读后缀、中文/空格。全套 49 项通过。

### 结论

通过。旧版本遗留的错误缓存文件不会被新路径命中，升级后自动隔离。

---

## 追加审查 · 系统性缺陷排查与集中修复（2026-11-05，v1.0.5）

### 范围与方式

应用户要求"系统性检查其余错误并按优先级全部修完"。作者对传输/文件系统、SSH 连接与隧道、
主进程 IPC 与系统集成、前端 React 状态与资源四个维度逐文件审读，确认约 30 处缺陷，
按 Critical→High→Medium→安全加固 分批修复，每批 typecheck + 全量单测验证。

### 发现与修复

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 33 | 阻塞 | sftp.ts / file-watch.ts | 外部编辑回传复用续传追加（flags:'a'），文件变大时新尾部拼到旧远端后 → 内容错乱（用户原始报障） | 已修复：回传/缓存下载全量覆盖（overwrite）；监听改互斥上传、成功后才更新基线 |
| 34 | 阻塞 | SftpView.tsx | 右键菜单动作读渲染快照，切换页签/目录后操作陈旧选中项 | 已修复：getSelectedItems/getPath 读实时 ref |
| 35 | 阻塞 | SftpView.tsx | 隐藏页签参与拖放命中，文件错送到不可见面板 | 已修复：hidden 提前返回 + 仅命中可见面板列 |
| 36 | 阻塞 | ssh-pool.ts connectViaProxy | SOCKS5/HTTP 握手未等完整报文，TCP 分片即失败 | 已修复：缓冲累积按阶段等待，unshift 交回多余字节 |
| 37 | 阻塞 | launchd-bridge.ts / sftp-cli.ts | launchctl submit 立即返回，误把提交成功当命令成功；远端路径未转义可注入；大文件 base64 作参数 E2BIG | 已修复：退出码标记文件轮询取真实码；shellQuote 单引号转义；base64 临时文件 + stdin 重定向 |
| 38 | 高 | port-forward.ts handleSocks5 | 请求头分片落入 else 被 destroy；未校验 CMD | 已修复：按 atyp 等待完整地址；非 CONNECT 回 0x07、未知 atyp 回 0x08 |
| 39 | 高 | TerminalView.tsx | 连接途中关页签 → 迟到会话泄漏；重连可并发叠加 | 已修复：connecting/disposed ref 守卫，迟到会话主动关闭 |
| 40 | 高 | SftpView.tsx | 每打开一个远端文件累积一个 remote-file-synced 监听，无卸载清理 | 已修复：单一全局订阅 +卸载清理 |
| 41 | 高 | dialog-store.ts / SftpView.tsx | 同类对话框再开覆盖未决 resolver → 调用方永久挂起；对话框打开时快捷键仍触发删除 | 已修复：先取消上一个 Promise；hasOpenDialog 守卫快捷键 |
| 42 | 高 | ssh-pool.ts getSftp | 重试直调 connectSsh 绕过 inflightConnect 去重 → 并发泄漏连接 | 已修复：改走 getSshClient；新连接就绪关闭同键旧连接 |
| 43 | 高 | shell.ts | SSH 通道无 error 监听（未处理 error 抛异常） | 已修复：补 error 监听 |
| 44 | 中 | local-fs.ts emitProgress | 并发传输按已完成字节为基准上报，进度回跳 | 已修复：按 taskId 单调下限 |
| 45 | 中 | sftp.ts / sftpCopy | 流错误不销毁对端（句柄泄漏）；远端复制无取消/进度 | 已修复：错误销毁对端；sftpCopy 支持 taskId 取消+进度 |
| 46 | 中 | known-hosts.ts | 直接 writeFileSync 中途崩溃损坏；损坏静默当空列表 | 已修复：临时文件+rename 原子写；损坏备份并记日志 |
| 47 | 中 | local-fs.ts localList | statSync 跟随符号链接，isSymbolicLink 恒 false | 已修复：改 lstatSync |
| 48 | 中 | shell.ts | 主动关闭与远端关闭重复 emitClosed | 已修复：close 前校验会话仍在 |
| 49 | 中 | main.ts / ssh-system.ts | 关窗未释放隧道/本地终端/凭证；隧道脚本主机名未转义；stderr 无限增长 | 已修复：关窗全量清理；shellQuote；stderr 限长+退出监控；退出清理明文凭证 |
| 50 | 加固 | preload.ts | 通用 invoke/on 无白名单 | 已修复：命令/事件白名单 |
| 51 | 加固 | main.ts | read/write_json_file 任意路径；open_remote_file local 任意路径 | 已修复：仅对话框选中路径（一次性）；local 限定缓存目录内 |
| 52 | 加固 | local-fs.ts safeName | '.'/'..' 作为路径段逃逸缓存目录 | 已修复：归一为 'x' |

### 测试

新增回归：SOCKS5 分片/CMD/地址类型（socks）、shellQuote 注入实跑 sh 验证（shell-quote）、
缓存路径 `..`/`.` 逃逸（cache-path）。全套 8 套件 65 项通过；typecheck 与 production build 均绿。

### 结论

通过（附风险）：
1. 用户原始报障（编辑保存错乱）根因已消除并有覆盖；Critical/High 全部修复；
2. 安全加固为纵深防御（渲染进程被注入威胁模型），非当前可主动利用漏洞；
3. 环境无真实 SSH 服务器与 macOS Local Network 受限场景，CLI 兜底/代理端到端仍需目标环境补测；
4. 遗留 P2（SFTP 键盘导航）、P3（字号体系、目录扫描单连接）不阻塞本次交付。

---

## v1.1.0 审查（2026-11-16，对标功能轮 5 批 23 项）

### 范围与方式

- 审查对象：v1.1.0 五批全部新增/重构代码（设置合并与终端搜索、快捷命令与重连/ProxyJump、传输闸门与批量重命名/远端搜索/校验和/磁盘空间、网格视图与预览缩略图 QuickLook、分屏 pane 树与文件夹同步）。
- 方式：只读审查。逐文件读源码 + 规格对照（`.devflow/design.md` v1.1.0 附录、`.devflow/design-v1.1-ui.md` 含安全约定）；IPC 三表（preload 白名单 / `src/lib/ipc.ts` / `ipcMain` 注册）脚本化交叉比对；设计令牌与对比度 grep；`tests/` 断言质量抽查。
- 实际执行过的验证（本机，2026-11-16）：
  - `npm run typecheck` → 通过（无输出错误）；
  - `npm test` → `✓ 全部测试通过`（21 套件，含 folder-sync 17 项）；
  - `npm run build` → `✓ built in 782ms`，`out/renderer/assets/index-3qW1ZTM0.js 1,125.19 kB`；
  - IPC 交叉比对脚本输出：`used-not-whitelisted: []`、`handler-not-whitelisted: ['known_hosts_trust','start_drag']`（`start_drag` 为 `sendSync`+`ipcMain.on`，不属 invoke 白名单范围；`known_hosts_trust` 无渲染层调用方）。
- **未修改任何源码**；未做真实 SSH/SFTP 服务器端到端测试，未做 GUI 手工操作，故涉及运行时时序（拖拽手势、大目录冻结）的条目均标注「存疑」并给出补测方法。

### 发现

| # | 严重级 | 文件:函数 | 问题 | 建议 / 状态 |
|---|--------|-----------|------|-------------|
| 53 | P1 必须修 | TerminalView.tsx:327-348（`onKey` 捕获期） | 分屏/关闭/切换面板快捷键用 `if (!(e.ctrlKey \|\| e.metaKey)) return` 在 **window 捕获期** 拦 `d/D`、`w/W`、`[`、`]`，早于 xterm 与任何输入框。终端内 `Ctrl+W`（readline 删前一词）、`Ctrl+D`（EOF/logout）、`Ctrl+[`（vi 的 Esc）被永久劫持；且 `closePane` 命中最后一个 pane 时 `closeTab(tab.id)` **无任何确认**直接杀掉正在运行的远程会话（`:287` 注释即写明「最后一个 pane = 关闭页签」）。规格 `.devflow/design-v1.1-ui.md:191` 要求「关闭最后一个 pane = 关闭页签（走既有确认）」，但仓库内并不存在关闭页签确认（`tab-store.ts:closeTab`、`TabBar.tsx:222-231` 均直连；`产品规格说明书.md:247-250` §6.3 也只定义激活顺序） | 三处 handler 改为仅 `e.metaKey`（或 `e.metaKey && !e.ctrlKey`）；并补 `if (hasOpenDialog() \|\| isEditableTarget(e.target)) return` 守卫；关闭最后一个 pane 走一次 `askConfirm`（或在 store 内实现 §2.3 所说的「既有确认」后再引用）。对照参考：PaneTerminal.tsx:378-388 的 `Ctrl/Cmd+R` 就只在 `status==='closed'/'error'` 时挂监听，注释明确「避免抢占终端内的正常输入」——本处未沿用同一策略 |
| 54 | P1 必须修 | TerminalView.tsx:327-348 vs App.tsx:162-200 | 同一 `⌘/Ctrl+W`：App 全局（冒泡期）有 `inField` 守卫（`App.tsx:182-188`）、SftpView 面板快捷键有 `hidden \|\| hasOpenDialog()` + INPUT 守卫（`SftpView.tsx:1596-1598`），但 TerminalView 新增的捕获期 handler **两个守卫都没有**。后果：⌘K 面板 / 设置 / 同步向导 / QuickLook / 批量重命名 打开时按 `⌘W` 或 `Ctrl+W`，会直接关闭背后的终端 pane（最后一个则整页签销毁），弹窗仍在屏幕上但宿主已消失 | 与 App.tsx 统一走同一个守卫工具（建议抽 `isEditableTarget` + `hasOpenDialog()`）；或把 pane 快捷键迁到 bubble 期并让 App 处理 `⌘W` 的分支优先 |
| 55 | P1 必须修 | SyncWizard.tsx:225-239 / 158-179 / 404-417 / 583 | 「比较中」态不可达：`startCompare` 只 `setCmpRunning(true)+setCmpTask(id)`，**不推进 step**；而 indeterminate 进度条 + 「正在比较… 已扫描 N 个目录」+ 取消按钮全部在 `{step === 2 && cmpRunning ? …}` 分支内，`step` 只在收到 `plan` 事件时才置 2（`:169`，同处已 `setCmpRunning(false)`）。因此长时间比较期间用户停在第 1 步：按钮只是变灰（`:583` `disabled={... \|\| cmpRunning}`），**无进度、无已扫描计数、无取消入口**，且此时 Esc 与点击遮罩都被禁用（`:151`、`:316`）→ 深目录树下模态看起来像死掉。直接违反 `design-v1.1-ui.md` §2.2 Step-2（indeterminate + 「正在比较… 已扫描 N」+ 可取消） | `startCompare` 内 `setStep(2)`（把扫描态放到 step2 首帧），或在 step1 footer 复制同一套扫描指示 + `cancelCompare`；并让 `cmpRunning` 期间 `cmpScanned` 有可见出口 |
| 56 | P1 必须修 | package.json:3、CHANGELOG.md:3 | 验收项未达成：`design.md` v1.1.0 附录验收「版本升至 1.1.0、CHANGELOG 更新」，实际 `package.json` 仍 `"version": "1.0.5"`，CHANGELOG 顶部仍 `## [1.0.5] - 2026-11-05`。设置·关于面板显示的是 `app.getVersion()`（SettingsModal.tsx:689）→ 用户装完 v1.1.0 仍看到 1.0.5，且 `check_update`（main.ts:736）拿同一版本自比，后续升级判断也会错 | 发布前 `npm version 1.1.0 --no-git-tag-version` + 补 CHANGELOG 的 `[1.1.0]` 条目（按 5 批列特性/安全约定/已知限制） |
| 57 | P2 建议 | SyncWizard.tsx:206-210 | 卸载清理只覆盖「执行中」：`if (phaseRef.current === 'running' && runTaskRef.current) api.syncCancel(...)`。比较中的 `cmpTask` 不在清理范围（`SftpView.tsx:2038` 条件挂载 → 关闭向导即卸载）。`sync_compare_start` 的双侧树遍历（本地 walk + 远端 BFS）**没有结束前取消入口**，用户关掉窗口后主进程仍在遍历并往 `folder-sync-<id>` 发事件（已无监听者） | 卸载 effect 补 `if (cmpRunning && cmpTaskRef.current) void api.syncCancel(cmpTaskRef.current)`；`cancelCompare` 同步保存 ref 以便卸载读取 |
| 58 | P2 建议 | SftpView.tsx:561-566 | 同一类孤儿：远端搜索的卸载清理用的是 `rsCleanup`（只 `off()` 事件订阅），**不调 `remoteSearchCancel`**。关闭页签/组件卸载时，`depth=不限` 的 BFS（4 并发 `sftp.readdir`）继续在主进程跑到天荒地老。`rsClose`/`rsClear`/`rsCancel`（`:619-637`）都正确取消，唯独卸载路径漏 | `useEffect(() => () => { if (rsRef.current.taskId) void api.remoteSearchCancel(rsRef.current.taskId); rsCleanup() }, [])` |
| 59 | P2 建议 | TransferQueue.tsx:473-477 + main.ts:283-287 + transfer-gate.ts:37-48 | 移除「已暂停/排队中」条目只做 store `remove(t.id)`，不通知主进程。真暂停的实现是块边界 `await waitWhilePaused(taskId)`，只能被 `transfer_resume` 或 `cancel_transfer`（内部 `markCancelled + resumeTask`）唤醒。条目从 UI 消失后用户再无句柄 → 该 SFTP 读/写流与闸门表项永久挂起（内存 + 远端会话占用），大文件暂停后移除尤其明显 | 非 `running` 行移除时，对 `paused`/`queued` 先 `api.cancelTransfer(t.id)` 再 `remove(t.id)`（删除已完成/失败项保持现状） |
| 60 | P2 建议 | RemoteSearch.tsx:202（`hits.map`）、BatchRenameModal.tsx:269（`display.rows.map`）、SyncWizard.tsx:511（`runItems.map`） | 三处新列表直出全量 DOM 行，而同项目文件面板已用 `VirtualList`（SftpView.tsx:2646-2649 网格、SyncWizard.tsx:456 预览表）。远端搜索 `depth=不限` 命中共数十万条、或同步执行清单上万条时，逐行 `<div>` + `title` 会在主线程一次性构建 → 渲染进程长时间冻结、内存放大（每条还持有全路径字符串） | 三处换用既有 `VirtualList`（行高已固定：28/32/32），或先做上限截断 + 「仅显示前 N 条，导出查看」 |
| 61 | P2 建议 | main.ts:400（`sanitizeSyncEntries`）与 `sync_compare_start` | 5 万条上限只在**执行**入口生效：`raw.length > 50000 → throw new Error('无效同步条目')`。比较入口对 `entries` 无上限，因此深树比较可正常产出 6 万条预览、用户点「执行」才失败，且文案「无效同步条目」不提示原因与出路（唯一出口是取消对话框重来） | 抛具体原因：`超出单次同步上限 50000 条（当前 N 条），请缩小子目录范围或分批执行`；并在比较完成时对 `actionable.length > 50000` 预先告警（禁用执行按钮 + 说明） |
| 62 | P2 建议 | folder-sync.ts:136-180（`walkLocal`） | 本地树遍历完全同步（`readdirSync` + `lstatSync` 递归，含 `scanned` 回调），运行在 **Electron 主进程**。数十万条目 / 网络盘 / 慢盘时主事件循环被独占：所有窗口的 IPC（含其他页签的终端输出、传输进度）一起卡住。`walkRemote`（`:200+`）反而是异步 4 并发，两侧体验不对称 | 改为 `fs.promises` + 有界并发（复用 `walkRemote` 的 worker 形态），或迁到 utilityProcess/worker_threads |
| 63 | P2 建议 | preview.ts:161 + :195（`remoteImagePreview` → `imagePreviewFrom`） | 远端图片预览的缓存键算了两遍且第二遍含下载时间：源文件先落 `dir/<key>.src<ext>`（`key = thumbKeyOf('sftp://host:path', 0, 0)`），再 `imagePreviewFrom(tmp, 'remote:'+host)`，其中 `key = thumbKeyOf('remote:host:<tmpPath>', st.mtimeMs, st.size)`（`:131`）→ `tmp` 的 mtime 每次下载都变 ⇒ **PNG 缓存永不命中**，且每次预览往 `userData/thumbs` 追加一份 ≤2048px PNG（远端源文件也 ≤20MB 重下一遍）。`thumb.ts` / `preview.ts` 全无 TTL 或容量淘汰 | 远端预览直接用「远端身份 + 远端 size/mtime」构造单一 key（`remoteThumb` 已是正确写法，thumb.ts:175 传入了 mtime/size）；并给缓存目录加 LRU/大小上限（如 512MB）与启动期清理 |
| 64 | P2 建议 | thumb.ts:205-216（`quicklookOpen` 远端分支） | 远端 QuickLook 下载缓存键 `thumbKeyOf('ql://host:path', 0, 0)` **忽略 mtime/size**，且 `if (!existsSync(cached))` 命中即跳过下载 → 远端同名文件更新后，用户按空格（或点「系统预览」）永远看到**旧内容**，界面上无任何「已缓存/陈旧」提示，只有清空缓存目录才能恢复。系统 `qlmanage -p` 出来的还是主进程缓存目录里的副本，用户不知道看的不是当前文件 | key 带上 `mtime/size`（列表里已有）；或每次强制重下到唯一 tmp 并在 `qlmanage` 退出后清理；至少在 UI 上对远端预览注明「来自缓存副本」 |
| 65 | P2 建议 | ssh-pool.ts:376-401（`openJumpStream`）、:405-505（`connectSsh`） | ProxyJump 三处生命周期缺口：①`jumpClient.forwardOut(...)` 无超时——跳板接受连接但拒绝/悬挂 direct-tcpip 时 `await openJumpStream` 永不 resolve，而 shellConnect 的 25s 兜底定时器是**拿到流之后**才起（`:507` 之后），故连接路径可被无限期挂住；②`createDedicatedClient(jump)` 成功但后续同步步抛错时（`:484-495` 区段的 `catch`）已建立的 `jumpClient` 不在 `finally` 里，`endJumpClient` 只在流 `close`/`error`（`:393`、`:498`）触发 → 泄漏一条跳板连接；③`poolKey`（`:58-61`）只把 `jumpServerId` 编进 key，不含跳板凭证指纹 ⇒ 用户在 ServerForm 改了跳板密码/密钥后，已池化的目标连接仍复用旧跳板隧道（`destroyPoolEntry`/`invalidate` 均不触发） | ①给 forwardOut 包一层可配置超时（建议 15s）并 `jumpClient.end()`；②`openJumpStream` 用 try/catch 包住「拿到 stream 之前」的全部路径，异常统一 `end()`；③key 追加 `hash(jump.password/privateKey/passphrase/host:port)`，或跳板服务器保存时按 `jumpServerId` 反查并 `invalidate` 相关条目 |
| 66 | P2 建议 | global.css:354-363（`.btn.danger`）+ SyncWizard.tsx:603 | 危险按钮未按设计令牌实现：`background: linear-gradient(180deg, #fda4af, var(--coral))` + `color: #fff` 硬编码，**既不用 `--on-danger` 也不用 `--coral-soft`**，且 `[data-theme='nord']`（global.css:166-215）无任何覆盖。而 `design-v1.1-ui.md` §1.4-8/§1.5 明确测得 Nord 下白字压 `#bf616a` 只有 4.09:1（不达标），规定 Nord 的危险按钮改用 `coral-soft` 底 + `coral` 描边 + `--text` 前景，并要求 Nord 的 coral「仅作图形」。这个类正是 v1.1 破坏性动作「执行同步（含 N 项删除）」的载体（`counts.del > 0 ? 'danger' : 'primary'`）→ 最该符合规格的按钮恰好不合规 | `.btn.danger { background: var(--coral); color: var(--on-danger); }` + 新增 `[data-theme='nord'] .btn.danger { background: var(--coral-soft); border-color: var(--coral); color: var(--text); }`；渐变属规格外装饰，建议去掉 |
| 67 | P2 存疑 | SftpView.tsx:1727-1737 + main.ts:482-524 | 拖出到 Finder 的原生拖拽在非 `dragstart` 上下文中发起：`nativeDragOut` 由 `mousemove` 里的 `isOutsideWindow` 判定后调用（无 HTML5 `dragstart`/`dataTransfer`，全文件仅 `:1790/:1802` 读外部投递的 `dataTransfer`）。Electron `webContents.startDrag()` 官方约束是「在 `dragstart` 事件处理中调用」。当前实现还额外把这个风险放大两处：主进程 `startDrag` 包在 `void (async () => { await app.getFileIcon(...) … })()` 里（`:502-519`，手势早已结束），而失败被 `catch {}` 吞掉并照样 `e.returnValue = true`（`:520`）→ 渲染层认为成功，连 `:727-729` 的兜底提示都不出。本地侧 `api.startDrag`（`:698`）同样从 mousemove 调用 | 需真机验证：拖一个本地文件到 Finder，观察是否出现系统拖拽阴影并成功落盘。若无效：改为给行元素加 `draggable` + 在 `dragstart` 内同步 sendSync 调用 `startDrag`（图标改为 `nativeImage` 预取/缓存，避免 await 打断手势），并把主进程 `startDrag` 的异常通过 `returnValue` 回传真实结果 |
| 68 | P3 备注 | PaneTerminal.tsx:33-36 | 搜索高亮装饰色硬编码 `#2563eb` / `#fbbf24`（`matchBorder`/`activeMatchBorder`/`matchOverviewRuler`/`activeMatchColorOverviewRuler`），5 主题共用同一对蓝/琥珀。与「别名变量最多 3 个、其余走令牌」的约定不符（浅色主题上 `#2563eb` 尚可，但 Nord 蓝 `#88c0d0` 体系下偏色） | 令牌化需读取 `theme` 后传入 xterm decorations（可 `useEffect` 依赖 `theme` 重建 decorations）；若维持现状，请把注释改成「刻意固定，跨主题一致辨识」并说明取舍 |
| 69 | P3 备注 | global.css:63/112/161/210（`--link`） | v1.1 新增的 3 个语义别名之一 `--link` 在四个主题块都定义，但 `grep var(--link)` **全仓零引用**（`--danger-text`、`--on-danger` 各 19 处使用）→ 死令牌，规格 §1.4 的「链接色与强调色分离」实际未落地 | 在远端搜索跳转、面包屑、快捷键提示等可点文字上启用 `--link`；或按「不引入未使用令牌」原则删除 |
| 70 | P3 备注 | TransferQueue.tsx:410/419/438/480、RemoteSearch.tsx:222、SettingsModal.tsx:448/477/630 | 新增 UI 仍有 `fontSize: 11` / `11.5` 与 `--text-3` 直接压在 `--surface` 上的组合（规格 §1.4-1：`surface`/`elevated` 上的可读 meta 一律 `--text-2`；§1.4-1 亦要求新界面正文/元信息 ≥12px）。v1.0.5 审查 #17 已把对比度整体拉到 ≥4.5:1，v1.1 新代码把低对比小字又加回来了 | 逐处 `--text-3 → --text-2` 并把 11px 提到 12px；确需弱化用 `opacity` 之外再核一次 Nord/Sand 下的比值 |
| 71 | P3 备注 | PaneTerminal.tsx:244-257 | `ssh-closed` 处理里做了 `setStatus/setLogState/unregisterHandle/scheduleAutoReconnect`，但**没有清 `sessionIdRef.current`**（只有 `reconnect`/`attemptRunner`/卸载路径 `:297-320`、`:495-499` 会清）。因此会话已关闭后：`term.onData`（`:462-471`）继续对死 sid 发 `shellWrite`、ResizeObserver 继续发 `shellResize`（`:476-478`）、日志菜单 `startLog`（`:621-636`）可在死会话上创建空 `.log` 文件并占住主进程 `active` Map 直到 stop。主进程侧 `shellWrite/shellResize/shellClose` 对未知 sid 均 `if (!s) return`（shell.ts:153-175）⇒ 无报错、无功能损坏，纯噪声 + 空文件 | 在 `offClosed` 内 `sessionIdRef.current = null`（重连路径自己会重新赋值），或对 `status !== 'open'` 时跳过 write/resize |
| 72 | P3 备注 | batch-rename.ts:45-57（`transform`） | 正则模式 `name.replace(re, o.replace)` 直接把替换串交给 JS：`$1/$&/$\`/$'` 会被解释，用户想在文件名里插入字面 `$`（如 `$2026`）需写 `$$`，界面（BatchRenameModal.tsx:208 placeholder「如 2026-$1」）只示范了捕获组引用、未提示 `$` 为特殊字符。另 `findreplace` 忽略大小写分支（`:51-52`）把 find 转义后当正则跑，替换串同样享受 `$` 语义（与区分大小写分支的 `split/join` 行为不一致：`$` 在 `split/join` 里是字面量）⇒ 同一「查找替换」勾选/取消「区分大小写」结果不同 | 统一为「替换串按字面处理，仅正则模式支持 `$n`」：字面替换分支用回调 `() => o.replace`；并在输入框 placeholder/提示注明 `$` 需转义 |
| 73 | P3 备注 | folder-sync.ts:25-31（`isSafeRelPath`）+ tests/folder-sync.test.cjs:112 | 防逃逸把 `\` 整体列为非法（`a\b` 为 false）。POSIX 上 `\` 是合法文件名字符，远端确实可能存在 → 这类文件在同步计划里逐条 `非法相对路径` 失败（runSync 已按条目失败不中断，行为安全），但用户看不出原因 | 只在 Windows 目标语义下拒 `\`；POSIX 保留字面反斜杠并把「路径分隔」限定为 `/`，同时把该条 reason 透传到预览行的 tooltip |
| 74 | P3 备注 | folder-sync.ts:65-66、:100-102（`planSync`） | 目录条目在源/目标两个循环里都显式 `continue`（只隐式 `mkdirSync recursive` 建父目录）⇒ ①源侧空目录不会在目标创建；②镜像模式删完文件后目标遗留空目录，反复同步也无法收敛。与 rsync 语义有差异，用户按 rsync 直觉预期「目录结构一致」 | 计划里把「仅目标存在的目录」在镜像模式列为 `delete`（按路径深度降序删，runSync 已有降序删除链）；源侧空目录作为 `mkdir` 条目（预览可折叠） |
| 75 | P3 备注 | folder-sync.ts:355-400（`runSync` 取消分支，`:359`、`:395`） | 取消时对**剩余每一条** `deps.emit({kind:'item', status:'cancelled'})`。5 万条计划点「取消」→ 短时间 5 万次 `webContents.send` + 渲染层 5 万次 `setRunItems(prev.map(...))`（每次 O(N)）→ O(N²) 更新，UI 明显卡顿甚至假死 | 取消时改为聚合上报（一条 `progress`/`done(cancelled)` + 剩余计数），渲染层批量置灰；或 `setRunItems` 用一次性 Map 重建 |
| 76 | P3 备注 | checksum.ts:60-75（`remoteFileHash`） | 远端两个命令都失败时错误为 `无法解析 MD5 输出：（空）`——真实原因（文件不存在 / 无权限 / 目录）被 stdout 判空逻辑吃掉；`:61` 只在「主命令抛错」时给出「该服务器可能禁用了 shell 执行」这类可操作文案 | 回退分支保留并拼接 `r.stderr` 与退出码，按 `No such file|Permission denied|Is a directory` 映射中文原因 |
| 77 | P3 备注 | disk-space.ts:7-19（`parseDfK`） | 解析假设「从末往上第一条 ≥4 列、第 4 列为数字」的行即数据行。`df -k` 在设备名过长时会折行，续行的第 4 列是容量百分比 `100%`（`Number('100%')` → NaN 被跳过）→ 继续上溯只拿到设备名列（<4 列）→ 返回 `null`；`localFreeBytes`/预检按「失败不阻断」设计静默跳过。另 `:15` 的 `/^1K-blocks\|Available$/i.test(cols[3])` 只能匹配整串等于 `1K-blocks` 或 `Available`，对数据行永不成立，属冗余分支 | 用 `df -k -P <path>`（POSIX 单行输出）并解析最后一行的第 4 字段；表头跳过改为按 `cols[0] === 'Filesystem'` 或按 header 行数固定跳过 |
| 78 | P3 备注 | main.ts:346-350（`remote_search_start`） | 入参校验口径与其他新通道不一致：`pattern` 非空、`taskId`/`depth` 有钳制（0–64），但 `root` 只 `typeof string`，非绝对路径直接交给 `sftp.readdir`（相对远端登录目录解析，与 `thumb/preview/checksum` 一律要求 `startsWith('/')` 不同）；`pattern` 无长度上限，极端 `*a*a*a*a*a*b` 形态在主进程构造正则并对每个文件名执行（V8 有部分优化，风险低但非零） | 与其他通道统一 `root` 必须绝对路径（空则回落 `/`，非法则 throw）；`pattern.length > 256` 直接拒绝并在搜索框提示 |
| 79 | P3 备注 | grid-view.ts:22-25（`gridIndex`） | 函数只被 `tests/view-preview.test.cjs:180-181` 引用，产品代码零调用（网格键盘导航未实现：SftpView 无 `ArrowLeft/ArrowRight` 分支，`chunkRows`/`gridCols` 才是实际使用的）。注释「越界返回 -1」也只覆盖下界（上界不校验），测试没覆盖这条断言 ⇒ 绿灯给人「网格方向键已实现并有测试」的错觉 | 要么接上方向键选择（并用例补上界断言），要么删除该导出并在规格里把「网格键盘导航」登记为未实现（同 v1.0.5 审查 #19 的处理方式） |
| 80 | P3 备注 | QuickCommandPalette.tsx:196-200 | 无可用终端时 `Enter` 静默不发送（`if (cmd && sendTarget) send(cmd)`），行内按钮已有 `sendDisabled + title`（`:270-271`）但键盘路径无任何反馈，用户以为「发出去了」。另：⌘K 发送走 `target.write` 直写单 pane，**不参与广播**（与 §2.1「发送到当前活动终端」一致，但广播开着时容易误解为群发） | `!sendTarget` 时给一次 `toast.error('发送失败','没有可用的终端…')`（与 `send()` 内 `:95-98` 同文案）；可在横幅文案里补一句「⌘K 发送不参与广播」 |
| 81 | P3 备注 | tab-store.ts:230-235（`ensurePanes`） | `focusedPaneId: t.focusedPaneId ?? root.id`：`root` 是调用方传入的任意节点。当前唯一调用方（TerminalView 的 legacy 兜底）传 `makeLeaf(...)` 的叶节点，语义正确；但该 action 未约束入参形态，若将来以 split 根调用会把 `focusedPaneId` 指向非叶 id（`resolveSendTarget` 回落、`cyclePaneFocus` 都不认 split id） | 签名收窄为 `root: PaneLeaf`，或内部 `focusedPaneId: t.focusedPaneId ?? firstLeafId(root)` |
| 82 | P3 备注 | tests/（21 套件全为 `.cjs` 纯逻辑） | 断言质量总体不错（`folder-sync.test.cjs` 覆盖 mtime 容差边界 `±2s`、删除门控 `keep` 计划即使误传 delete 条目也被拒、复制升序/删除降序、取消收敛、逃逸路径单条失败；`pane-tree.test.cjs` 覆盖 ratio 钳制与 NaN 回落；`settings-merge`/`proxyjump`/`transfer-enhance` 也含异常路径）。**缺口在集成层**：`tab-store.closePane/last-pane`、`resolveSendTarget` 回落、`SyncWizard` 的 step/`cmpRunning` 状态机（正是 #55 的失效点）、`planBatchRename → onApply` 映射都只有截图验收，无自动化断言 | 把 store 与「事件→状态」映射抽成可 node 直调的纯 reducer（沿用 `tests/shots/harness.tsx` 的事件注入思路）各补 5–10 项；本类缺陷（可达性/时序）回归成本最低 |
| 83 | P3 备注 | build 产物 `out/renderer/assets/index-3qW1ZTM0.js 1,125.19 kB` | 渲染层单 chunk 1.1MB（xterm + react + 全部模态），无 code-splitting、无 sourcemap 之外的按需加载。首帧解析与内存在低端机型上偏重；v1.1 新增 6 个模态全部进主包 | 对 QuickLook/SyncWizard/BatchRename/Checksum/Settings 用 `React.lazy` 分包（都是点击后才需要）；`vite` 配 `manualChunks` 拆 xterm |
| 84 | P3 备注 | SftpView.tsx:646-689、drag-out.ts:31-36、local-fs.ts:212-214 | 拖出远端文件的临时落盘：目标固定 `~/.shelflux-dnd/<basename>`，①从不删除（每次拖出永久驻留，含大文件）；②同名不同文件互相覆盖（`dndLocalPath` 只取 basename，无 taskId 前缀），若上一次拖拽已在 Finder 侧建立引用还可能拖到错内容；③多文件在 `for` 里 `await downloadForDragOut` 串行下载，慢链路下排队等待 | 文件名加短随机后缀（`${key}_${basename}`）；任务结束或 app 退出时清理 `~/.shelflux-dnd`；多文件用既有并发上限并行下载 |
| 85 | P3 备注 | ChecksumDialog.tsx:40-73 | ①哈希不可取消：`cancelled` 只拦 UI 更新，主进程 `md5sum` 全量读文件（大文件数十秒到分钟级）继续跑，且 `checksum_*` 通道无 taskId/取消语义；②MD5 与 SHA-256 串行 ⇒ 两次全量读；③effect 依赖含 `server` 对象引用，服务器列表任何刷新都会从头重算 | 至少 `Promise.allSettled` 并行两算法 + 依赖收窄到 `server.id`；若要支持取消，复用传输侧 taskId + `cancel_transfer` 模式（`checksum_local/remote` 增加 taskId 入参） |
| 86 | P3 备注 | terminal-session-store.ts:99-111（`resolveSendTarget`） | 聚焦 pane 尚未在册时回落「该页签任一在册会话」（`:107-109` 遍历取第一个命中 tabId 的句柄，顺序按 `Object.keys` 插入序）。同一页签多 pane 且目标 pane 正在重连时，⌘K 的命令会落到**同主机的另一个 pane**，界面提示只说「已发送到 <页签标题>」（QuickCommandPalette.tsx:101-103），用户不易发现落点变了。主机相同 ⇒ 风险有限，且比「按钮误灰」的取舍在注释 `:96-97` 已写明 | 提示文案带上具体 pane 序号/标题；或回落时先 `toast.info('已发送到同页签的空闲面板')` |

### 关键证据摘录

**#53 / #54 · 终端快捷键在捕获期劫持控制字符、且无弹窗与输入框守卫**

```163:188:src/App.tsx
      if (mod && (e.key === 'w' || e.key === 'W')) {
        if (inField) return                       // ← App 侧有输入框守卫
        e.preventDefault()
        closeActive()
```

```327:348:src/components/TerminalView.tsx
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return       // ← 无 metaKey 区分、无 inField、无 hasOpenDialog()
      const k = e.key
      if (k === 'd' || k === 'D') { e.preventDefault(); e.stopPropagation(); split(...) }
      else if (k === 'w' || k === 'W') { e.preventDefault(); e.stopPropagation(); closePaneRequested(focusId) }
      else if (k === '[' || k === ']') { e.preventDefault(); e.stopPropagation(); cyclePaneFocus(...) }
    }
    window.addEventListener('keydown', onKey, true)   // 捕获期：早于 xterm 的 textarea 处理
```

对照 `SftpView.tsx:1596-1598`（同类守卫存在）与 `PaneTerminal.tsx:377-388`（`Ctrl/Cmd+R` 只在断开态挂监听，注释：「避免抢占终端内的正常输入」）——守卫机制在仓库里是现成的，只是分屏新代码没用。
关闭确认缺失：`TerminalView.tsx:287` 注释「最后一个 pane = 关闭页签（既有路径…）」→ `closePaneRequested` 内 `if (r.last) closeTab(tab.id)`，而 `tab-store.closeTab` 与 `TabBar.tsx:222-231` 都不弹确认，规格 §2.3 所引用的「既有确认」在代码中不存在。

**#55 · 比较中态不可达（step 推进点与扫描 UI 位置错配）**

```164:170:src/components/SyncWizard.tsx
      } else if (ev.kind === 'plan') {
        setEntries(ev.entries); setConfirmDel(false)
        setCmpRunning(false)          // ← 先关 running
        setStep(2)                    // ← 才进 step2
```

```404:412:src/components/SyncWizard.tsx
        {step === 2 && (
          … {cmpRunning ? (          // ← 与上面互斥，永不渲染
              <div className="sync-scan">
                <div className="sync-scan-track" role="progressbar" aria-label="正在比较" />
                正在比较… 已扫描 <span className="num">{cmpScanned}</span> 个目录
```

同一时间第 1 步可见反馈只有 `:583` `disabled={!dirsValid || cmpRunning}`（按钮变灰），而 `:151` / `:316` 又禁掉了 Esc 与遮罩关闭。

**#66 · 危险按钮硬编码 + Nord 无覆盖**

```354:357:src/styles/global.css
.btn.danger {
  background: linear-gradient(180deg, #fda4af, var(--coral));
  color: #fff;
}
```
`grep -n "data-theme" src/styles/global.css` → `166:[data-theme='nord']` 区块内无 `.btn.danger` 覆盖；`:212` 定义 `--on-danger: var(--text)` 却不被该按钮使用。使用处：`SyncWizard.tsx:603` `className={`btn ${counts.del > 0 ? 'danger' : 'primary'}`}`（镜像删除执行按钮）。

**#63 / #64 · 远端预览缓存键的两个方向都错**

```158:195:electron/services/preview.ts
  const key = thumbKeyOf(`sftp://${server.host}:${path}`, 0, 0)   // 源文件路径固定
  … 每次重新下载并写 tmp（truncate）
  return await imagePreviewFrom(tmp, `remote:${server.host}`)     // → key 含 tmp 的下载 mtime
```
```128:132:electron/services/preview.ts
  const st = statSync(srcPath)                                     // ← tmp 的 mtime = 刚刚下载
  const key = thumbKeyOf(`${keyPrefix}:${srcPath}`, st.mtimeMs, st.size)
  const cached = readThumbCache(dir, key)                          // 永不命中，PNG 持续累积
```
```211:214:electron/services/thumb.ts
    const key = thumbKeyOf(`ql://${server.host}:${path}`, 0, 0)     // ← 忽略 mtime/size
    if (!existsSync(cached)) { await sftpReadToFile(...) }          // 陈旧副本永久命中
```

### 已交叉验证为“无问题”的项（供后续审查省事）

- **IPC 三表一致**：preload `ALLOWED_INVOKE`/`ALLOWED_EVENTS`（含动态前缀 `transfer-progress-`/`remote-search-`/`folder-sync-`）↔ `src/lib/ipc.ts` 调用点 ↔ `ipcMain.handle/on` 注册，脚本比对无「渲染用了但没白名单」的通道；`start_drag` 走 `sendSync` + `ipcMain.on`，不受 invoke 白名单约束（正确），`known_hosts_trust` 无调用方（死代码）。
- **同步入参清洗**：`main.ts:375-479` 方向/删除模式/动作枚举白名单、`qPath` 绝对路径 + ≤1024 + 无 NUL、`relPath` 经 `isSafeRelPath`/`joinSafe` 拒 `..`、绝对路径、空段；`sync_run_start` 要求 `confirmDeletes === true` 才允许删除。
- **镜像删除三重门**：`planSync` 仅 `deleteMode==='mirror'` 产出 `delete` 条目 → 向导 step2 勾选 `confirmDel` 才能点亮按钮（未勾选时按钮 disabled）→ 主进程再校验 `confirmDeletes`。单测 `folder-sync.test.cjs:241-246` 额外断言「keep 计划即使误传 delete 条目也被拒」。
- **广播默认关 + 开启确认 + 常驻横幅 + 一键关 + <2 会话自动关**：`TerminalView.tsx:213-245`（`askConfirm`，注册在 dialog-store 内）、`:494-507`、`terminal-session-store.ts` 句柄不足自动置 false。符合 §2.5 与 `design.md:198`。
- **凭证不外泄**：`queue-persist` 落盘前剥离 password/privateKey/passphrase（`transfer-enhance.test.cjs:419` 有断言），队列恢复只按 `serverId` 找回凭证。
- **会话与日志释放**：PaneTerminal 卸载链 `controller.cancel → ResizeObserver.disconnect → 全部 unsub → unregisterHandle → sessionLogStop → shellClose`；`TerminalView` 卸载 `clearTabPane(tab.id)`；`ssh-closed` 里 `unregisterHandle()` 确保广播/⌘K 不再指向死会话。连接途中关页签的迟到会话由 `disposedRef` 守卫主动 `shellClose`（沿用 v1.0.5 #39 的机制，重构后仍在）。
- **`settings-merge`**：旧/坏配置合并（`deepMerge` 类型不符保留默认、数组整体替换、legacy `dark/light/solarized` 主题迁移、`clampInt` 钳制、`sanitizeQuickCommands` 去重与结构校验、非法 `cursorStyle` → `'bar'` 与 `DEFAULT_TERMINAL_SETTINGS.cursorStyle` 一致）。
- **shellQuote 覆盖面**：`df -k`、`md5sum/sha256sum/md5 -q/shasum`、远端删除相关命令均经 `shellQuote`（POSIX 单引号转义），另有 `execFile('/usr/bin/sips'|'/usr/bin/qlmanage', [args])` 不经 shell。
- **session-log 目录**：`resolveLogDir` 要求绝对路径（`~` 展开、含 NUL 拒绝），写文件前 `filePath.startsWith(dir + sep)` 复核；主机名经 `sanitizeLogHost` 过滤。
- **thumb 缓存键白名单** `^[0-9a-f]{32}$`（`isThumbKey`），读缓存/删缓存均先校验，防目录穿越；`stripPartialUtf8` 的 UTF-8 尾断处理正确。
- **pane 树纯函数**：不可变更新（未触碰子树引用相等）、`removeLeaf` 唯一叶返回 `null`、`setRatio` 钳制 0.1–0.9 且非有限值回落 0.5、`canSplit` 的 `MIN_PANE_W/H`、`MIN_WINDOW_W` 边界均有断言。
- **远端搜索不跟随符号链接**（`walkSearch` 仅按 `S_IFDIR` 入队）、单目录权限错误跳过而不中断整体。

### 结论

**P0（阻断）：无。** 未发现数据损坏、误删远端文件、凭证泄漏或构建/类型失败。`npm run typecheck`、`npm test`、`npm run build` 本机复跑均绿。

**P1（必须修，4 条）**：
1. **#53** 分屏快捷键在 window 捕获期吞掉 `Ctrl+W/D/[`（终端控制字符），最后一个 pane 关闭时无任何确认即销毁在跑的远程会话——功能正确性 + 数据安全 + 违反 §2.3。
2. **#54** 同一 handler 缺 `hasOpenDialog()`/输入框守卫：弹窗开着也能关掉背后的页签。
3. **#55** 文件夹同步「比较中」进度与取消入口不可达（扫描 UI 位于永不渲染的分支）：深目录树下模态表现为无进度、无取消、Esc/遮罩全禁——违反 §2.2。
4. **#56** `package.json` 仍 `1.0.5`、CHANGELOG 无 `[1.1.0]`：验收项未达成，关于面板与更新自检都会报错版本号。

**可发布性判断：不建议直接发布（NO-GO，待修后复审）。**
- #56 是纯配置修复（分钟级）；#53/#54/#55 集中在两处代码（TerminalView 的 keydown handler、SyncWizard 的 step 推进），改法明确、影响面可控，预计半天内含回归。
- 其余 P2 中，建议在发布前一并处理 **#57/#58/#59**（三处「主进程任务失去 UI 句柄」的孤儿：同步比较、远端搜索、暂停后移除的传输）与 **#67**（拖出到 Finder 是否真能用，需一次真机验证——若无效则是宣称特性缺失，需回到 #67 建议的 `dragstart` 方案）。#60/#62/#63/#64/#65/#66 可作为 v1.1.1 跟进，但 #64（陈旧预览）与 #65（跳板悬挂）建议不要拖过两个版本。
- **必须补的验证（本次审查未执行）**：① 真机拖出本地/远端文件到 Finder（#67）；② 对 5 万条目目录做同步比较，实测主进程冻结程度（#62）与执行清单渲染（#60/#75）；③ 有 ProxyJump 与「故意拒绝 direct-tcpip 的跳板」环境下的连接悬挂复现（#65）；④ 远端图片/文本更新后按空格是否显示旧内容（#64）。

**发现统计**：P0 = 0；P1 = 4；P2 = 11；P3 = 19；合计 34 条（编号 53–86；其中 #67 标「存疑」需运行时确认，#82/#83 为工程性与包体观察项，#86 为体验一致性备注）。

---

### 复审（2026-11-16，修复轮后）

复审人：代码审查员。**只读复核，未改动任何源码**（本文件是唯一被写入的文件）。范围＝任务卡指定的 #53/#54/#55/#56（P1）＋ #57/#58/#59（高危 P2）修复闭环，外加「本轮是否引入新问题」与「xterm textarea 取舍裁定」。#60–#86 按任务卡不重测，仍登记为 v1.1.1 跟进；#67 保持已知限制。

**本轮新增/改动文件（全文核读）**：`src/lib/hotkey-guards.ts`（87 行，新）、`src/lib/sync-wizard-flow.ts`（51 行，新）、`tests/hotkey-guards.test.cjs`（8 用例，新）、`tests/sync-wizard-flow.test.cjs`（9 用例，新）；改动 `src/components/TerminalView.tsx`、`src/components/SyncWizard.tsx`、`src/components/SftpView.tsx`、`src/lib/queue-persist.ts`、`src/components/TransferQueue.tsx`、`package.json`、`CHANGELOG.md`。

**复跑验证（本次实际执行，非引用开发者自述）**：
- `npm run typecheck` → `tsc -p tsconfig.json` + `tsc -p tsconfig.node.json`，exit 0，无诊断输出。
- `npm test`（`node tests/run.cjs`）→ 23 个套件全部 exit 0；输出行计数 `^PASS` = **286**、`^FAIL` = **0**；末行「✓ 全部测试通过」。**与修复声明「23 套件 286 用例全绿」一致，已独立核实。**
- `npm run build` → 成功；renderer 单 chunk `out/renderer/assets/index-BN1UZs9V.js` 1,128.53 kB（同 #83，未恶化）。
- 只读检索：`grep -E "Menu\.|setApplicationMenu|buildFromTemplate|role: '(close|quit)'|accelerator" electron/**` → **无命中**，即 electron 侧无原生菜单/accelerator，⌘W 的唯一入口在渲染进程（#87 判定前提）。
- 只读检索：`grep -n '"test"' package.json` → `node tests/run.cjs`；`/bin/ls tests/*.test.cjs` → 23 个文件，与 run.cjs:103-112 的 suites 数组一一对应。

#### 逐条复审结论（#53–#59）

| # | 原判 | 复审判定 | 证据（仓库相对路径:行号） |
|---|---|---|---|
| 53 | P1 捕获期吞 `Ctrl+W/D/[` ＋ 最后 pane 关闭无确认 | **部分解决**：吞键问题已闭环；确认链路仍有绕过（见 #87） | `src/lib/hotkey-guards.ts:33-42` `paneHotkeyAction` 先要求 `metaKey && !ctrlKey && !altKey`，纯 Ctrl 组合返回 `null`；`src/components/TerminalView.tsx:345-356` 顺序为「算 action → 守卫 → 才 preventDefault/stopPropagation」，故 `Ctrl+W/D/[` 在捕获期原样落到 xterm。`tests/hotkey-guards.test.cjs`「纯 Ctrl 组合返回 null（Ctrl+W/D/[ 归还 xterm，#53 核心）」PASS。`src/components/PaneTerminal.tsx:430-457` xterm custom handler 未被改动，控制字符仍可送达 shell。关闭侧：`TerminalView.tsx:287-306` 最后 pane 走 `askConfirm(...danger:true)` 后才 `closeTab`。 |
| 54 | P1 缺 `hasOpenDialog()`／输入框守卫 | **已解决**（TerminalView 路由内） | `hotkey-guards.ts:74-78`：守卫优先级＝dialog/overlay ＞ 终端本体放行 ＞ 可编辑目标抑制；`TerminalView.tsx:348-354` 传入 `dialogOpen: hasOpenDialog()`、`overlayOpen: visibleOverlayOpen()`。`visibleOverlayOpen()` 用 `.modal, .qc-palette` ＋ `offsetParent !== null`（:81-87），实测覆盖本轮全部相关浮层：`QuickLookModal.tsx:159`、`BatchRenameModal.tsx:148`、`ServerForm.tsx:258`、`SettingsModal.tsx:144`、`ChecksumDialog.tsx:91`、`SyncWizard.tsx:334`（`modal sync-modal`）、`QuickCommandPalette.tsx:217`。可见性判定成立的前提已核实：fixed 定位在 `.modal-overlay`（`src/styles/global.css:697-707`）/`.qc-overlay`（`src/components/QuickCommands.css:2-12`）上，`.modal`/`.qc-palette` 本身是其中的非 fixed 子元素（`global.css:708`），故 `offsetParent` 非 null。 |
| 55 | P1 扫描 UI 不可达（step 推进缺失） | **已解决** | `src/lib/sync-wizard-flow.ts` 全部转移把 `running===true` 与 `step===2` 绑定（不变式注释＋`cmpStartTransition` 返回 `{step:2,running:true,...}`）；`SyncWizard.tsx:134-139` `applyCmp` 为唯一入口（`step:null` 不改动当前 step），`:245` 在 invoke **之前** `applyCmp(cmpStartTransition())`，`:419-432` 扫描视图（进度条/已扫描 N 个目录/取消）条件 `step === 2` 且 `cmpRunning` → 首帧即可达。取消出口端到端可用：`cancelCompare`（:256-258）→ `electron/main.ts:469-479 sync_cancel` → `electron/services/folder-sync.ts:285,287` 抛 `SYNC_CANCELLED` → `main.ts:433` 发 `done{cancelled:true}` → `cmpDoneTransition` 回落 step1。`src/App.tsx` 层无影响。回归：`tests/sync-wizard-flow.test.cjs` 9 用例，含 cancelled / error / invoke 抛错 / 非法入参（`NaN` 回落 0）/ 跨序列不变式 / 取消后重开，**非只测 happy path**。 |
| 56 | P1 版本号与 CHANGELOG | **已解决** | `package.json:3` `"version": "1.1.0"`（typecheck/build 输出的包名行亦显示 `shelflux@1.1.0`）；`CHANGELOG.md` 顶部条目 `## [1.1.0] - 2026-11-16`。 |
| 57 | P2 向导卸载不取消在途比较 | **已解决** | `SyncWizard.tsx:214-227` 卸载清理同时处理执行与比较：`if (phaseRef.current === 'running' && runTaskRef.current) void api.syncCancel(...)`、`if (cmpTaskRef.current) void api.syncCancel(cmpTaskRef.current)`。`cmpTaskRef` 的权威性已核实：`plan`/`done` 分支都 `setCmpTask(null)`（:185、:188），故只在「遍历未结束」时发取消。挂载条件核实：`SftpView.tsx:2044-2046` 是 `{syncOpen && <SyncWizard open ... />}` 条件挂载 → 关闭即卸载，清理确实执行（若父级常驻 `open={false}` 则不成立，此处成立）。 |
| 58 | P2 卸载不取消远端搜索 | **已解决** | `SftpView.tsx:566-572` 卸载 effect 先 `if (rsRef.current.taskId) void api.remoteSearchCancel(rsRef.current.taskId).catch(() => {})` 再 `rsCleanup()`；`taskId` 生命周期闭合：`rsStart` 赋值（:578-580），`done`（:614）、`rsCancel`（:627）、invoke 失败（:621）三处都经 `rsCleanup` 清空 → 不会对已结束任务发多余 cancel，也不会漏掉在途 BFS。 |
| 59 | P2 从队列移除暂停项不通知主进程 | **部分解决** | 主路径已修：`TransferQueue.tsx:473-489` 移除按钮 `if (removalNeedsCancel(t.status)) void api.cancelTransfer(t.id).catch(() => {})` 后才 `remove(t.id)`；`src/lib/queue-persist.ts:111-121` 语义与注释一致（paused/queued 需唤醒闸门，running 无移除入口，done/error 主进程已无任务）；`clearFinished` 只保留 running/error/paused/queued（`src/stores/transfer-store.ts:34-39`），不构成旁路。`tests/transfer-enhance.test.cjs:576-582` PASS。**残留第二条路径**：恢复横幅的「清空」`clearRestored`（`TransferQueue.tsx:253-261`）对**所有** `status === 'paused' || (status === 'error' && canResume)` 条目直接 `remove`，未按 `removalNeedsCancel` 先发 `cancelTransfer` → 本次会话内真暂停的条目走这条路仍会在主进程 `waitWhilePaused` 永久挂起（同 #59 病因）。记为 **#88**。 |

补充一条覆盖面确认：`.modal` 判定的实际命中集（grep `className="modal[ "]`）为 `BatchRenameModal.tsx:148`、`SyncWizard.tsx:334`、`SettingsModal.tsx:144`、`ServerPicker.tsx:45`、`TunnelManager.tsx:209`、`ServerForm.tsx:258`、`ChecksumDialog.tsx:91`、`QuickLookModal.tsx:159`、`DialogHost.tsx:18/38/69/90` —— 即所有模态（含页签选择器、隧道管理器）都被 `visibleOverlayOpen()` 覆盖，无遗漏的浮层类名。

#### 声明取舍的裁定：终端本体（`closest('.xterm')`）＋仅 Cmd 前提下放行

**结论：可接受，且比任务卡原写法（「xterm 内部 textarea 也算可编辑目标」）更正确。** 依据（均为实测/实读，非推测）：

1. **原写法会直接废掉 §2.3 承诺。** 终端聚焦时 `document.activeElement` 就是 xterm 的 helper textarea，若把它归入可编辑目标，则 `⌘D / ⌘⇧D / ⌘W / ⌘[ / ⌘]` 在终端内**永远**被抑制——这恰恰是 §2.3 要求「终端聚焦时可用」的四个键。取舍是必要的，不是偷懒。
2. **风险来源确实被排除在 `.xterm` 子树之外。** 终端搜索条 `<div className="term-search-bar">`（`src/components/PaneTerminal.tsx:790`）与 `.term-shell`（:858）是兄弟节点，xterm 只挂进 `ref={hostRef} className="term-host"`（:870-871），故搜索 INPUT 的 `closest('.xterm')` 为 `null` → 落到 `isEditableTarget` → 被抑制。⌘K 面板输入框在 `.qc-palette` 内，同样被 `overlayOpen` 优先抑制。
3. **「仅 Cmd」不构成新敞口。** macOS 终端里 ⌘ 组合不是控制字符；Ctrl 组合已完整归还（`paneHotkeyAction` 见上，`PaneTerminal.tsx:430-457` 的 custom handler 只在 `v/c/f/k` 上做取舍，其余返回 `true` 交 xterm 发 0x17/0x04/0x1b）。
4. **必须保持的回归约束（写进代码注释更稳妥，目前只在 `hotkey-guards.ts:44-48` 有说明）**：
   - a) 任何新增输入界面要么落在 `.modal`/`.qc-palette` 内，要么不在 `.xterm` 子树内，否则会被「终端本体放行」误伤；
   - b) `.modal`/`.qc-palette` **本体不得改为 `position: fixed`**——fixed 元素的 `offsetParent` 为 `null`，`visibleOverlayOpen()` 会全体判 false，#54 守卫随之失效（当前 fixed 在 overlay 层，见 `global.css:697`、`QuickCommands.css:2`，判定成立）。

#### 复审新发现（编号续 #86）

| # | 严重级 | 文件:行号 | 问题与证据 | 建议修复 |
|---|---|---|---|---|
| 87 | **P1** | `src/App.tsx:163-188`（＋ `src/stores/tab-store.ts:124-127`） | **⌘W 的全局路由仍绕过「关闭最后 pane／页签需确认」**。App 的 bubble 层只判 `inField`（:166-170、:183），**没有** `hasOpenDialog()`/`visibleOverlayOpen()` 守卫，命中即 `closeActive()` → `closeTab(activeId)`，全程无确认（:185）。可达场景（焦点既非可编辑元素、也不在 `.xterm` 内，故 TerminalView 的新守卫不介入或主动放行）：① 焦点在侧边栏项、页签栏、SFTP 文件行、任意 `.btn`（含弹窗底部按钮，`DialogHost.tsx:25` 未禁用）时按 ⌘W；② **刚被 #53 弹出的「关闭页签将断开该远程会话」确认框还开着时再按一次 ⌘W**——此时 `dialogOpen → paneHotkeyBlocked 返回 true → TerminalView.tsx:348-354 直接 return 且不调 stopPropagation → 事件冒泡到 App → 页签被关掉，确认被绕过。electron 侧无菜单/accelerator（本次 grep 无命中），渲染进程是唯一入口。**注意本轮的行为变化**：修复前 TerminalView 在捕获期无条件处理 ⌘W（弹窗开着也关背后 pane，即原 #54），修复后同一场景改为冒泡到 App → **关掉整个页签（含所有 pane 与在跑的传输）**，影响面更大。根因是 App 敞口自 v1.0.5 既存，但 §2.3 的确认要求要闭环必须堵这条。 | 在 `App.tsx:182` 分支内加 `if (hasOpenDialog() || visibleOverlayOpen()) return`，并把 ⌘W 统一交给 pane-aware 入口（等价于 `closePaneRequested(focusPane)`）而不是 `closeActive()`，使所有路由共用同一确认。改动局限一个分支，预计 ≤10 分钟。 |
| 88 | P2 | `src/components/TransferQueue.tsx:253-261` | `clearRestored`（恢复横幅的「清空」，`restored > 0` 时渲染于 :342-367）对**所有** `status === 'paused' || (status === 'error' && t.canResume)` 的条目直接 `remove(t.id)`，未按 `removalNeedsCancel(t.status)` 先发 `api.cancelTransfer`——与 #59 病因相同、路径不同。若用户在本次会话里真暂停了某个传输（主进程流块挂在 `waitWhilePaused` 上），又有重启恢复项因而看到该横幅，点「清空」会让那个在途任务失去 UI 句柄且永不唤醒；条目同时被 `unfinishedTransfers` 落盘逻辑移出持久队列 → 重启也找不回。 | `clearRestored` 内改为与 × 按钮一致的判定：`if (removalNeedsCancel(t.status)) void api.cancelTransfer(t.id).catch(() => {})` 再 `remove`；仅当 `restoredIdsRef.current.has(t.id)` 时可跳过（重启项主进程确无任务）。 |
| 89 | P3 | `src/components/TerminalView.tsx:294-299` | 确认文案写死「关闭页签将断开该**远程**会话」，但 `closePaneRequested` 对 `tab.kind === 'local'` 的本地终端页签同样触发（TerminalView 渲染 local/remote 两类，`App.tsx:273`），措辞与实际不符；且未提示「该页签仍在跑的传输任务」。 | 按 `t.kind` 分别措辞（本地：「关闭本机会话」），或在有在途传输时追加一句影响说明。 |
| 90 | P3（测试质量＋可用性观察） | `tests/hotkey-guards.test.cjs:99`；`src/components/SyncWizard.tsx:589-654` | ① 该用例给元素桩喂了 `closestSel: '.term-search-bar'` 却期望 `paneHotkeyBlocked === true`，而 `paneHotkeyBlocked` 只探测 `closest('.xterm')`（:76），桩的 `closestSel` 根本没被读取——断言恰好因 `INPUT → isEditableTarget` 而通过，**并未真正测到「搜索条不在 .xterm 内」这一结构性前提**（前提由本复审第 2 条实读补上）。建议改为挂载真实 DOM 或至少断言 `isTerminalTarget(el('.term-search-bar INPUT', closestSel:'.xterm-ancestor')) === false`。② 比较扫描态（`step===2 && cmpRunning`）下 footer 三个分支（:590/:606/:628）均不渲染 → 唯一出口是扫描 UI 内的「取消」（:428）；若 `sync_compare_start` invoke 已成功但 `folder-sync-<taskId>` 事件因窗口重载丢失，模态将无 Esc（:167 被 `cmpRunning` 禁）、无遮罩关闭（:331 被禁）、无 footer 按钮。建议扫描态 footer 保留一个「取消并关闭」。 |

#### 是否引入新问题（任务卡点名两处）

- **hotkey-guards 对终端本体放行的副作用**：除 #87 描述的「⌘W 冒泡到 App 后关掉整个页签」这一行为变化外，未发现其他劣化。终端本体放行后 `⌘D/⌘[ /⌘]` 在终端聚焦时可用（符合 §2.3），Ctrl 组合归还 shell（修复 #53 主诉）；`hidden` 页签不再注册监听（`TerminalView.tsx:343-344` `if (hidden) return`）→ 不存在「一次按键同时作用于多个已挂载页签」的放大问题；xterm custom key handler（`PaneTerminal.tsx:430-457`）未被本轮改动，⌘V/⌘C/⌘F/⌘K 语义不变。
- **sync-wizard-flow 与旧 step 导航按钮的交互**：`applyCmp` 只在 `t.step !== null` 时改 step（`SyncWizard.tsx:135`），因此 `plan` 之后的收尾 `done` 不会把用户从清单视图（step2 非扫描分支）拽回 step1；「← 上一步」（:606-610，条件 `step === 2 && !cmpRunning`）与「比较预览」（:596-603，条件 `step === 1`，`disabled` 含 `cmpRunning`）在新状态机下互斥且可达，无死锁分支；扫描态唯一缺口见 #90②。
- **既有项未恶化**：#60/#62/#63/#64/#65/#66/#67 本轮未触碰（`.btn.danger` 仍硬编码 `#fda4af`、`SyncWizard.tsx:618` 仍在使用；#85 ChecksumDialog 仍无取消入口）。

#### 复审后结论

| 维度 | 修复轮前 | 修复轮后 |
|---|---|---|
| P0 | 0 | 0 |
| P1 | 4（#53/#54/#55/#56） | **1**（#53 的确认链路残留 → 新编号 **#87**；#54/#55/#56 已闭环） |
| 高危 P2（本轮验收项） | #57/#58/#59 | #57/#58 闭环；#59 主路径闭环、残留分支 → **#88** |
| 新增 P2/P3 | — | #88（P2）、#89/#90（P3） |
| 回归验证 | 无 | 23 套件 / 286 用例 / 0 失败，typecheck ＋ build 全绿；新增 17 个用例专门锁 #53/#54/#55 |

**判定：可以进入测试（验证）阶段。** 修复声明经独立复核，除两处标注「部分」外全部为真：#53 吞键、#54 守卫、#55 状态机与扫描 UI 可达、#56 版本与 CHANGELOG、#57/#58 卸载取消均已在代码与测试中闭环，且 `sync_cancel → SYNC_CANCELLED → done{cancelled} → 回落 step1` 这条新可达扫描态的出口链路已逐段查实（不存在「进了扫描态出不来」）。xterm textarea 的取舍裁定为**可接受**，但须守住 #54 一节列出的 a/b 两条结构约束。

**发布 GO 仍未解除，缺口收敛为一条 P1 ＋ 一条 P2**：
1. **#87**（必须修）：⌘W 全局路由绕过关闭确认，且能在确认框打开时二次按键直接销毁页签——本轮把该场景的后果从「关一个 pane」放大为「关整个页签」，与 §2.3 冲突；修法局限 `App.tsx:182` 一个分支。
2. **#88**（建议随修，代价极小）：`clearRestored` 复用 `removalNeedsCancel` 即可。
3. 运行时仍需补的验证（不变）：#67 真机拖出；#87/#88 修复后建议加一条「确认框开着时连按两次 ⌘W」的组件级用例（目前 `tests/` 无组件层覆盖，见 #84）。

复审后统计：**P0 = 0；P1 = 1（#87）；P2 = 12（含 #88）；P3 = 21（含 #89/#90）**；本轮闭环 7 项中的 5 项全量、2 项部分。

---

### 二次复审（2026-11-16，#87/#88/#89）

只读复核，未改动任何源码（本文件仍是唯一被写入的文件）。独立复跑三件套并逐条实读修复点，不采信开发自述的「已验证」。

**验证记录（本次实际执行）**
- `npm run typecheck` → exit 0，无诊断。
- `npm test` → exit 0；`^PASS` 计数 **291**（上一轮 286 ＋ 本轮新增 5 例：`resolveCloseIntent` ×3 ＋ `closeTabConfirmMessage` ×1 ＋ `clearShouldNotifyMain` ×1），`^FAIL` **0**，23 个套件全部执行，末行「✓ 全部测试通过」。
- `npm run build` → 成功，`✓ 106 modules transformed`（比上一轮多 1 个模块＝新增 `src/lib/pane-close.ts`），renderer 单 chunk 1,129.84 kB（＋1.31 kB，与新增一致）。

#### 逐条结论

**#87（P1）→ 已解决。**
- 判定入口已收敛为纯函数：`src/lib/hotkey-guards.ts:112-120` `resolveCloseIntent(tabKind, paneCount, guards)` —— `dialogOpen || overlayOpen || editableTarget` 三者任一为真即返回 `'ignore'`，且在 `'ignore'` 之前**不做任何关闭动作**。
- App 冒泡层确实改走该入口：`src/App.tsx:185-208`（`if (intent === 'ignore') return` 在 `e.preventDefault()` **之前**，:199-200），`'close-tab'` 才 `closeActive()`（:201-204），其余走 `requestClosePaneOrTab(at.id)`（:206）。旧的无条件 `closeActive()` 已不存在（`grep closeActive src/App.tsx` 仅剩三处：:29 解构、:202 的 `'close-tab'` 分支内使用、:242 依赖数组；⌘W 主路径 :185-208 已不再直接调用）。
- 确认链路唯一化：`src/lib/pane-close.ts:16-31` 是「最后 pane→确认后 closeTab；多 pane→直接 closePane」的单一实现；`src/components/TerminalView.tsx:288-294` 的 `closePaneRequested` 现在只是 `void requestClosePaneOrTab(tab.id, paneId)`，不再自带一份确认逻辑（该文件内 `askConfirm` 仅剩广播开关一处，:245）。因此捕获层（TerminalView）与冒泡层（App）共用同一确认，符合复审建议「把关闭动作统一到一个 pane-aware 入口」。
- 任务卡点名的两个场景逐一推演（依据上述实读代码，非推测）：
  1. **「确认框开着时再按 ⌘W」**：`hasOpenDialog()` 为真 → `resolveCloseIntent` 返回 `'ignore'` → App 直接 return，`closeTab`/`closePane` 均不触发；TerminalView 侧同一事件因 `paneHotkeyBlocked` 首判 `dialogOpen`（`hotkey-guards.ts:75`）也已放行且不处理。**绕过路径封死**，本轮的确认不再可被二次按键跳过。
  2. **「焦点在侧边栏／页签栏／任意按钮时按 ⌘W」**：`inField` 为假、无浮层 → 终端页签（ssh/telnet/rlogin/local）返回 `'confirm-close-tab'`（单 pane）或 `'close-pane'`（多 pane）→ 均经 `requestClosePaneOrTab`，单 pane 必然弹确认。**旧「静默销毁整个页签」行为已消失。**
- `requestClosePaneOrTab` 在 App 作用域可用性：它是操作 store 的普通 async 函数（`pane-close.ts:17` 用 `useTabStore.getState()`，非 hook）→ 任意模块可调，App 内调用合法；`paneId` 缺省回落 `t.focusedPaneId`（:19）与 TerminalView 传参语义一致。
- 回归用例已补且非 happy path：`tests/hotkey-guards.test.cjs:113-132`（dialog／overlay／inField 三种在场都 `'ignore'`）、:134-141（ssh/local 单 pane 确认、多 pane 关 pane、telnet 0 pane 兜底）、:143-147（SFTP 维持直关，显式锁定该取舍）。

**#88（P2）→ 已解决。**
- 新增纯函数 `src/lib/queue-persist.ts:123-130` `clearShouldNotifyMain(status, isRestoredGhost) = !isRestoredGhost && removalNeedsCancel(status)`，与 × 按钮共用 `removalNeedsCancel`（:119-121）；`src/components/TransferQueue.tsx:253-266` 的 `clearRestored` 改为「先 `api.cancelTransfer(t.id)` 再 `remove(t.id)`」，仅对 `restoredIdsRef.current.has(t.id)` 的纯重启幽灵项跳过（主进程确无任务，跳过正确；`error && canResume` 条目亦不通知，与「主进程已结束」语义一致）。
- 用例：`tests/transfer-enhance.test.cjs:585-595`，覆盖真暂停/排队→需通知、重启幽灵→跳过、error/done→不通知 三类，实测 PASS。

**#89（P3）→ 已解决，但修复声明的位置与措辞需更正。**
- 实际修复点：`src/lib/hotkey-guards.ts:126-130` `closeTabConfirmMessage(kind)`（local＝「关闭本机会话将终止该终端」，其余＝「关闭页签将断开该远程会话」），由 `pane-close.ts:23` 使用；用例 `tests/hotkey-guards.test.cjs:149-158`（含 `assert.doesNotMatch(/远程/)`）。
- **声明勘误**：任务卡写的「`TerminalView.tsx:369`」实际是 `hostLabel`（状态栏主机名，:367-369），不是文案修复点；且文案**未**按要求把 `username@host` 写进确认消息（:129 仍是泛指「该远程会话」）。功能层面（本机/远程不再混称）已闭环；「把 username@host 写进文案」属体验增强、不计入 open 项（本小节原先写的「并入 #90③」作废——#90 只有 ①② 两项）。

#### 本轮取舍与未引入新问题的核查
- **「非终端页签（SFTP）维持直关、不新增确认」**：`resolveCloseIntent` 显式 `tabKind === 'sftp' → 'close-tab'`，`closeActive()` 后再 `blur()`（`App.tsx:201-204`），与 v1.0.5 行为逐字一致，且有用例锁定 → 作为取舍**可接受**（§2.3 只约束终端 pane）。但由此暴露一条既存缺口，见 #91。
- **对既有闭环无劣化**：`paneHotkeyAction/paneHotkeyBlocked/visibleOverlayOpen` 三个函数体未被改动（`hotkey-guards.ts:34-87` 与上一轮一致），新增内容只在 :89 之后；`TerminalView.tsx:329-363` 的捕获层守卫顺序与 `if (hidden) return`（:330）保持；`Ctrl+W/D/[` 归还 xterm 的结论仍成立（`PaneTerminal.tsx:430-457` 未动）。
- **⌘W 语义变化的副作用（判定为改善，非缺陷）**：多 pane 终端页签在焦点不在终端时，行为从「关整个页签」改为「只关聚焦 pane」；弹窗/⌘K 面板在场时从「关背后的 pane／页签」改为「什么都不关」。二者都与 §2.3 更一致。
- **一处健壮性备注（P3，记 #92）**：`resolveCloseIntent` 用「`=== 'sftp'` 黑名单」区分终端类页签。未来若新增非终端 kind（如数据库/日志面板），会落到终端分支——当前不构成缺陷（`pane-close.ts:21` 对 `t.panes` 为空即走 closeTab 确认，行为仍正确），但建议在 `CloseIntent` 注释外再补一条「新增 kind 时必须同步该判定」。

#### 二次复审新发现

| # | 严重级 | 文件:行号 | 问题与证据 | 建议 |
|---|---|---|---|---|
| 91 | P2（既存，非本轮引入；因 #87 的 SFTP 直关取舍而变得可达面更大） | `src/components/SftpView.tsx:2043`；`src/components/TransferQueue.tsx:130-142`、`:171-199`、`:202-204` | **`<TransferQueue />` 只在 SftpView 内渲染，而它承载三个全局副作用**：队列去抖落盘（:130-142 `useTransferStore.subscribe` → `transferQueueSave`）、传输完成系统通知（:171-199，`metaRef` 是**每实例**私有）、限速值同步主进程（:202-204）。后果：① 打开 N 个 SFTP 页签 → 同一次传输完成会发 **N 条**系统通知、队列文件被 **N** 个 debounce 定时器重复写；② 关闭全部 SFTP 页签后（#87 的 `'close-tab'` 路径对此**不确认**）主进程传输仍在继续，但渲染进程既无队列 UI 也无落盘订阅 → 用户失去暂停/取消/续传的一切句柄，只能退出应用。`grep cancelTransfer src/components/SftpView.tsx` 无命中，即卸载不取消在途任务，可佐证「任务继续跑但句柄消失」。 | 把 `TransferQueue` 提升为 `App.tsx` 层单例渲染（顺带解决 `SftpView.tsx:2043` 的多实例问题）；并在 `useTransferStore` 存在 `running/queued` 条目时，对关闭最后一个 SFTP 页签给一次轻确认（与 #87 同款判定即可）。建议 v1.1.1 修；不修则需在发布说明标注该限制。 |
| 92 | P3 | `src/lib/hotkey-guards.ts:118` | `resolveCloseIntent` 的 kind 判定为黑名单式（只认 `sftp` 为非终端）。当前无缺陷，但新增 TabKind 时语义会静默漂移到终端确认分支。 | 改为显式白名单（`ssh/telnet/rlogin/local` → 终端）或加编译期 `Record<TabKind, ...>`，并在注释中标注需同步。 |

#### 最终结论

| 维度 | 计数（open，二次复审后） |
|---|---|
| **P0** | **0** |
| **P1** | **0 条 open**（#53/#54/#55/#56 于修复轮闭环；#87 本轮闭环。累计登记 5 条，全部关闭） |
| P2 | **9 条 open**（#60/#61/#62/#63/#64/#65/#66/#67(存疑)/#91）；本轮验收的 #57/#58/#59/#88 均已闭环，不再计入 open |
| P3 | **21 条 open**（#68–#86 余量 ＋ #90 的 ①② ＋ #92；#89 已闭环，其「把 username@host 写进文案」属增强项，随 #89 一并关闭） |

**发布 GO：解除。** 三条残留（#87/#88/#89）全部闭环，P0/P1 清零，`typecheck / test(23 套件·291 例·0 失败) / build` 三件套独立复跑全绿；§2.3 的「关闭最后 pane 必须确认」在捕获层与冒泡层两条路由上都已闭合，且有用例锁死二次 ⌘W 绕过。

**进入测试阶段的放行条件（不影响 GO，属验证清单）**：① 真机跑一遍「确认框开着时连按两次 ⌘W」与「焦点在侧边栏按 ⌘W」（本轮只做了代码级推演，`tests/` 仍无组件层覆盖，见 #84）；② #67 拖出到 Finder 的真机验证；③ 建议把 #91 排在 v1.1.1 首位（多 SFTP 页签重复通知是用户可感知缺陷，触发成本低）。

## v1.1.1 修复审查（2026-11-16，同 IP 多账号主机指纹）

范围：known-hosts 身份键改造（新增 host-identity.ts 纯判定 + known-hosts 存储 + ssh-pool verifyHost + IPC/设置列表 + CLI 兜底）。

- 正确性：判定矩阵 12 项单测覆盖（精确匹配 accept、同身份同类型异指纹 reject、同身份新类型 store、无记录 TOFU store、旧版记录一致 upgrade / 同类型不一致 reject / 新类型 store、不同账号互不参与、空用户名归旧版、端口区分）；存储层 10 项单测覆盖（双账号落盘、同类型更新不追加、跨类型追加、旧记录升级/去重、按账号/旧记录/密钥类型删除、原子写）。
- 安全：指纹不一致绝不自动覆盖；旧版记录不一致同样拒绝，需用户显式删除（无静默接受）；新身份/新密钥类型走与首次连接相同的 TOFU 信任级别；known_hosts 不含凭证；known_hosts_remove 新增参数在主进程做类型校验。
- 兼容：旧 JSON 无 username 字段可正常读取；旧记录在首次指纹一致时自动补账号，其余账号此后再无冲突；验证连接 testConnection 的指纹展示改为按账号查找。
- CLI 兜底：ssh/system 与 sftp-cli 均增加 HostKeyAlias=<user>@<host>，使 OpenSSH known_hosts 也按账号区分，accept-new 自动补记录。
- UI：设置→安全 显示「账号 xxx」/「旧版通用记录」，删除按 host+port+username+keyType 精确匹配；文案说明同 IP 多账号互不影响。截图已登记。
- 结论：通过。残余风险：若旧版记录属于账号 A，而用户在升级后先以账号 B 连接且密钥不同，会命中一次拒绝；改进后的错误文案指导删除该旧记录（一次性），之后两账号各自独立。

## v1.1.2 修复审查（2026-11-17，SFTP 多选）

- 根因：行 `mousedown` 无条件将选择重置为单项，随后 `click` 的 ⌘/Shift 分支在单项集合上运算 → 追加变清空/连选退化；详情视图 VirtualList 未接空白鼠标事件（框选与空白清空失效），网格视图框选被显式禁用。
- 修复：mousedown 仅在无修饰键且目标未选中时落单选；⌘/Shift 交给 click；补空白 mousedown（清除 + 框选起点）到两种视图；框选按视图几何映射（详情 28px 行高、网格 96+8 列距/112 行高/12·8 内边距）；⌘A 与 Shift 连选改用 `visibleEntries`（隐藏点文件不再被误选，修复原先 `sortedEntries` 漏过滤）；新增 Esc、↑/↓/Home/End、Shift 扩展与滚入可视区；行点击同时聚焦面板；面包屑显示「已选 N 项」。
- 安全/兼容：无 IPC 变更；仅前端选择状态；拖拽转移集合在阈值处锁定（沿用既有逻辑），多选后拖拽/下载/删除作用于全部选中项。
- 自动化：组件级 12 条断言（含缺陷回归与网格框选）+ Z0；26 个单测套件全绿；typecheck/build 通过；截图登记。
- 结论：通过。残余：框选几何依赖 GRID 常量，若改网格尺寸需同步（已在代码注释标注）。

## v1.2.0 功能审查（2026-11-17，压缩/解压 + 本地 chmod + 传输单例）

- 归档服务：本地 execFile 参数数组（zip/tar，cwd=源目录，无 shell）；远端命令经 shellQuote，条目名在主进程与 service 双重校验（拒绝 `/`、`\`、`..`、NUL）；路径必须绝对；超时 5 分钟；远端缺少命令时给出可读错误。
- 权限：本地走 fs.chmodSync（新增 IPC local_chmod，参数校验 0–0o7777），远端复用 sftp_chmod；多选逐项应用并汇总失败。
- #91：把去抖落盘、启动恢复、完成通知、限速同步从 TransferQueue 组件移到 App 级 `useTransferGlobals`；恢复条目标识移入 transfer-store（restoredIds），多实例共享同一来源，关闭页签不再丢失副作用。
- 测试：归档单测 6 条真实文件往返；组件断言 8 条（菜单项、IPC 参数、通知去重）；27 套件全绿；截图登记。
- 结论：通过。残余：远端 zip 依赖目标机安装；压缩全程无进度条（大目录仅 toast 提示），登记 v1.2.x 跟进。

## v1.2.1 修复审查（2026-11-17，⌘C 选择归属）

- 根因：⌘C 仅按 focusedPanelId 取面板；选中项在另一面板或未聚焦时被忽略，提示「请先选中」。
- 修复：焦点面板有选择 → 用它；否则回退到另一面板的选中项；两者都无才提示。未聚焦时也按选择回退（不影响 Delete/粘贴等仍以焦点面板为目标的语义）。
- 验证：ft-sftp-copy 6 条断言覆盖报告场景与焦点切换；全场景 98 条断言 + 27 单测套件零回归。无视觉变化，未新增截图。
- 结论：通过。

## v1.3.0 功能审查（2026-11-17，全局传输中心 + 书签管理）

- 全局队列：`TransferQueue` 从 SftpView 移到 App `.content` 底部（`.main-area` 之后），布局 flex 列天然让出空间；队列只有一份实例，配合 v1.2.0 的 `useTransferGlobals` 不再有重复副作用；空队列返回 null，不占空间；折叠状态保留。
- 书签：追加 `ui-store.rename/move`（纯函数 `src/lib/bookmarks.ts`，不可变、越界原样返回、名称 80 字符截断）；UI 行内 ↑/↓/✎/× 均 stopPropagation 防误跳转；收藏流程改为「先命名再入库」，修复此前提示名称被忽略的问题。
- 测试：bookmarks 单测 9 条；组件场景 11 个 105 条断言；ft-queue 在全局渲染下回归通过（移除 harness 旧的内嵌实例）。
- 结论：通过。残余：书签拖拽排序未实现（当前 ↑/↓ 按钮）；队列在小窗口下固定 184px，可折叠。

## v1.4.0 重做审查（2026-11-17，属性与权限 + 视觉优化）

- 属性与权限：新组件 FileInfoDialog 替换旧 showProperties/八进制 prompt；权限位运算 0o7777 掩码；八进制输入 3–4 位校验；多选按选择集合逐项应用并汇总失败；递归仅在含目录时出现，本地 fs 遍历不跟随符号链接，远端 chmod -R 经 shellQuote + 主进程校验（绝对路径/八进制范围）；目录大小本地异步遍历、远端 du -sk（120s 超时，解析失败给出可读错误）。
- 安全：新增 IPC 全部进 preload 白名单 + ipc.ts + 主进程参数校验；无 shell 拼接（本地 execFile，远端 shellQuote）。
- 视觉：.btn.danger 改令牌 + Nord 覆盖；11px 元信息提升 12px 与 --text-2（#66/#70 闭环）。
- 测试：组件 15 条断言（rwx/八进制/多选/递归/本地/目录大小）；全场景 120 条 + 28 套件零回归；截图登记。
- 结论：通过。残余：属主/属组仅显示 uid/gid（未做名称解析）；权限校验非原子（部分失败会逐项提示）。

## v1.4.1 修复审查（2026-11-17，预览缓存）

- 根因：#63 远端预览先下载到临时文件再按临时文件 mtime 生成键 → 永不命中且持续写 PNG；#64 QuickLook 键为 host+path（无 mtime/size）→ 永远复用旧副本。
- 修复：统一以「host+port+path+mtime+size」为键；预览命中直接返回，未命中下载→sips→写固定键；QuickLook 下载 `.part` 后原子 rename；新增 pruneThumbCache（512MB 上限，仅删 32 位 hex 的 png/fail/src 产物，按 mtime 最旧优先），在缩略图/预览生成后节流清理（1h）。
- 安全：缓存文件名仍受 isThumbKey 白名单约束；清理正则限定本服务产物；无路径拼接外部输入。
- 测试：thumb-cache 4 条单测（键稳定性、上限清理、非缓存文件不删）；全场景抽样回归零失败。
- 结论：通过。残余：清理按 1 小时节流，极端写入场景瞬时超限；远端 stat 使首次预览多一次 RTT（换取正确命中）。

## v1.5.0 优化审查（2026-11-17，传输与打开）

- 打开：双击文件改为打开（对齐 Transmit）；远端打开下载复用全局队列并携带 taskId（暂停/恢复走既有闸门）；IPC 校验 taskId 长度 ≤64；完成后 toast 说明自动同步。
- 传输：批量冲突预检后只询问一次（>1 冲突时选择应用到全部），重命名使用 uniqueCopyName 并维护目标名集合避免自撞；单冲突维持原交互。
- 时间戳：sftpDownload 新增 preserveMtime 参数并透传到 downloadFile（写完成后 utimesSync）；渲染端上/下载、续传、跨服务器复制、文件夹同步均按设置传递；open 固定 true。
- 工具栏：面板级「上传/下载 (N)」按选择数显示，未选中禁用。
- 测试：组件 14 条新断言（open/batch/工具栏/时间戳参数），全场景 134 条 + 29 套件零回归；截图登记。
- 结论：通过。残余：文件夹下载仅保留文件 mtime（目录 mtime 未处理）；粘贴冲突仍逐项询问。

## v1.6.0 优化审查（2026-11-17，粘贴/目录时间戳/归档/大文件）

- 粘贴：同侧复制复用「冲突预检 + 一次询问」策略（单冲突仍单独询问），重命名维护目标名集合避免自撞；剪贴板中的符号链接保持跳过。
- 目录 mtime：walkRemoteTree 收集目录 mtime（readdir attrs/stat 回退），全部文件写完后统一 utimesSync（含根目录），避免写文件改变父目录时间。
- 归档：TransferItem.direction 新增 'archive'；队列新增归档图标/文案/状态，归档不可暂停/续传（UI 隐藏按钮，persist 排除）；压缩/解压失败行保留 8s 供查看。
- 打开：>100MB 先 askConfirm；确认后仍走队列式下载。
- 测试：组件 16 场景 144 断言（新增 P/L/A3b），29 套件零回归；截图登记。
- 结论：通过。残余：归档只有「处理中」不定进度（远端 tar 无进度输出）；粘贴冲突批量仅覆盖同侧复制，跨连接粘贴仍逐项。

## v1.7.0 优化审查（2026-11-17，粘贴/搜索/跳板）

- 冲突预检：抽出 resolveTargetConflicts（单冲突单独问 / 多冲突一次问、重命名去重），传输、同侧粘贴、跨连接粘贴三处统一；跨连接粘贴此前无冲突检查，修复静默覆盖。
- 搜索虚拟化：RemoteSearchResults 使用 VirtualList（行高 28），仅渲染可视行；跳转/下载回调不变；5000 条断言验证 DOM 行数 <80。
- ProxyJump：forwardOut 15s 超时并在超时/失败时 end 跳板；client error/connect 抛错路径补 endJumpClient；PoolEntry 记录 jumpServerId，新增 invalidateJumpEntries 并在编辑服务器后调用（新 IPC 白名单 + 参数校验）。
- 测试：17 场景 147 断言 + 29 套件零回归；截图登记。
- 结论：通过。残余：跳板失效按「编辑保存」触发（不经 UI 直接改配置不会失效）；超时值固定 15s 未可配。

## v1.7.1 修复审查（2026-11-18，通道中断重试）

- 根因：ssh2 在 SFTP 通道被销毁后返回 `reply was never sent`，未列入瞬时错误正则；目录级操作（遍历/ensureRemoteDirs/列表/属性）也不在单文件重试范围内，导致跨服粘贴文件夹直接失败。
- 修复：扩展 TRANSFER_TRANSIENT_RE；新增 isChannelLostError + withChannelRetry（失效 SFTP 缓存、退避 300ms、整体重试一次），接入 sftpDownload/sftpUpload/sftpList/sftpStatCmd/sftpExistsCmd/sftpCopy；错误文案友好化。
- 安全：重试不改变任何路径/命令校验；取消语义（TRANSFER_CANCELLED）不重试；重试仅一次（整体）+ 单文件既有 3 次。
- 测试：transfer 套件新增 3 个错误样本；9 个组件场景抽样回归通过；typecheck/build 绿。
- 结论：通过。残余：真实断链场景需目标环境验证；重试仍失败时需用户手动重连。

## v1.7.2 完善审查（2026-11-18，传输容错与诊断）

- 容错：目录下载/上传的 mapLimit 内改为逐文件 try/catch（取消仍立即抛出），失败收集后统一汇总（前 3 个文件+原因），不再因单个权限/占用错误中断全部；成功率写入错误文案。
- 诊断：失败原因写入日志（sftpDownload/sftpUpload failed + server/path）与队列持久化（message ≤300）；队列错误行第二行显示红色原因；title 保留完整信息。
- 续传：resumeOne 创建新任务行后立即移除旧行，避免重启后同路径两条任务；新行补齐 preserveMtime。
- 测试：29 套件 + 5 场景抽样回归；真实只读文件/断链场景需目标环境验证。
- 结论：通过。残余：失败汇总文案截断前 3 项；部分失败后仍以「错误」状态收尾（需用户续传补齐）。

## v1.7.3 修复审查（2026-11-18，上传收尾挂起）

- 根因：uploadFile 在 `rs.end` 后等待 `ws.end` 回调与 `sftp.utimes` 回调（保留时间），ssh2 在通道损坏时可能永不回调且无超时 → 任务停在 100%/0 B/s。
- 修复：新增 withTimeout（写流收尾 15s、utimes 3s 尽力而为）与 startIdleWatchdog（60s 无进展中止，上传/下载各一份）；所有 settle/fail 路径停止看门狗；失败原因可续传。
- 风险：utimes 超时后不设置远端 mtime（可接受）；60s 阈值对极慢链路（<~300B/s）可能误判——当前默认阈值保守，后续可做成设置。
- 测试：29 套件 + 3 场景回归；真实断链/停滞需目标环境验证。
- 结论：通过。

## v1.7.4 完善审查（2026-11-18，上传诊断与串行补传）

- 日志：补上上传 native catch 的 `sftpUpload failed`（此前遗漏），包含 host/目标路径/完整错误。
- 串行补传：目录上传收集失败后，对 isChannelLostError 的条目在失效连接、400ms 退避后**逐文件串行**重试一次（避免并发再次触发服务器限流/断链）；成功后从失败清单移除，仍失败则汇总。
- 持久化：失败原因写队列（≤300），恢复读回并回退文案；新增两条单测。
- 风险：串行补传可能使失败任务耗时增加（仅通道中断时触发）；日志含远端路径（本机文件，无凭据）。
- 测试：29 套件全绿；typecheck/build 绿；真实弱网/弱服务器场景需目标环境验证。
- 结论：通过。

## v1.7.5 修复审查（2026-11-18，收尾超时）

- 现象：10 文件上传 7 成功，3 个报「上传收尾超时（15s）」，实际进度已 100%。
- 修复：ws.end 超时后以 5s 超时 stat 远端大小；等于本地大小 → 视为成功（日志留痕）；否则抛出。将「上传收尾超时/上传停滞/下载停滞」加入 TRANSFER_TRANSIENT_RE 与 CHANNEL_LOST_RE，使单文件重试与串行补传生效。
- 风险：大小一致不代表内容一致（极端情况下服务器收到的是部分内容但 size 相同——SFTP 按序写入，size 等同字节数，风险低）；stat 也超时则不视为成功，走重试。
- 测试：29 套件（瞬时错误样本扩充）+ 3 场景回归全绿。结论：通过。

## v1.8.0 重构审查（2026-11-18，上传管线）

- 根因复核：ssh2 WriteStream 的 _write 在收到 SFTP write ack 前不回调 → finish 依赖全部 ack；服务器不回 ack 时 end 回调永不触发。原进度按喂入字节计数，导致“100% 卡住/收尾超时”。
- 新实现：显式 open/write/close；128KB×4 窗口；每批 Promise.all + 30s 超时；进度 = 已确认字节；续传从远端 size 开始；close 20s 超时；关闭后 stat 校验；远端完整直接跳过；utimes 3s 尽力而为；取消/暂停/限速仍在批次边界生效。
- 失败语义：写超时/校验失败/写入不完整 → 瞬时错误（withStreamRetry 3 次 + 串行补传）；TRANSFER_CANCELLED 不重试。
- 测试：新增 upload-pipeline 7 条（mock sftp）；30 套件全绿；场景回归零失败。
- 风险：窗口 4×128KB 对小文件为一两批；对高延迟链路吞吐取决于 RTT（4 并发请求）；后续可按文件大小自适应窗口。
- 结论：通过。

## v1.8.1 修复审查（2026-11-18，服务器禁用端口转发）

- 证据：`~/.shelflux/com.shelflux.tunnel.8b41e6a1….err` 反复出现 `channel open failed: administratively prohibited`；同时本机直接 TCP 探测为 No route to host（受 macOS 本地网络策略限制），确认失败路径为「直连被限制 → ssh -L 被服务器禁用」。
- 修复：新增 launchd 原始 TCP 中继（python3 脚本，仅监听 127.0.0.1，固定目标），在直连失败时优先于 ssh -L；SSH 隧道保留兜底；退出清理；3 分钟缓存 + 存活探测；python3 缺失时自动退回旧路径。
- 安全：中继只转发到该服务器配置的 host:port，不暴露外网；脚本写入 ~/.shelflux 并 0700；launchd label 按服务器 id。
- 验证：本机实测经中继取得目标 SSH 横幅；30 套件 + 关键场景回归通过。
- 结论：通过。残余：python3 依赖（macOS 自带 CLT）；launchd 中继不处理代理配置（有代理时仍走 connectViaProxy）。

## v1.9.0 优化审查（2026-11-19，故障诊断）

- 新增 diagnostics 服务：网络探测 + 日志尾部（80 行）+ 最近 15 分钟隧道/中继 stderr（最多 3 个），统一文本；IPC 参数校验（host 长度、端口范围），白名单同步。
- 浮层：重新连接/复制诊断/打开日志；复制成功 toast；诊断内容可能含远端路径（本机复制，不含凭据）。
- 错误文案：ECONNRESET 可执行；Host denied/verification failed 归入主机指纹分支。
- 队列：失败行复制错误按钮（aria-label 可测）。
- 测试：errors 4 条单测；ft-conn-error 6 条、ft-error-copy 3 条组件断言；全 19 场景 166 断言 + 31 套件零回归。
- 结论：通过。残余：诊断内容较长（日志 80 行），后续可加「上传到工单」入口。

## v1.9.1 修复审查（2026-11-19，SFTP 目录错误态）

- PanelState 增加 error；loadDir 失败写入 error 并清除（成功时置 null），重试/导航期间 loading 优先展示。
- FileListSection 在「无条目 + error + 非 loading」时渲染错误块：可执行文案（friendlyNetError）、重试、远端侧复制诊断（app_diagnostics）、打开日志。
- 移除原 toast 双提示，避免信息一闪而过；本地面板同样受益。
- 测试：ft-panel-error 6 条断言（失败→诊断→重试恢复）；关键场景回归零失败。
- 结论：通过。残余：错误态仅在 entries 为空时显示（已有内容但刷新失败仍静默，可后续加横幅）。

## v1.10.0 优化审查（2026-11-19，列表与诊断）

- 批量重命名：改用 VirtualList（行高 32，容器 flex 列）；冲突/错误行样式保留；断言 800 项目标 DOM < 60 行。
- 刷新失败横幅：PanelState.error 在「有内容 + 非 loading」时渲染，重试/诊断入口；修正所有成功分支清除 error（含签名相同的早退分支）。
- 关于页：复制最近日志（read_recent_logs，50–2000 行钳制）与打开日志目录；白名单同步。
- 测试：+12 组件断言（R/S/B），23 场景 193 断言 + 31 套件零回归。
- 结论：通过。残余：同步执行列表仍为全量渲染（可变行高，本轮未动）。

## v1.10.1 修复审查（2026-11-19，上传误报）

- 根因：数据全部写入后，SSH 对写入/关闭的确认丢失，上传管线报错；文件实际已完整。
- 修复：verifyRemoteUpload（先当前连接 stat 4s，失败再失效连接重建 6s）；单文件在 withStreamRetry 失败后核对；目录上传在 mapLimit 结束后统一核对（当前并发已结束，重建不影响在途流），成功者不计失败；串行补传失败时也核对。
- 安全：仅当期望大小 > 0 且远端 size 严格相等才判成功；不比对内容（SFTP 顺序写，size 一致即字节数一致）。
- 测试：upload-verify 4 条（含失败反例），32 套件全绿；场景回归零失败。
- 结论：通过。残余：极端情况下服务器写入相同大小但内容损坏的概率极低（无校验和比对）。

## v1.10.2 优化审查（2026-11-19，队列与同步执行）

- 去重：mergeRestoredQueue 以 direction/sourcePath/destPath/serverId 为签名，重复保留 transferred 更大者；先移除旧索引再 push 保持 seen 索引正确；不同路径/服务器不合并（单测覆盖）。
- 显示：total=0 时显示「已传输 / —」；多服务器时行首 [alias||host]（--text-2），布局为 flex 行 + 单行省略。
- 同步执行：>400 项时保留全部非 done/cancelled 项 + 最近 done，并显示截断说明；失败展开逻辑不变。
- 测试：2 条去重单测 + 3 条组件断言（Q1–Q3），关键场景回归零失败。
- 结论：通过。残余：vm 同步列表仍非真正虚拟滚动（固定上限截断）。

---

## v1.11.0 重构审查（2026-11-27，SFTP 管线与终端高亮）

### 范围

- `electron/services/sftp.ts`：上传、下载、远端复制、CLI 降级、目录遍历、续传与并发。
- `src/components/SftpView.tsx`：传输队列、冲突策略、拖拽、隐藏文件开关、路径锁调用。
- `src/components/PaneTerminal.tsx`、`src/lib/highlight-rules.ts`、`HighlightRulesEditor.tsx`：
  高亮编译/匹配、增量扫描、主题色映射、规则编辑器。
- `tests/upload-pipeline`、`download-pipeline`、`copy-remote`、`upload-verify`、`highlight-rules`、
  `settings-merge` 及相关回归套件。

### 发现

1. **P1 原实现直接写目标路径**：上传/下载失败会留下半文件；同名旧文件可能已被截断。
   已改为同目录隐藏暂存 → 校验 size → 原子 rename/提交；失败清理或保留暂存供续传。
2. **P1 续传只看远端 size**：远端文件在两次传输之间被替换为同样大小但不同内容时，会拼接坏文件。
   已在续传前同时核对 mtime 与首尾字节，不一致丢弃暂存从头传。
3. **P1 进度按本地喂入字节计算**：服务器未确认时显示 100%，随后卡死或误报完成。
   已改为服务器确认字节；写入窗口 128KB×4、单批 30s 超时、60s 无进展看门狗。
4. **P1 远端复制非原子**：覆盖目标时先截断再写，失败即丢旧文件。已改为暂存 + 校验 + 原子提交，
   源/目标相同直接拒绝，符号链接不跟随。
5. **P2 暂存文件泄漏到列表/同步**：用户会看到 `.shelflux-part`。已在列表、遍历、搜索、同步中统一过滤。
6. **P2 警告行被错误规则抢色**：`warn: ... error ...` 因“错误规则在前”显示成红色。
   已把默认顺序调整为警告 → 错误 → 成功，并在编辑器中提供上移/下移调整优先级。
7. **P2 高亮设置被裁切**：原 640×500 弹窗中第三条规则和“添加规则”落在折页以下，
   且规则无法调序。已改为 700×620、压缩行内控件、增加上移/下移。
8. **P2 亮色主题前景过浅**：高亮直接使用暗色前景会不可读。已改为语义色按主题映射，
   亮暗各有一套前景/背景，13 条单测覆盖六色两主题。

### 结论

通过。自动化 35 套件 310 断言全绿，typecheck/build 通过；截图覆盖 SFTP 三档窗口与亮暗主题。
残余风险：无真实远主机，弱网、服务端 SFTP 实现差异、权限拒绝需目标环境补测；
触发器脚本、键映射、快速连接、定时同步未覆盖，已在设计矩阵中登记。

## v1.11.1 审查（2026-11-28，SFTP「打开方式」）

### 范围

- `electron/services/system.ts`：macOS `NSWorkspace.URLsForApplicationsToOpenURL` 关联应用、图标、默认应用、
  选择器目录与单次调用；Windows 常见编辑器/查看器回退。
- `electron/main.ts`、`src/lib/ipc.ts`、`src/types/index.ts`：`get_open_with_apps` 通道与类型。
- `src/lib/open-with-cache.ts`（新增）：扩展名键归一化、列表缓存、并发去重、代次校验、订阅刷新。
- `src/components/SftpView.tsx`：菜单构建、冷缓存加载态、空结果提示、记住/清除默认、双击走默认。
- `src/components/ContextMenuHost.tsx`、`src/stores/context-menu-store.ts`、`src/styles/global.css`：
  图标行、勾选与提示列、子菜单限高/滚动/翻转、最小宽度。
- `src/lib/path.ts`、`src/stores/settings-store.ts`、`src/lib/settings-merge.ts`：`normalizeExtKey` 与配置迁移。

### 发现

1. **P1 默认应用键不一致**：写入用 `extname` 得到的 `js`，查询用 `.js`，导致「记住默认」形同虚设。
   已统一 `normalizeExtKey`，旧配置读取时迁移，并补回归单测。
2. **P2 失效缓存会被迟到结果回填**：`invalidate` 只删 `cache`，在途请求完成后又把旧列表写回。
   已增加代次号，代次变化的响应直接丢弃；同时清理对应 `inflight` 引用。
3. **P2 冷缓存无提示**：应用列表未就绪时子菜单只剩两个动作，用户以为功能缺失。
   已增加「正在查找应用…」占位，并保证错误/空结果也有可执行出路。
4. **P2 空结果无出路**：系统未登记关联应用时子菜单为空。已显示「没有可用的关联应用」并指向「其他程序…」。
5. **P2 选择器连弹两次**：取消后再次触发对话框。已改为单次调用，取消即结束。
6. **P3 子菜单越界**：窄窗口右侧溢出、长列表超出屏幕。已实现左右翻转 + 上下位移 + 最大高度滚动，
   最小宽度 232px 以避免 `Visual Studio Code` 之类名称截断。

### 结论

通过。typecheck 与全量测试通过；`ft-open-with` 14 条断言全绿，`ft-sftp-archive`、`ft-sftp-select`、
`ft-open-large` 回归零失败。残余风险：真实 macOS 关联列表与 Windows 回退需目标机复核；
自动化使用 mock 通道。

## v1.11.2 审查（2026-11-30，SFTP 同侧拖拽移动）

### 范围

- `src/lib/move-plan.ts`（新增）：移动计划、多选、父子去重、自身/子目录/原目录拦截、跨平台路径比较。
- `electron/services/local-fs.ts`：本地移动，同盘 `rename`，跨盘复制后删除。
- `electron/services/sftp.ts`：远端优先 `rename`，失败回退复制再删除；删除源成功后才报告完成。
- `electron/main.ts`、`src/lib/ipc.ts`、`src/types/index.ts`：`local_move` / `sftp_move` 通道与 `move` 方向。
- `src/components/SftpView.tsx`：同侧拖放命中、目标高亮、ghost 反馈、冲突策略、移动队列。
- `src/stores/toast-store.ts`、`src/components/ToastStack.tsx`、`src/styles/global.css`：提示上限与不拦截指针。
- `tests/move-plan.test.cjs`、`tests/toast-store.test.cjs`、`tests/shots/harness.tsx`：计划器/提示单测与截图夹具。

### 发现

1. **P1 连发 Toast 拦截拖放**：提示层 `pointer-events` 默认可点，连续移动后鼠标落点被提示吃掉，
   拖放无响应。已改为提示容器 `pointer-events: none`，最多保留 4 条，并加 `aria-live`。
2. **P1 非法目标会破坏路径**：拖到自身或子目录若直接拼接会产生 `/a/b/b` 或目录环。
   已由 `planMove` 统一拦截，ghost 在悬停阶段即变红说明原因，松手不执行。
3. **P2 远端复制回退提前报成功**：复制完成但删除源失败时，界面会显示移动成功而两份文件并存。
   已改为删除源成功后才标记完成；失败文案说明「已复制，但删除源失败」并提示手动处理。
4. **P2 同名目录存在合并风险**：目标已有同名文件夹时覆盖会混入旧内容。已一律拒绝目录覆盖/合并，
   仅对普通文件提供跳过/重命名/覆盖。
5. **P2 截图证据失真**：夹具按完整 hash 匹配本地列表，`-sand` 后缀导致列表为空，
   完成/冲突截图与真实行为不符。已改为前缀匹配，并在完成态同步移除已移动项后重拍。
6. **P3 移动后多余远端列目录**：完成后对目标目录发起一次 list，但面板仍停留在父目录，结果被丢弃。
   已移除该请求，减少一次远端往返。

### 结论

通过。`move-plan` 14 项、`toast-store` 4 项、全量 37 套件全绿；typecheck/build 通过；
`#ft-sftp-move` M1–M10 + Z0 在 1280×800 与 1024×768 全部通过；24 张截图覆盖三档窗口与亮暗主题。
残余风险：真实 SFTP 服务端 rename 差异、超大目录复制回退耗时、系统权限拒绝需目标环境补测。

## v1.11.3 审查（2026-11-30，传输队列全量可见与调度）

### 范围

- `src/lib/queue-runner.ts`（新增）：K 个 worker + 共享 FIFO 游标、并发夹紧、暂停让位、
  排队取消永不启动、单项失败不中断。
- `src/components/SftpView.tsx`：批量传输改为「先全量入队（queued + started:false）→ 交给调度器」，
  保留冲突策略、覆盖开关与保留时间戳；完成行的自动收起改为批次空闲后再收。
- `src/components/TransferQueue.tsx`：头部总速度/整批 ETA/排队数/暂停数；运行中独立取消；
  排队暂停不走主进程闸门；可拖拽/键盘可调的队列高度；整批进度条加标题。
- `src/types/index.ts`：`TransferItem.started` 区分「排队暂停」与「运行暂停」。
- `src/styles/global.css`：抓取条与等宽数字样式。
- `tests/queue-runner.test.cjs`、`tests/shots/harness.tsx`：调度器单测 + `ft-queue-sched` 场景。

### 发现

1. **P2 整批进度会倒退**：完成行 8s 后自动 `remove`，列表变为空/分母缩水，顶部百分比从
   40% 掉回 33%，看起来像传输失败。已改为「批次仍有 running/queued/paused 时每 4s 重试，
   空闲后再收」，`S15` 验证批次结束后只保留失败项。
2. **P2 默认高度看不到排队项**：148px 内容区只容 3 行多，6 项批量必须滚动才能确认剩余数量。
   默认提到 196px（含头部 232px），并补可调高度（96px ~ 视口 62%、双击/Home 复位、
   localStorage 持久化、越界夹紧）。`S4`/`S14` 覆盖。
3. **P2 两套进度条混淆**：列表顶部整批进度条没有标签，和每行自己的进度条在同一列上下叠，
   用户无法判断哪根是哪个。已加「整批 N%」标题并把行改成 hairline 分隔。
4. **P3 排队暂停会留下永不消费的闸门**：排队项主进程从未收到任务，若照常调用
   `transfer_pause`，恢复时闸门无人消费，任务永久挂起。用 `started === false` 区分，
   排队暂停/恢复只改本地状态；`S5b`/`S6b` 断言主进程未收到该任务与 `transfer_resume`。
5. **P3 截图证据会带上断言浮层**：`?shot=` 模式此前仍渲染测试浮层，证据图不是真实界面。
   已改为截图模式隐藏浮层。
6. **P3 测试时序脆弱**：mock 每条 1.4s、断言在 2.8s 取消「排队项」，此时它已被调度成 running，
   实际测的是运行中取消。已把 mock 拉到 2.2s 并重排断言时刻（暂停 1.8s / 取消 2.1s /
   恢复 2.3s），`S7`/`S8` 才真正覆盖「排队取消不产生请求」。
7. **P3 并发参数校验不一致**：`settings.transfers.concurrency || 3` 会把 0 变成 3，而调度器期望
   0 表示「最少 1」。调度器内 `clampConcurrency` 统一夹紧到 1–10，`NaN` 回落 3，单测覆盖。

### 结论

通过。`queue-runner` 8 项与全量 38 套件全绿，typecheck/build 通过；
`#ft-queue-sched` S0–S15 + Z0 在 1280×800 与沙色主题全部通过，
`#ft-queue`（18 项）与 `#ft-transfer-batch`（10 项）零回归；6 张截图覆盖三档窗口、亮暗主题、
排队/暂停/失败/加高四态，实测 `scrollWidth === innerWidth`。
残余风险：真实服务端的限速、超大批量与断网恢复未在本轮实测，调度器只在渲染端排队，主进程
分块并发未改动。

---

# 代码审查记录 · Shelflux v1.11.4（队列行操作与失败收敛）

## 范围

- `src/components/TransferQueue.tsx`：行右键菜单、状态/方向推导、失败筛选、批量清除排队、
  路径复制、本地文件定位与默认应用打开、900px 头部压缩。
- `electron/services/system.ts` / `electron/main.ts` / `src/lib/ipc.ts`：`reveal_in_folder`、
  `open_with_default_app` 结构化返回。
- `src/components/SftpView.tsx`：本地文件默认应用失败提示、空态刷新按钮描边。
- `src/styles/global.css`：队列头部窄窗口降级规则。
- `tests/shots/harness.tsx`：`ft-queue-sched-menu` 交互矩阵、截图夹具与 IPC mock。

审查方式：作者自检 + 测试反推 + 三档/双主题截图走查。

## 发现与处理

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 1 | P2 | TransferQueue.cancelRow | 排队项从未发往主进程，单条「取消排队」仍进入 `removalNeedsCancel` 并调用 `cancel_transfer` | 已修复：`queued` 分支直接移除；`Q8b` 断言调用数为 0 |
| 2 | P2 | TransferQueue 行键盘事件 | 测试先 `focus()` 行触发列表滚动，菜单被 `ContextMenuHost` 的 scroll 监听立即关闭 | 已修复：键盘路径对已聚焦行直接开菜单；`Q7` 通过。真实用户 Tab 聚焦不产生滚动 |
| 3 | P2 | system.openWithDefaultApp | `shell.openPath` 的错误字符串被丢弃，文件被移动或无关联应用时界面无反馈 | 已修复：返回 `{ ok, message }`；队列与文件列表均 toast 说明并指向默认应用设置 |
| 4 | P3 | TransferQueue 菜单 | 极端情况下（无路径/无状态动作）可能返回空菜单 | 已修复：兜底「复制名称」 |
| 5 | P3 | 队列头部 | 900px 下标题、进行中、统计相互挤压折行，ETA 被裁切 | 已修复：标题 nowrap，1080px 隐藏 ETA、940px 隐藏速度/排队统计，保留失败筛选与批量操作 |
| 6 | P3 | 沙色主题 | 空态「刷新目录」与筛选条「显示全部」缺少边界，亮色下像裸文字 | 已修复：改为 outline 次级按钮；失败条按钮使用危险色描边 |
| 7 | P3 | harness Q5 | 断言硬编码 `/var/www/part-01.bin`，实际任务远端根目录为 `/`，复制值本身正确 | 已修复测试：与行 `data-remote-path` 元数据比对，避免测试与夹具漂移 |

## 正确性 / 边界

- 菜单动作只按当前状态生成，不出现「运行中却显示续传」这类无意义项；危险动作使用 danger 样式。
- 批量清除排队只处理 `status === 'queued'`，不触碰 running/paused/error/done，也不调用主进程。
- 失败筛选为瞬态；失败数归零自动退出，避免停在一个空列表。
- `reveal_in_folder` 对不存在路径返回结构化错误；文件被移动但父目录仍在时退化为打开父目录。
- 本地路径/远端路径推导统一走 `localPathOf` / `remotePathOf`，上传与下载方向不会取反。

## 可维护性

- 菜单构建与路径推导集中在 `TransferQueue`，未扩散到文件列表；后续新增动作只需追加一项。
- 头部压缩用 CSS 媒体查询，避免在 React 中维护窗口宽度状态与重复渲染。

## 结论

通过。`#ft-queue-sched-menu` Q0–Q18 共 21 项全绿，`#ft-queue-sched` S0–S15 + Z0 零回归；
`npm test` 全量套件、typecheck、production build 通过。三档与双主题截图实测无横向滚动。
残余风险：真实服务端断网恢复、超大批量渲染性能与本轮菜单无关，未在目标环境实测。

## v1.11.5 代码审查 · 队列键盘导航与长队列浏览（2026-12-01）

### 范围

- `src/components/TransferQueue.tsx`：roving tabindex、方向键/Home/End、Enter 菜单、Delete 边界、菜单关闭后的焦点恢复、筛选内导航。
- `src/components/ContextMenuHost.tsx`：菜单/菜单项语义、首项聚焦、方向键循环、子菜单左右键、Esc/Tab 关闭、内部滚动不误关。
- `src/styles/global.css`：菜单键盘高亮与 hover 统一、队列活动行焦点环、离屏行 `content-visibility`。
- `tests/shots/harness.tsx`：`ft-queue-keyboard` K1–K16 交互矩阵与 12 条任务截图夹具。

审查方式：作者自检 + 测试反推 + 1280/1024/900 三档、深浅双主题截图走查。

### 发现与处理

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 1 | P2 | TransferQueue 菜单关闭 | 菜单动作同步删除当前行后，原行已卸载，键盘焦点掉到 `body`，后续方向键失效 | 已修复：记录菜单来源 id/索引，关闭后若焦点在 `body`，落到原位置的下一条；无下一条回退上一条。`K15e` 验证落到 `bulk-003.bin` |
| 2 | P2 | ContextMenuHost 滚动监听 | 捕获阶段把菜单自身滚动当成页面滚动，长菜单/子菜单一滚就关闭 | 已修复：`isInsideMenu(e.target)` 时忽略；保留页面与列表滚动关闭浮层 |
| 3 | P2 | TransferQueue 行内按钮 | 行可获得 Tab 焦点，同时暂停/取消/续传按钮也在 Tab 序列，键盘用户要穿过多级停靠点 | 已修复：行内操作按钮统一 `tabIndex=-1`，能力收敛到 Enter 菜单；`K3` 断言行内 Tab 停靠点为 0 |
| 4 | P3 | ContextMenuHost 子菜单 | 子菜单只有视觉容器，没有 `role="menu"`，读屏无法识别层级 | 已修复：补 `role="menu"` 与 `aria-haspopup/aria-expanded` |
| 5 | P3 | 队列行占位高度 | 离屏行固有高度与实际行高不一致，长队列滚动条长度会跳动 | 已修复：`contain-intrinsic-size: auto 58px` 与实测行高对齐 |
| 6 | P3 | ContextMenuHost Tab | Tab 关闭菜单后依赖浏览器把焦点移到 `body`，再恢复可能丢失 | 已修复：统一由关闭逻辑还给调用行；`K16b` 验证焦点回到 `bulk-000.bin` 而非 `body` |

### 正确性 / 边界

- Delete 只处理非运行项；运行项保持焦点并提示先暂停或走菜单取消，避免键盘误触中断传输（`K13/K14`）。
- 排队项经菜单「取消排队」仍不调用 `cancel_transfer`（`K15f`），与 v1.11.4 的语义修复一致。
- 筛选态导航基于 `visibleTransfers`，Home/End 与相邻焦点不会跳到被筛掉的行。
- 菜单动作若打开对话框，活动焦点已在对话框内，队列的焦点恢复逻辑主动让位。
- 鼠标右键同样同步活动行，Esc 后焦点回到被右键的行，不改变任务状态。

### 可维护性

- 键盘行为集中在 `TransferQueue` 的行事件与 `ContextMenuHost` 的菜单事件两处，没有向文件列表扩散。
- 菜单项生成仍由 `buildRowMenu` 单一入口负责，键盘与鼠标共用同一组动作，避免两套逻辑漂移。
- 离屏优化只加 CSS，不引入虚拟列表，保留现有行 DOM 与测试选择器的稳定性。

### 结论

通过。`#ft-queue-keyboard` K1–K16 共 26 项 + Z0 全绿；`#ft-queue-sched-menu` 21 项、
`#ft-queue-sched` 18 项、`#ft-open-with` 12 项、`#ft-sftp-select` 13 项零回归；
`npm test`、typecheck 通过。1280/1024/900 截图 `scrollWidth === innerWidth`，深浅主题焦点环清晰。
残余风险：VoiceOver/NVDA 实机朗读、打包后 Electron 的 `content-visibility` 表现与超长菜单滚动未做人工冒烟。

## v1.11.6 代码审查 · 服务器列表独立选中态（2026-12-01）

### 范围

- `src/components/Sidebar.tsx`：新增 `selectedServerId`，单击/右键/双击/Enter 统一选中；
  移除 `tabs.some(...)` 驱动行高亮的旧逻辑；活动页签变化时选中项跟随该服务器。
- `src/components/Sidebar.css`：新增 `.selected`、选中悬停与 `:focus-visible` 规则，移除 `.active` 行样式。
- `tests/shots/harness.tsx`：新增 `ft-sidebar-selection` S1–S10 + S6b 交互矩阵。

### 发现与处理

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 1 | P2 | Sidebar 行 | `active` 绑定打开的页签，单击未连接服务器完全没有视觉反馈 | 已修复：新增独立选中状态，单击只选中，不建连 |
| 2 | P2 | Sidebar 行 | 右键/双击/键盘未同步选中，菜单弹出后无法确认操作对象 | 已修复：四条入口统一先写入 `selectedServerId` |
| 3 | P2 | Sidebar 行 | 已连接服务器长期高亮，容易被误读为「当前选中」 | 已修复：删除连接态行高亮；协议点与徽标仅表达协议 |
| 4 | P3 | Sidebar 选中样式 | 仅换底色，选中行 hover 时与普通 hover 区分度不足 | 已修复：选中悬停单独加深，并保留左侧强调线与内描边 |
| 5 | P3 | Sidebar 可访问性 | 行无选中语义、无键盘焦点环 | 已修复：`aria-current` + `data-selected` + 2px 内嵌焦点环 |
| 6 | P3 | Sidebar 状态同步 | 删除选中服务器后 id 可能残留 | 已做兜底：无匹配行即不渲染高亮；活动页签变化会刷新选中 |

### 正确性 / 边界

- 单击 A 后页签数保持 1，说明选中不会触发连接（S3）。
- 单击 C 后选中集合始终只有一个 id，旧选中行恢复普通状态（S2/S4/S5）。
- 右键菜单打开前目标行已选中，Esc 从菜单项关闭后状态不变（S6/S6b）。
- 双击 SFTP 行打开第二个页签且选中保持；键盘 Enter 打开 Shell 并选中 A（S7/S8）。
- 活动页签切换通过 `activeServerId` 副作用同步，用户单击期间不会被重置。

### 可维护性

- 选中模型只有 `selectedServerId` 一个来源，未引入新的全局 store 或持久化字段。
- 行组件通过 `selected` / `onSelect` 受控，样式不再理解页签，避免连接语义回流到 UI。
- `data-server-id` 为后续列表键盘导航与自动化提供稳定选择器。

### 结论

通过。`#ft-sidebar-selection` S1–S10 + S6b + Z0 共 12 项全绿；`npm test` 全量通过，
`ft-sftp-move` 11 项、`ft-hotkey` 24 项、`ft-queue-keyboard` 27 项零回归。
1280/1024/900 三档与深浅双主题截图 `scrollWidth === innerWidth`。
残余风险：VoiceOver 对 `role="button"` + `aria-current` 的实机朗读尚未人工核验。

## v1.11.7 代码审查 · 服务器列表键盘导航（2026-12-02）

### 范围

- `src/components/Sidebar.tsx`：可见行顺序、roving tabindex、方向键/Home/End、焦点与滚动、
  搜索过滤、行内输入按键隔离、行 ref 登记
- `src/stores/server-store.ts`：`toggleGroup` 折叠语义
- `tests/shots/harness.tsx`：`ft-sidebar-nav` N1–N18

审查方式：作者自检 + 行为测试交叉验证。

### 发现

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 1 | P2 | Sidebar 行 | 每行 `tabIndex=0`，Tab 必须逐个穿过所有服务器 | 已修复：roving tabindex，仅一个停靠点 |
| 2 | P2 | Sidebar 行 | 键盘只能 Enter 打开，无法在行间浏览 | 已修复：`↑/↓/Home/End`，边界不回绕 |
| 3 | P2 | Sidebar 搜索 | 分组名不匹配时整组被丢弃，组内匹配服务器搜不到 | 已修复：分组保留含匹配行的组；组名命中展示组内全部 |
| 4 | P2 | server-store | `toggleGroup` 对已展开分组无效，点击标题无法收起 | 已修复：独立翻转 `collapsed` |
| 5 | P3 | Sidebar 行输入 | 别名输入框的空格/回车冒泡触发行连接 | 已修复：`e.target !== e.currentTarget` 时直接返回 |
| 6 | P3 | Sidebar 导航 | 选中项被过滤或折叠后，Tab 停靠点可能指向不可见行 | 已修复：回落首个可见行 |
| 7 | P3 | Sidebar refs | 行卸载时 `rowRefs` 可能残留旧节点 | 已修复：ref 回调收到 `null` 时删除映射 |
| 8 | P3 | 滚动行为 | `focus()` 默认滚动会带动整页跳动 | 已修复：`preventScroll` + `scrollIntoView({ block: 'nearest' })` |

### 正确性 / 边界

- 行顺序由同一份 `visibleGroups` 同时驱动渲染和导航，避免「渲染顺序」与「导航数组」漂移。
- 折叠分组不进入导航数组；搜索时分组过滤与服务器过滤保持同一结果集（N10–N15）。
- 方向键、Home/End 全程 `tabsN() === 0`，确认不产生连接副作用（N4/N16）。
- Enter 打开连接后选中项与 Tab 停靠点都停留在目标行（N18）。
- 边界：首行 ↑、末行 ↓ 停住不回绕（N9），避免键盘焦点从列表尾部跳回顶部造成误操作。

### 可访问性

- 所有服务器行恰好一个 `tabIndex=0`；焦点行同步 `data-selected` 与 `aria-current`。
- `aria-keyshortcuts="ArrowUp ArrowDown Home End"` 声明可用按键。
- 分组标题仍各自可聚焦（它们是展开/折叠控件），服务器行只保留一个停靠点。

### 可维护性

- 导航逻辑集中在 `onRowNavKey` / `focusServerRow`，行组件只上报按键，不持有列表知识。
- 未引入全局状态；可见行数组由现有过滤结果派生。

### 结论

通过。`#ft-sidebar-nav` N1–N18 + Z0 共 19 项全绿；`ft-sidebar-selection` 12/12、
`ft-sftp-move` 11/11、`ft-hotkey` 24/24、`ft-queue-keyboard` 27/27 零回归；
`npm test` 与 `npm run typecheck` 通过；四档截图 `scrollWidth === innerWidth`。
残余风险：VoiceOver/NVDA 实机朗读尚未人工核验；极长列表（>500 台）未单独压测。

## 全模块安全复核（2026-12-19）

### 范围

- 连接与认证：`ssh-pool.ts`、`server-auth.ts`、`server-config.ts`、`credential-store.ts`
- 完整性与信任：`known-hosts.ts`、`host-key-challenge.ts`、`system.ts`
- 桌面边界：`ipc-security.ts`、`main.ts`、`preload.ts`、路径校验与外部导航
- 更新链路：`updater.ts` 的版本解析、发布选择、下载、校验与安装
- 跨平台 Shell：`local-shell.ts`、`shell.ts`、`telnet-iac.ts` 与 Windows 构建/发布工作流

审查方式：全模块静态走查 + 针对信任边界补回归测试 + `npm audit` 依赖审计。

### 发现

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 1 | P1 | updater.ts | `0.1.0` 展示成 `0.2.0`，且下载缓存前缀与安装阶段原文件名比较不一致，合法更新包无法安装 | 已修复：版本映射规范化；ReadyUpdate 分离发布名/落盘名，安装前验证生成规则、路径与后缀 |
| 2 | P1 | updater.ts | 重定向、符号链接或下载后替换可让未校验文件进入安装 | 已修复：HTTPS/主机重定向白名单、大小与 SHA-256、O_NOFOLLOW、句柄哈希、lstat/ino/dev 一致性复核 |
| 3 | P1 | credential-store.ts | 密码与私钥口令可能以明文配置落盘 | 已修复：改走系统安全存储加密；不可用即拒绝保存，损坏文件 fail-closed，批量导入原子写 |
| 4 | P1 | known-hosts.ts | 非原子写入会在崩溃/并发时损坏信任库，覆盖失败还可能丢失原记录 | 已修复：临时文件 + 原子替换 + 备份回滚；损坏文件拒绝覆盖并保留可诊断错误 |
| 5 | P1 | host-key-challenge.ts | 并发确认可重复持久化，不同指纹可复用挑战，通知或持久化失败可能 fail-open | 已修复：同指纹请求合并、不同指纹拒绝、拒绝/超时/通知失败/持久化失败全部 fail-closed、窗口销毁批量取消 |
| 6 | P1 | system.ts | Windows 打开方式可能把脚本或不完整命令当程序执行 | 已修复：程序真实路径/扩展名校验、拒绝脚本与不完整引号、固定 shell:false + windowsHide，测试覆盖 |
| 7 | P1 | ipc-security.ts | IPC sender、外部链接、应用导航与本地/远端路径校验边界不统一 | 已修复：仅当前窗口主 frame 可信；外链仅 http/https；导航同源；POSIX/Windows/UNC 本地路径与 POSIX 远端路径分别校验 |
| 8 | P1 | server-config.ts | 导入导出可能泄露非当前模式秘密，密码与私钥并存时静默猜测 | 已修复：严格按认证模式过滤；双凭据歧义明确拒绝；危险 ID、重复项与超限/符号链接导入文件拒绝 |
| 9 | P2 | server-auth.ts / ServerForm.tsx | 切换认证模式残留旧凭据，异步校验可能用旧配置结果覆盖新表单 | 已修复：模式切换及新秘密输入清理旧字段，校验附带代次防迟到结果，Agent 可用性与缺少私钥文案明确 |
| 10 | P2 | local-shell.ts / shell.ts / telnet-iac.ts | Windows 本地 Shell 只探测 PowerShell、Telnet 逐块解析会在 IAC 分片处破坏终端流 | 已修复：PowerShell→pwsh→cmd 回退；Telnet 状态机跨分片解析并拒绝/转义 IAC；Rlogin 去除空字节注入 |
| 11 | P2 | build-windows.yml | Windows 只构建不上传校验值，也不创建 Release，无法形成可验证交付 | 已修复：原生 Windows 构建、类型检查/测试、NSIS、SHA-256、artifact 与 Release 一体化 |

### 结论

通过。11 项发现全部修复并进入自动化回归；`npm run typecheck`、47 个测试套件与
`npm audit --omit=dev` 均通过。Windows 安装包改由 GitHub Actions 原生构建并发布；
剩余风险仅为未配置代码签名证书，用户在首次运行时需核对 SHA-256 并确认系统提示。

## v0.01 功能增补 · 分组排序调整（2026-12-21）

### 范围

- 排序规则：`src/lib/group-order.ts`
- 状态与持久化：`src/stores/server-store.ts`
- 交互与视觉：`src/components/Sidebar.tsx`、`src/components/Sidebar.css`
- 自动化与视觉回归：`tests/group-order.test.cjs`、`tests/shots/harness.tsx`

审查方式：纯函数边界走查、React 拖拽事件链路检查、搜索过滤态推演、键盘与焦点路径检查，以及组件级功能测试台复验。

### 发现

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 1 | P2 | `Sidebar.tsx` 服务器拖拽 | 服务器行先显示行间插入线、随后改拖到分组标题时，旧插入线会短暂残留 | 已修复：分组标题的服务器 `dragover`/`drop` 同步清空 `insertBefore`；新增 G27a 回归 |
| 2 | P2 | `Sidebar.tsx` 分组拖拽 | 分组与服务器若共用拖拽载荷，落点判断可能串线或误折叠分组 | 已修复：使用独立 MIME 载荷、`dragend` 统一清理、拖放后短时抑制点击；G18/G26/G27/G28 覆盖 |
| 3 | P2 | `group-order.ts` / `server-store.ts` | 搜索过滤时按绝对索引移动会破坏隐藏分组或产生不可预期顺序 | 已修复：按目标分组 ID 插入，只交换当前可见相邻分组，隐藏分组保持相对顺序；G21-G25 覆盖 |
| 4 | P3 | `Sidebar.tsx` / `Sidebar.css` | 分组标题缺少清晰的键盘焦点态，禁用排序项也缺少边界原因 | 已加强：新增 `focus-visible` 轮廓、`aria-keyshortcuts`、快捷键提示和首尾禁用说明；G3/G8/G10/G12 覆盖 |

### 结论

通过。4 项发现均已修复并纳入回归；分组顺序以既有 `ServerGroup[]` 数组作为唯一数据源，不引入迁移字段。`npm run typecheck`、`npm test`（48 个套件、509 条断言）、`npm run build` 与功能测试台 `ft-group-order`（34 条分组断言 + Z0 异常检查）全部通过。

## v0.02 发布一致性复核（2026-12-23）

### 范围

- 版本与产物：`package.json`、`package-lock.json`、Windows 安装包命名、GitHub Actions 默认版本
- 版本展示：关于页、诊断信息与自动更新从同一映射输出 `0.2.0 → 0.02`
- 发布说明：`CHANGELOG.md`、`README.md` 与发布交付记录

### 结论

通过。版本解析/展示测试覆盖 `0.2.0 → 0.02`，Windows 工作流校验 `Shelflux-0.02-*` 产物名；未发现会阻断 0.02 发布的一致性或兼容性问题。

## v0.03 · macOS 发布与字号令牌（2026-12-28）

### 范围

- 发布流水线：`.github/workflows/build-release.yml`（替换 `build-windows.yml`），Windows x64 + macOS arm64 构建与统一 Release 发布
- 字号令牌：`src/styles/global.css` 及 25 个 `src/**` 样式/组件文件的字号声明，`tests/font-scale.test.cjs`
- 更新提示：`electron/services/updater.ts`（非 Windows 平台文案）、`src/components/SettingsModal.tsx`（关于页更新说明）
- 版本与文档：`package.json`、`package-lock.json`、`tests/stubs/electron.cjs`、`tests/system-open.test.cjs`、`README.md`、`CHANGELOG.md`

### 发现

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 1 | P1 | 原 `build-windows.yml` Release 步骤 | 发布步骤会删除白名单外的全部附件；直接追加 macOS job 后，两平台并发上传会互相删除对方产物 | 已修复：拆为 `windows` / `macos` 构建任务上传 Actions artifact，独立 `release` 任务汇总、校验后按 `Shelflux-<version>-*` 前缀清理并上传 |
| 2 | P2 | `updater.ts` 非 Windows 文案 | macOS 用户被提示「Windows 安装包将在发布页提供」，与新增 arm64 安装包不符 | 已修复：macOS 明确提示下载 macOS arm64 安装包（.dmg / .zip），其他平台说明 Windows 与 macOS 均在发布页；补断言 |
| 3 | P2 | `src/**` 字号 | 存在 12 种裸字号（9.5–28px），半像素混用，违反字号令牌红线 | 已修复：收敛为 `--fs-xs/sm/md/lg/xl/2xl` 六级令牌，CSS 与内联样式全部引用令牌；新增静态测试禁止阶梯外裸字号 |
| 4 | P3 | 关于页更新说明 | 文案固定为「检查 Windows 安装包」，未覆盖 macOS | 已修复：改为「检查新版本（Windows 可应用内安装，macOS 前往发布页下载）」 |
| 5 | 核对 | `package.json` mac 目标 | 需确认产物名与校验逻辑和 Windows 命名规则一致、mac 预编译模块可用的 | 已核对：本机 `electron-builder --mac --arm64 --config.npmRebuild=false` 实跑产出 `Shelflux-0.03-arm64.dmg` / `.zip`；asar 解包含 `node-pty` 的 darwin-arm64 预编译模块 |
| 6 | P2 | 发布流水线 | 安装包内 `node-pty` 只做了静态存在性检查，终端组件能否在打包后的 `app.asar` 布局中真正启动缺少自动验证 | 已修复：收窄 `asarUnpack` 声明到原生文件；新增 `tests/packaging.test.cjs` 布局回归与 `tests/verify-packaged-pty.cjs`，macOS CI 在打包后运行真实 PTY 启动校验 |
| 7 | P1 | `tests/verify-packaged-pty.cjs` | CI 传入相对应用路径时被 Electron Node 模式当作包名解析，导致启动前即失败 | 已修复：脚本先用 `path.resolve` 转绝对路径，macOS 工作流也显式传入绝对应用路径；本地以相对路径复测通过 |
| 8 | P1 | `node-pty` 全新安装产物 | 真实 `npm ci` 只安装 `prebuilds`、不生成 `build/Release`，`spawn-helper` 缺少可执行位，打包应用启动终端时报 `posix_spawnp failed` | 已修复：新增 `scripts/ensure-pty-executable.cjs` 并在 `postinstall` 自动补齐 `build/Release` 与 `prebuilds/*/spawn-helper` 的 `755` 权限；全量复测及 Release dmg/zip 实测通过 |

### 结论

通过。8 项发现/核对均处理完毕；`npm run typecheck`、`npm test`（50 个套件、518 条断言）、
`npm run build` 与本地 macOS arm64 打包通过；打包后的 `Shelflux.app` 通过真实 PTY 启动校验（`PASS packaged node-pty spawned: "shelflux-pty-ok"`）；macOS 安装包未签名/未公证已在 README 与 Release 说明中告知。

## v0.04 · macOS 应用包签名修复（2026-12-28）

### 范围

- 打包签名：`package.json` 的 `build.afterPack` 与新增 `scripts/sign-mac-adhoc.cjs`
- 发布工作流：`.github/workflows/build-release.yml` 的 macOS 签名完整性检查与发布说明
- 回归测试：`tests/packaging.test.cjs`、`tests/system-open.test.cjs`、`tests/stubs/electron.cjs`
- 版本文档：`package.json`、`package-lock.json`、`README.md`、`CHANGELOG.md`、截图测试台

### 发现

| # | 级别 | 位置 | 问题 | 处理 |
|---|------|------|------|------|
| 1 | P1 | v0.03 macOS 安装包 | `mac.identity: null` 让 electron-builder 完全跳过签名，只留下 Electron 原始二进制的 linker-signed 签名；应用资源与 `Info.plist` 未被封印，严格校验报 `code has no resources but signature indicates they must be present` | 已修复：`afterPack` 在未配置 `CSC_LINK` / `CSC_NAME` 时对 `.app` 执行完整 ad-hoc 签名，再立即做 `codesign --verify --deep --strict`，并拒绝 `Info.plist=not bound` 或 `Sealed Resources=none` 的半成品 |
| 2 | P1 | GitHub Actions macOS job | 打包后仅验证 PTY，没有独立断言最终 `.app` 的签名结构，签名回归可能在发布前漏过 | 已修复：新增独立签名完整性步骤，校验严格签名、`Info.plist` 绑定与资源封印后才进入 PTY 与上传步骤 |
| 3 | P2 | 发布说明与用户文档 | 旧文案只写“未签名/未公证”，无法区分签名结构损坏与未使用 Apple Developer ID | 已更新 README、CHANGELOG、Release notes：明确已执行完整 ad-hoc 完整性签名，但未使用 Developer ID 且未公证，首次打开仍可能需要用户明确允许 |
| 4 | P2 | 版本与回归 | 需要把修复放进可回滚的新版本，并防止打包配置回退 | 已升级到 0.4.0 / 对外 0.04；新增 `afterPack` 配置、脚本关键参数与平台跳过行为回归测试 |

### 验证结论

- `npm run typecheck`、`npm test`（50 个套件、520 条断言）、`npm run build`、`git diff --check` 通过。
- 本地 0.04 的 `.app`、zip 解包应用与 dmg 挂载应用均通过 `codesign --verify --deep --strict --verbose=4`，输出 `valid on disk` 与 `satisfies its Designated Requirement`。
- 三份应用签名均为 `Identifier=com.shelflux.app`、`Signature=adhoc`、`Info.plist entries=33`、`Sealed Resources version=2 rules=13 files=296`，不再出现 `Info.plist=not bound` 或 `Sealed Resources=none`。
- 三份应用均通过打包后真实 PTY 启动校验：`PASS packaged node-pty spawned: "shelflux-pty-ok"`。

### 结论

通过。签名根因已修复并进入打包门禁，严格校验与 PTY 冒烟均有实跑证据。当前没有 Apple Developer ID 证书与公证凭据，因此本轮以完整 ad-hoc 签名消除“签名结构损坏”误报；正式 Developer ID 签名与公证仍作为后续外部凭据就绪后的增强项。
