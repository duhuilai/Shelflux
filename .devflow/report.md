# 交付报告 · Shelflux

- 生成时间：2026-12-28 20:24:07
- 版本：0.4.0
- 技术栈：node
- 分支 / 提交：main / 5cc9f02（有未提交改动）
- 最近提交：fix: 修复 macOS 安装包签名导致的应用损坏误报
- 流程进度：7/7 阶段通过
- 结论：✅ 可交付

## 阶段门禁

| 阶段 | 状态 | 时间 | 说明 |
|------|------|------|------|
| 页面设计 | ✓ 通过 | 2026-12-25 17:07:51 | v0.03 字号令牌统一：6 级阶梯、归并映射、回归与视觉验收标准 |
| 代码编写 | ✓ 通过 | 2026-12-28 19:05:48 | 0.04 macOS ad-hoc 签名修复与发布配置更新 |
| 代码检查 | ✓ 通过 | 2026-12-28 19:07:59 | 0.04 签名根因、CI 完整性门禁与文档同步已完成交叉核对 |
| 功能测试 | ✓ 通过 | 2026-12-28 19:08:10 | 50 套件 / 520 断言通过；0.04 app、zip、dmg 严格 codesign 与 PTY 校验通过 |
| Bug 查找 | ✓ 通过 | 2026-12-28 19:08:10 | P1 下载包误报已损坏根因已修复并关闭，无未关闭 P0/P1 |
| 优化调整 | ✓ 通过 | 2026-12-28 19:08:10 | 版本展示、发布文案、签名状态说明与回归证据核对完成 |
| 打包交付 | ✓ 通过 | 2026-12-28 19:08:27 | v0.04 macOS ad-hoc 完整签名修复；typecheck、50 套件/520 断言、本地 dmg/zip 严格 codesign 与 PTY 冒烟均通过 |

## 自动化检查

最近运行：2026-11-30 19:38:30（code）

| 检查 | 结果 | 退出码 | 耗时 |
|------|------|--------|------|
| typecheck | ✓ | 0 | 3.7s |

## Bug

| # | 状态 | 级别 | 标题 |
|---|------|------|------|
| 1 | 已关闭 | P1 | 根目录 index.html 丢失导致 npm run build 失败 |
| 2 | 已关闭 | P1 | 远程转发监听端口 0 被校验误拒 |
| 3 | 已关闭 | P2 | 启动过程中停止隧道后状态被改回 running |
| 4 | 已关闭 | P2 | 远程转发端口 0 停止时按 0 解绑而非实际端口 |
| 5 | 已关闭 | P2 | Sand 主题次要文字对比度仅 2.29:1 |
| 6 | 已关闭 | P2 | 服务器表单按 Esc 不关闭 |
| 7 | 已关闭 | P3 | 侧边栏服务器行/分组仅鼠标可操作 |
| 8 | 已关闭 | P3 | 模态框缺少焦点陷阱 |
| 9 | 已关闭 | P3 | 字号阶梯碎片化（9.5-13.5 密集小字号） |
| 10 | 已关闭 | P2 | SFTP 虚拟列表不支持键盘导航 |
| 11 | 已关闭 | P1 | 文件传输偶发失败：连接被重置(ECONNRESET)时整个任务直接报错，无自动重试 |
| 12 | 已关闭 | P2 | 续传偏移信任 UI 传入值：远端文件变化后可能拼接出损坏内容 |
| 13 | 已关闭 | P1 | Host denied 后下载目录失败：CLI 兜底只支持单文件，文件夹必然报错（0B/0B·失败） |
| 14 | 已关闭 | P2 | 主机密钥变更时报错为裸英文 Host denied，用户不知道怎么办 |
| 15 | 已关闭 | P2 | Shell 长时间未操作断开后无重连入口（只显示[连接已关闭]，error 为空导致浮层不渲染） |
| 16 | 已关闭 | P3 | 连接失败提示带 Electron IPC 包装前缀，不可读 |
| 17 | 已关闭 | P1 | 同名文件编辑后保存内容串号：缓存路径下划线替换导致不同远端命中同一文件 |
| 18 | 已关闭 | P1 | 右键用其他程序编辑远端文件，保存后内容错乱（用户原始报障） |
| 19 | 已关闭 | P1 | 右键菜单作用于陈旧选中项；拖拽在隐藏页签间错送文件 |
| 20 | 已关闭 | P1 | SOCKS5/HTTP 代理握手在 TCP 分片到达时断开 |
| 21 | 已关闭 | P1 | CLI 兜底（launchd）拿不到真实退出码；远端路径可注入；大文件上传 E2BIG |
| 22 | 已关闭 | P2 | 终端连接竞态泄漏会话；远端同步监听累积；对话框 resolver 挂起；连接池重试泄漏 |
| 23 | 已关闭 | P2 | 传输进度回跳；流错误句柄泄漏；远端复制无取消；known_hosts 非原子写；符号链接误判；重复 ssh-closed |
| 24 | 已关闭 | P2 | 安全加固：preload 无白名单；JSON 读写/远端缓存路径任意；safeName 允许 .. |
| 25 | 已关闭 | P1 | Sand 主题下终端前景色仍为深色主题的近白值，文字不可读 |
| 26 | 已关闭 | P1 | 同一 IP 不同账号/不同服务器连接被主机指纹拦截（需清除指纹才能连） |
| 27 | 已关闭 | P1 | SFTP 文件列表无法多选（⌘/Shift 点击被 mousedown 重置） |
| 28 | 已关闭 | P2 | 多开 SFTP 页签重复发送传输完成通知、重复落盘；关闭页签后副作用消失 |
| 29 | 已关闭 | P1 | 选中文件夹后复制提示未选择（⌘C 按焦点面板取选择） |
| 30 | 已关闭 | P2 | 关闭全部 SFTP 页签后传输队列入口消失（任务仍在跑但无法暂停/取消） |
| 31 | 已关闭 | P2 | 属性/权限仅支持八进制输入，本地文件不可修改，目录无法递归/统计大小 |
| 32 | 已关闭 | P2 | Nord 主题危险按钮白字压 coral 对比不足且硬编码渐变 |
| 33 | 已关闭 | P2 | 远端图片预览缓存永不命中且缓存无限增长；QuickLook 远端文件可能显示旧内容 |
| 34 | 已关闭 | P2 | 双击文件执行传输而非打开，打开需右键（与 Transmit 习惯不一致） |
| 35 | 已关闭 | P2 | 批量传输遇到多个同名冲突逐个弹窗；下载不保留时间戳 |
| 36 | 已关闭 | P2 | 同侧粘贴多个冲突逐个询问；文件夹下载不保留目录时间戳；压缩无进度；大文件打开无确认 |
| 37 | 已关闭 | P2 | 跨连接粘贴静默覆盖；远端搜索大结果集全量渲染卡顿；ProxyJump 悬挂/跳板连接泄漏 |
| 38 | 已关闭 | P1 | 跨服务器粘贴文件夹失败：sftp_upload reply was never sent（通道中断未重试） |
| 39 | 已关闭 | P2 | 目录传输单文件失败会中断整个任务；队列不显示失败原因；续传残留重复行 |
| 40 | 已关闭 | P1 | 上传完成后一直显示进行中（100% / 0 B/s 不结束） |
| 41 | 已关闭 | P2 | 上传失败原因未写日志；并发上传遇通道中断多次重试仍失败；失败原因重启后丢失 |
| 42 | 已关闭 | P1 | 上传完成 7/10：3 个文件报「上传收尾超时」，实际数据已写完却被判失败 |
| 43 | 已关闭 | P1 | 上传频繁失败/卡进行中：写流 finish 依赖服务器逐块 ack，progress 按已提交字节计算 |
| 44 | 已关闭 | P1 | 服务器禁用 SSH 端口转发时无法连接（隧道报 administratively prohibited，界面 read ECONNRESET） |
| 45 | 已关闭 | P2 | 连接/传输失败只给原始错误，排查需手工翻日志；失败传输无法复制原因 |
| 46 | 已关闭 | P2 | SFTP 远端目录读取失败只弹 toast，面板无重试/诊断入口 |
| 47 | 已关闭 | P2 | 批量重命名预览全量渲染；已有内容刷新失败无提示；设置内无日志入口 |
| 48 | 已关闭 | P1 | 文件已上传成功但队列提示失败（写入/关闭确认丢失被误判） |
| 49 | 已关闭 | P2 | 恢复队列重复条目与 0 B 总量显示误导；多服务器任务难区分；同步执行列表超大时全量渲染 |
| 50 | 已关闭 | P1 | 上传/下载直接写目标路径，失败会留下半文件或截断同名旧文件 |
| 51 | 已关闭 | P1 | 续传只核对远端大小，同大小不同内容会拼接出坏文件 |
| 52 | 已关闭 | P1 | 远端复制覆盖目标时先截断后写，失败即丢失旧文件 |
| 53 | 已关闭 | P2 | 警告行被错误规则抢先着色（warn 行包含 error 单词时显示红色） |
| 54 | 已关闭 | P2 | 高亮设置第三条规则与“添加规则”被弹窗底栏裁切，规则无法调序 |
| 55 | 已关闭 | P1 | 记住默认应用后双击仍用系统默认打开 |
| 56 | 已关闭 | P2 | 冷缓存打开方式子菜单不显示加载态，且失效缓存可能被旧探测结果回填 |
| 57 | 已关闭 | P1 | 连续移动后 Toast 堆叠并拦截鼠标，拖放无响应 |
| 58 | 已关闭 | P2 | 远端复制回退在删除源失败时仍报告移动成功 |
| 59 | 已关闭 | P2 | 同名目录拖拽覆盖会合并旧内容 |
| 60 | 已关闭 | P3 | 移动完成后对目标目录发起一次结果被丢弃的列目录请求 |
| 61 | 已关闭 | P2 | 整批传输进度会倒退：完成项 8s 自动移除缩小分母 |
| 62 | 已关闭 | P2 | 传输队列默认高度只容 3 行，批量看不到排队项；整批进度条无标签难分辨 |
| 63 | 已关闭 | P2 | 单条「取消排队」仍向主进程发送 cancel_transfer |
| 64 | 已关闭 | P2 | 已移动/无关联应用的本地文件打开失败时无反馈 |
| 65 | 已关闭 | P3 | 900px 窗口队列头部折行、ETA 被裁切 |
| 66 | 已关闭 | P3 | 沙色主题空态刷新与失败返回按钮边界不足 |
| 67 | 已关闭 | P2 | 队列菜单删除当前行后焦点掉到 body |
| 68 | 已关闭 | P2 | 菜单自身滚动被全局监听误判为页面滚动并关闭 |
| 69 | 已关闭 | P2 | 队列行与行内按钮同时进入 Tab 序列 |
| 70 | 已关闭 | P3 | 子菜单缺少 menu 语义与离屏行占位高度不准 |
| 71 | 已关闭 | P2 | 左侧服务器列表点击后看不出选中了哪一项 |
| 72 | 已关闭 | P2 | 已连接状态与鼠标选中状态混用 |
| 73 | 已关闭 | P2 | 服务器搜索无法命中分组内的服务器 |
| 74 | 已关闭 | P2 | 分组标题点击无法收起已展开分组 |
| 75 | 已关闭 | P1 | 更新器版本映射错误且下载落盘名与安装校验不一致 |
| 76 | 已关闭 | P1 | 凭据以明文保存，系统安全存储不可用或文件损坏时缺少安全失败边界 |
| 77 | 已关闭 | P1 | known_hosts 写入非原子，主机密钥并发确认可产生重复持久化或 fail-open |
| 78 | 已关闭 | P1 | IPC、外部链接、导航与路径校验边界不足 |
| 79 | 已关闭 | P1 | 配置导入导出可能泄露非当前模式秘密，Windows 打开方式可能执行脚本 |
| 80 | 已关闭 | P2 | 认证切换残留旧凭据、异步校验串写、Windows 本地 Shell 与 Telnet 解析不完善 |
| 81 | 已关闭 | P2 | 服务器行先显示插入线再拖到分组标题时会残留旧行间插入线 |
| 82 | 已关闭 | P2 | 应用展示与发布版本映射只硬编码 0.1.0，升级后关于页/诊断可能显示 0.2.0 |
| 83 | 已关闭 | P2 | macOS 打包后 PTY 校验脚本在 CI 用相对路径解析失败 |
| 84 | 已关闭 | P1 | macOS 全新安装打包后 node-pty spawn-helper 缺少可执行位导致终端无法启动 |
| 85 | 已关闭 | P1 | macOS 下载安装包提示 Shelflux.app 已损坏 |

## 视觉证据（179 张）

- ![QuickLook图片预览-1280x800-155647.png](screens/QuickLook图片预览-1280x800-155647.png)
- ![QuickLook文本预览截断-1280x800-155647.png](screens/QuickLook文本预览截断-1280x800-155647.png)
- ![SFTP-拖拽移动-冲突对话框-亮色-1024-1024x768-182623.png](screens/SFTP-拖拽移动-冲突对话框-亮色-1024-1024x768-182623.png)
- ![SFTP-拖拽移动-冲突对话框-亮色-1280-1280x800-182624.png](screens/SFTP-拖拽移动-冲突对话框-亮色-1280-1280x800-182624.png)
- ![SFTP-拖拽移动-冲突对话框-亮色-900-900x700-182624.png](screens/SFTP-拖拽移动-冲突对话框-亮色-900-900x700-182624.png)
- ![SFTP-拖拽移动-冲突对话框-深色-1024-1024x768-182623.png](screens/SFTP-拖拽移动-冲突对话框-深色-1024-1024x768-182623.png)
- ![SFTP-拖拽移动-冲突对话框-深色-1280-1280x800-182623.png](screens/SFTP-拖拽移动-冲突对话框-深色-1280-1280x800-182623.png)
- ![SFTP-拖拽移动-冲突对话框-深色-900-900x700-182624.png](screens/SFTP-拖拽移动-冲突对话框-深色-900-900x700-182624.png)
- ![SFTP-拖拽移动-完成-亮色-1024-1024x768-182624.png](screens/SFTP-拖拽移动-完成-亮色-1024-1024x768-182624.png)
- ![SFTP-拖拽移动-完成-亮色-1280-1280x800-182624.png](screens/SFTP-拖拽移动-完成-亮色-1280-1280x800-182624.png)
- ![SFTP-拖拽移动-完成-亮色-900-900x700-182624.png](screens/SFTP-拖拽移动-完成-亮色-900-900x700-182624.png)
- ![SFTP-拖拽移动-完成-深色-1024-1024x768-182624.png](screens/SFTP-拖拽移动-完成-深色-1024-1024x768-182624.png)
- ![SFTP-拖拽移动-完成-深色-1280-1280x800-182624.png](screens/SFTP-拖拽移动-完成-深色-1280-1280x800-182624.png)
- ![SFTP-拖拽移动-完成-深色-900-900x700-182624.png](screens/SFTP-拖拽移动-完成-深色-900-900x700-182624.png)
- ![SFTP-拖拽移动-悬停目标-亮色-1024-1024x768-182623.png](screens/SFTP-拖拽移动-悬停目标-亮色-1024-1024x768-182623.png)
- ![SFTP-拖拽移动-悬停目标-亮色-1280-1280x800-182623.png](screens/SFTP-拖拽移动-悬停目标-亮色-1280-1280x800-182623.png)
- ![SFTP-拖拽移动-悬停目标-亮色-900-900x700-182623.png](screens/SFTP-拖拽移动-悬停目标-亮色-900-900x700-182623.png)
- ![SFTP-拖拽移动-悬停目标-深色-1024-1024x768-182623.png](screens/SFTP-拖拽移动-悬停目标-深色-1024-1024x768-182623.png)
- ![SFTP-拖拽移动-悬停目标-深色-1280-1280x800-182612.png](screens/SFTP-拖拽移动-悬停目标-深色-1280-1280x800-182612.png)
- ![SFTP-拖拽移动-悬停目标-深色-900-900x700-182623.png](screens/SFTP-拖拽移动-悬停目标-深色-900-900x700-182623.png)
- ![SFTP-拖拽移动-非法目标-亮色-1024-1024x768-182624.png](screens/SFTP-拖拽移动-非法目标-亮色-1024-1024x768-182624.png)
- ![SFTP-拖拽移动-非法目标-亮色-1280-1280x800-182624.png](screens/SFTP-拖拽移动-非法目标-亮色-1280-1280x800-182624.png)
- ![SFTP-拖拽移动-非法目标-亮色-900-900x700-182624.png](screens/SFTP-拖拽移动-非法目标-亮色-900-900x700-182624.png)
- ![SFTP-拖拽移动-非法目标-深色-1024-1024x768-182624.png](screens/SFTP-拖拽移动-非法目标-深色-1024-1024x768-182624.png)
- ![SFTP-拖拽移动-非法目标-深色-1280-1280x800-182624.png](screens/SFTP-拖拽移动-非法目标-深色-1280-1280x800-182624.png)
- ![SFTP-拖拽移动-非法目标-深色-900-900x700-182624.png](screens/SFTP-拖拽移动-非法目标-深色-900-900x700-182624.png)
- ![SFTP-显示隐藏文件-1280x800-173316.png](screens/SFTP-显示隐藏文件-1280x800-173316.png)
- ![SFTP传输-主界面-1024-1024x800-173311.png](screens/SFTP传输-主界面-1024-1024x800-173311.png)
- ![SFTP传输-主界面-双栏队列-1280x800-173311.png](screens/SFTP传输-主界面-双栏队列-1280x800-173311.png)
- ![SFTP传输-最小窗口-900-900x700-173311.png](screens/SFTP传输-最小窗口-900-900x700-173311.png)
- ![SFTP传输-远端空态-1280x800-173311.png](screens/SFTP传输-远端空态-1280x800-173311.png)
- ![SFTP传输-错误态与诊断-1280x800-173311.png](screens/SFTP传输-错误态与诊断-1280x800-173311.png)
- ![SFTP右键菜单-压缩为归档与修改权限-1280x800-103630.png](screens/SFTP右键菜单-压缩为归档与修改权限-1280x800-103630.png)
- ![SFTP多选-已选3项-1280x800-084709.png](screens/SFTP多选-已选3项-1280x800-084709.png)
- ![SFTP工具栏-上传下载按钮-1280x800-231906.png](screens/SFTP工具栏-上传下载按钮-1280x800-231906.png)
- ![SFTP打开方式-亮色-1280x800-105713.png](screens/SFTP打开方式-亮色-1280x800-105713.png)
- ![SFTP打开方式-最小窗口-子菜单左翻-900x700-105713.png](screens/SFTP打开方式-最小窗口-子菜单左翻-900x700-105713.png)
- ![SFTP打开方式-深色-主菜单与子菜单-1280x800-105713.png](screens/SFTP打开方式-深色-主菜单与子菜单-1280x800-105713.png)
- ![SFTP打开方式-默认应用勾选与清除-1280x800-105713.png](screens/SFTP打开方式-默认应用勾选与清除-1280x800-105713.png)
- ![SFTP目录读取失败-页内诊断与重试-1280x800-095231.png](screens/SFTP目录读取失败-页内诊断与重试-1280x800-095231.png)
- ![SSH隧道-1280x800-093833.png](screens/SSH隧道-1280x800-093833.png)
- ![Sand主题-终端修复后-1280x800-183845.png](screens/Sand主题-终端修复后-1280x800-183845.png)
- ![Sand主题-终端缺陷-1280x800-183111.png](screens/Sand主题-终端缺陷-1280x800-183111.png)
- ![panes-1280x800-114507.png](screens/panes-1280x800-114507.png)
- ![panes-1280x800-135740.png](screens/panes-1280x800-135740.png)
- ![sftp-transfer-empty-1280x800.png](screens/sftp-transfer-empty-1280x800.png)
- ![sftp-transfer-error-1280x800.png](screens/sftp-transfer-error-1280x800.png)
- ![sftp-transfer-main-1280x800.png](screens/sftp-transfer-main-1280x800.png)
- ![sftp-transfer-min-900x700.png](screens/sftp-transfer-min-900x700.png)
- ![sync-step2-1280x800-114507.png](screens/sync-step2-1280x800-114507.png)
- ![sync-step2-1280x800-135740.png](screens/sync-step2-1280x800-135740.png)
- ![sync-step3-1280x800-114507.png](screens/sync-step3-1280x800-114507.png)
- ![sync-step3-1280x800-135740.png](screens/sync-step3-1280x800-135740.png)
- ![v0.03-主界面-1024-1024x768-171010.png](screens/v0.03-主界面-1024-1024x768-171010.png)
- ![v0.03-主界面-字号令牌-沙色-1280x800-171010.png](screens/v0.03-主界面-字号令牌-沙色-1280x800-171010.png)
- ![v0.03-主界面-字号令牌-深色-1280x800-171010.png](screens/v0.03-主界面-字号令牌-深色-1280x800-171010.png)
- ![v0.03-主界面-最小窗口-900x700-171010.png](screens/v0.03-主界面-最小窗口-900x700-171010.png)
- ![v0.03-传输面板-空态-1280x800-171010.png](screens/v0.03-传输面板-空态-1280x800-171010.png)
- ![v0.03-设置-关于-1280x800-171010.png](screens/v0.03-设置-关于-1280x800-171010.png)
- ![v0.03-设置-终端-1280x800-171010.png](screens/v0.03-设置-终端-1280x800-171010.png)
- ![v0.03-远端目录-错误态-1280x800-171010.png](screens/v0.03-远端目录-错误态-1280x800-171010.png)
- ![v1.11.6-sidebar-selection-1024.png](screens/v1.11.6-sidebar-selection-1024.png)
- ![v1.11.6-sidebar-selection-1280.png](screens/v1.11.6-sidebar-selection-1280.png)
- ![v1.11.6-sidebar-selection-900.png](screens/v1.11.6-sidebar-selection-900.png)
- ![v1.11.6-sidebar-selection-sand-1280.png](screens/v1.11.6-sidebar-selection-sand-1280.png)
- ![v1.11.7-nav-1024.png](screens/v1.11.7-nav-1024.png)
- ![v1.11.7-nav-1280-dark.png](screens/v1.11.7-nav-1280-dark.png)
- ![v1.11.7-nav-1280-sand.png](screens/v1.11.7-nav-1280-sand.png)
- ![v1.11.7-nav-900.png](screens/v1.11.7-nav-900.png)
- ![v1.11.7-packaged-1280.png](screens/v1.11.7-packaged-1280.png)
- ![v110-panes-1024.png](screens/v110-panes-1024.png)
- ![v110-panes-1280.png](screens/v110-panes-1280.png)
- ![v110-panes-900.png](screens/v110-panes-900.png)
- ![v110-panes-sand-1280.png](screens/v110-panes-sand-1280.png)
- ![v110-panes-sand-fixed-1280.png](screens/v110-panes-sand-fixed-1280.png)
- ![v110-settings-terminal-1024.png](screens/v110-settings-terminal-1024.png)
- ![v110-sync-step2-900.png](screens/v110-sync-step2-900.png)
- ![书签管理-重命名与排序-1280x800-135020.png](screens/书签管理-重命名与排序-1280x800-135020.png)
- ![亮色主题-900x600-093833.png](screens/亮色主题-900x600-093833.png)
- ![会话日志记录中-1280x800-111731.png](screens/会话日志记录中-1280x800-111731.png)
- ![传输队列-单项失败与续传-拖拽加高-1280x800-193413.png](screens/传输队列-单项失败与续传-拖拽加高-1280x800-193413.png)
- ![传输队列-多服务器标识与未知总量-1280x800-195224.png](screens/传输队列-多服务器标识与未知总量-1280x800-195224.png)
- ![传输队列-失败筛选-1024-1024x768-135738.png](screens/传输队列-失败筛选-1024-1024x768-135738.png)
- ![传输队列-失败筛选-沙色-1280x800-135738.png](screens/传输队列-失败筛选-沙色-1280x800-135738.png)
- ![传输队列-归档任务行-1280x800-083428.png](screens/传输队列-归档任务行-1280x800-083428.png)
- ![传输队列-排队暂停-1024-1024x768-193413.png](screens/传输队列-排队暂停-1024-1024x768-193413.png)
- ![传输队列-排队暂停-沙色主题-1280x800-193413.png](screens/传输队列-排队暂停-沙色主题-1280x800-193413.png)
- ![传输队列-排队暂停-深色-1280x800-193407.png](screens/传输队列-排队暂停-深色-1280x800-193407.png)
- ![传输队列-整批全量可见-深色-1280x800-193407.png](screens/传输队列-整批全量可见-深色-1280x800-193407.png)
- ![传输队列-最小窗口-900-900x700-193413.png](screens/传输队列-最小窗口-900-900x700-193413.png)
- ![传输队列-行右键菜单-1024-1024x768-135738.png](screens/传输队列-行右键菜单-1024-1024x768-135738.png)
- ![传输队列-行右键菜单-最小窗口-900x700-135738.png](screens/传输队列-行右键菜单-最小窗口-900x700-135738.png)
- ![传输队列-行右键菜单-沙色-1280x800-135738.png](screens/传输队列-行右键菜单-沙色-1280x800-135738.png)
- ![传输队列-行右键菜单-深色-1280x800-135738.png](screens/传输队列-行右键菜单-深色-1280x800-135738.png)
- ![传输队列暂停态与限速chip-1280x800-131559.png](screens/传输队列暂停态与限速chip-1280x800-131559.png)
- ![传输队列菜单键盘首项焦点-1280-1280x800-144338.png](screens/传输队列菜单键盘首项焦点-1280-1280x800-144338.png)
- ![传输队列菜单键盘首项焦点-1280-1280x800-150200.png](screens/传输队列菜单键盘首项焦点-1280-1280x800-150200.png)
- ![传输队列菜单键盘首项焦点-900-900x700-150200.png](screens/传输队列菜单键盘首项焦点-900-900x700-150200.png)
- ![传输队列键盘活动行-1024-1024x768-144334.png](screens/传输队列键盘活动行-1024-1024x768-144334.png)
- ![传输队列键盘活动行-1024-1024x768-150200.png](screens/传输队列键盘活动行-1024-1024x768-150200.png)
- ![传输队列键盘活动行-1280-沙色-1280x800-144334.png](screens/传输队列键盘活动行-1280-沙色-1280x800-144334.png)
- ![传输队列键盘活动行-1280-沙色-1280x800-150200.png](screens/传输队列键盘活动行-1280-沙色-1280x800-150200.png)
- ![传输队列键盘活动行-1280-深色-1280x800-144334.png](screens/传输队列键盘活动行-1280-深色-1280x800-144334.png)
- ![传输队列键盘活动行-1280-深色-1280x800-150200.png](screens/传输队列键盘活动行-1280-深色-1280x800-150200.png)
- ![传输队列键盘活动行-900-900x700-144334.png](screens/传输队列键盘活动行-900-900x700-144334.png)
- ![传输队列键盘活动行-900-900x700-150200.png](screens/传输队列键盘活动行-900-900x700-150200.png)
- ![全局传输中心-终端页签下常驻-1280x800-135020.png](screens/全局传输中心-终端页签下常驻-1280x800-135020.png)
- ![分组排序-1024-1024x768-094806.png](screens/分组排序-1024-1024x768-094806.png)
- ![分组排序-1024x768.png](screens/分组排序-1024x768.png)
- ![分组排序-主界面-深色-1280x800-094805.png](screens/分组排序-主界面-深色-1280x800-094805.png)
- ![分组排序-右键菜单-1280x800-094806.png](screens/分组排序-右键菜单-1280x800-094806.png)
- ![分组排序-右键菜单-1280x800.png](screens/分组排序-右键菜单-1280x800.png)
- ![分组排序-拖拽插入线-1280x800-094806.png](screens/分组排序-拖拽插入线-1280x800-094806.png)
- ![分组排序-拖拽插入线-1280x800.png](screens/分组排序-拖拽插入线-1280x800.png)
- ![分组排序-搜索无匹配-1280x800-094806.png](screens/分组排序-搜索无匹配-1280x800-094806.png)
- ![分组排序-最小窗口-900x700-094806.png](screens/分组排序-最小窗口-900x700-094806.png)
- ![分组排序-最小窗口-900x700.png](screens/分组排序-最小窗口-900x700.png)
- ![分组排序-沙色-1280x800.png](screens/分组排序-沙色-1280x800.png)
- ![分组排序-沙色主题-1280x800-094805.png](screens/分组排序-沙色主题-1280x800-094805.png)
- ![分组排序-深色-1280x800.png](screens/分组排序-深色-1280x800.png)
- ![分组排序-空态-1280x800-094806.png](screens/分组排序-空态-1280x800-094806.png)
- ![分组排序-空态-1280x800.png](screens/分组排序-空态-1280x800.png)
- ![分组排序-错误态-1280x800.png](screens/分组排序-错误态-1280x800.png)
- ![分组排序-键盘焦点-1280x800-094806.png](screens/分组排序-键盘焦点-1280x800-094806.png)
- ![分组排序-键盘焦点-1280x800.png](screens/分组排序-键盘焦点-1280x800.png)
- ![同步向导-900-900x600-183111.png](screens/同步向导-900-900x600-183111.png)
- ![同步向导-Graphite-1280x800-093635.png](screens/同步向导-Graphite-1280x800-093635.png)
- ![同步向导-Graphite-1280x800.png](screens/同步向导-Graphite-1280x800.png)
- ![同步向导-Sand-1280x800-093635.png](screens/同步向导-Sand-1280x800-093635.png)
- ![同步向导-Sand-1280x800.png](screens/同步向导-Sand-1280x800.png)
- ![属性与权限-GetInfo对话框-1280x800-212451.png](screens/属性与权限-GetInfo对话框-1280x800-212451.png)
- ![广播输入横幅开启态-1280x800-121927.png](screens/广播输入横幅开启态-1280x800-121927.png)
- ![快捷命令面板-Graphite-1280x800-093635.png](screens/快捷命令面板-Graphite-1280x800-093635.png)
- ![快捷命令面板-Graphite-1280x800.png](screens/快捷命令面板-Graphite-1280x800.png)
- ![快捷命令面板-Sand-1280x800-093635.png](screens/快捷命令面板-Sand-1280x800-093635.png)
- ![快捷命令面板-Sand-1280x800.png](screens/快捷命令面板-Sand-1280x800.png)
- ![快捷命令面板列表态-1280x800-121927.png](screens/快捷命令面板列表态-1280x800-121927.png)
- ![打包应用-1.11.0冷启动-1280x800-173600.png](screens/打包应用-1.11.0冷启动-1280x800-173600.png)
- ![打包应用-1.11.1冷启动-1280x800-110001.png](screens/打包应用-1.11.1冷启动-1280x800-110001.png)
- ![打包应用-1.11.1冷启动-复验-1280x800-110511.png](screens/打包应用-1.11.1冷启动-复验-1280x800-110511.png)
- ![批量重命名预览-虚拟滚动800项-1280x800-100538.png](screens/批量重命名预览-虚拟滚动800项-1280x800-100538.png)
- ![批量重命名预览含冲突行-1280x800-131559.png](screens/批量重命名预览含冲突行-1280x800-131559.png)
- ![文件视图-列表隐藏列态-1280x800-155647.png](screens/文件视图-列表隐藏列态-1280x800-155647.png)
- ![文件视图-图标网格含缩略图-1280x800-155647.png](screens/文件视图-图标网格含缩略图-1280x800-155647.png)
- ![最小窗口-900x600-093833.png](screens/最小窗口-900x600-093833.png)
- ![最终-SSH隧道-1280x800-094531.png](screens/最终-SSH隧道-1280x800-094531.png)
- ![最终-亮色主题-1280x800-094531.png](screens/最终-亮色主题-1280x800-094531.png)
- ![最终-最小窗口-900x600-094531.png](screens/最终-最小窗口-900x600-094531.png)
- ![最终-服务器列表-1280x800-094530.png](screens/最终-服务器列表-1280x800-094530.png)
- ![最终-服务器表单-1280x800-094531.png](screens/最终-服务器表单-1280x800-094531.png)
- ![服务器列表-1280x800-093833.png](screens/服务器列表-1280x800-093833.png)
- ![服务器列表选中态-1024-1024x768-182802.png](screens/服务器列表选中态-1024-1024x768-182802.png)
- ![服务器列表选中态-最小窗口-900x700-182802.png](screens/服务器列表选中态-最小窗口-900x700-182802.png)
- ![服务器列表选中态-沙色-1280x800-182802.png](screens/服务器列表选中态-沙色-1280x800-182802.png)
- ![服务器列表选中态-深色-1280x800-182801.png](screens/服务器列表选中态-深色-1280x800-182801.png)
- ![服务器表单-1280x800-093833.png](screens/服务器表单-1280x800-093833.png)
- ![服务器表单跳板字段-1280x800-121927.png](screens/服务器表单跳板字段-1280x800-121927.png)
- ![校验和结果对话框-1280x800-131559.png](screens/校验和结果对话框-1280x800-131559.png)
- ![终端分屏-1024-1024x800-183111.png](screens/终端分屏-1024-1024x800-183111.png)
- ![终端分屏-1280-1280x800-183111.png](screens/终端分屏-1280-1280x800-183111.png)
- ![终端分屏-900-900x600-183111.png](screens/终端分屏-900-900x600-183111.png)
- ![终端搜索条增强-1280x800-111731.png](screens/终端搜索条增强-1280x800-111731.png)
- ![终端高亮-亮色主题-1280x800-173316.png](screens/终端高亮-亮色主题-1280x800-173316.png)
- ![终端高亮-最小窗口-900-900x700-173316.png](screens/终端高亮-最小窗口-900-900x700-173316.png)
- ![终端高亮-深色主题-1280x800-173316.png](screens/终端高亮-深色主题-1280x800-173316.png)
- ![设置-1280x800-093833.png](screens/设置-1280x800-093833.png)
- ![设置-关于-0.04-1280x800-190717.png](screens/设置-关于-0.04-1280x800-190717.png)
- ![设置-安全-按账号分别记录指纹-1280x800-193711.png](screens/设置-安全-按账号分别记录指纹-1280x800-193711.png)
- ![设置-快捷命令tab-1280x800-121927.png](screens/设置-快捷命令tab-1280x800-121927.png)
- ![设置-终端-1024-1024x768-183111.png](screens/设置-终端-1024-1024x768-183111.png)
- ![设置-终端-保持连接与会话日志-1280x800-111731.png](screens/设置-终端-保持连接与会话日志-1280x800-111731.png)
- ![设置-终端输出高亮-亮色-1280x800-173316.png](screens/设置-终端输出高亮-亮色-1280x800-173316.png)
- ![设置-终端输出高亮-深色-1280x800-173316.png](screens/设置-终端输出高亮-深色-1280x800-173316.png)
- ![设置关于-诊断与日志入口-1280x800-100538.png](screens/设置关于-诊断与日志入口-1280x800-100538.png)
- ![远端搜索-大数据集虚拟滚动-1280x800-094127.png](screens/远端搜索-大数据集虚拟滚动-1280x800-094127.png)
- ![远端搜索结果-1280x800-131559.png](screens/远端搜索结果-1280x800-131559.png)
- ![连接失败-诊断复制与日志入口-1280x800-093453.png](screens/连接失败-诊断复制与日志入口-1280x800-093453.png)
- ![长文本-1024x700-093833.png](screens/长文本-1024x700-093833.png)
- ![页签右键菜单-1280x800-111731.png](screens/页签右键菜单-1280x800-111731.png)

## 交付物（25 个）

| 文件 | 大小 |
|------|------|
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Electron Framework | 148.2MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework | 148.2MB |
| release/mac-arm64/Shelflux.app/Contents/Resources/icon.icns | 1.9MB |
| release/mac-arm64/Shelflux.app/Contents/Resources/app.asar | 5.3MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libvk_swiftshader.dylib | 15.9MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libGLESv2.dylib | 6.9MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib | 2.0MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/icudtl.dat | 10.0MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/hi.lproj/locale.pak | 1.2MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/bn.lproj/locale.pak | 1.2MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/th.lproj/locale.pak | 1.1MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/resources.pak | 5.5MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/te.lproj/locale.pak | 1.3MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/ml.lproj/locale.pak | 1.4MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/ta.lproj/locale.pak | 1.4MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/kn.lproj/locale.pak | 1.4MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/gu.lproj/locale.pak | 1.2MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/mr.lproj/locale.pak | 1.2MB |
| release/mac-arm64/Shelflux.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/el.lproj/locale.pak | 1.0MB |
| release/Shelflux-0.04-arm64.zip | 93.8MB |
| release/Shelflux-0.04-arm64.dmg | 98.8MB |
| release/Shelflux-0.03-arm64.zip | 93.8MB |
| release/Shelflux-0.03-arm64.dmg | 98.8MB |
| build/icon.icns | 1.9MB |
| out/renderer/assets/index-CcJb0qXf.js | 1.2MB |

## 备注

（无）
