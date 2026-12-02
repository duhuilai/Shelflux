# Shelflux v1.1.0 · 新 UI 视觉设计说明

> 美工产出 · 2026-11-10 · 对应 `.devflow/design.md`「增补设计 · 对标 Xshell / Transmit 功能轮（v1.1.0）」
> 本文档只定义视觉与交互形态，不含应用代码实现。高保真示意见 `.devflow/mockups/`（同步向导、快捷命令面板），截图证据见 `.devflow/screens/`。
> 令牌唯一来源：`src/styles/global.css`（Graphite / Midnight / Sand / Nord + 跟随系统）。**不引入任何新色值、新字体、新圆角。**

---

## 一、视觉基线摘要

### 1.1 基调

克制、专业、轻量（Linear 深色层次 + Raycast 工具栏密度 + Transmit 双栏）。蓝色只用于主操作与选中态；危险用珊瑚红；警告用琥珀；成功用薄荷。不堆阴影渐变，新界面阴影最多 1 层（模态 `--shadow-lg`、浮层 `--shadow`）。

### 1.2 令牌速查（新 UI 统一引用）

| 类别 | 令牌 | 用法约定 |
|------|------|----------|
| 页面底 / 深层底 | `--bg` / `--bg-deep` | 主区底 / 终端与页签栏底 |
| 面板 / 行 hover /  pressed | `--surface` / `--surface-2` / `--surface-3` | 三级递进，禁止跳级 |
| 浮层底 | `--elevated` | 模态、菜单、⌘K 面板、QuickLook |
| 遮罩 | `--overlay` | 模态遮罩，沿用 `.modal-overlay` |
| 分隔线 / 强分隔 | `--line` / `--line-strong` | 1px；边框默认 `--line`，浮层边框 `--line-strong` |
| 正文 / 辅助 / 弱化 | `--text` / `--text-2` / `--text-3` | **新 UI 可读辅助文字一律 `--text-2`**；`--text-3` 仅用于 placeholder、装饰、`--bg/--bg-deep` 上的非关键 meta（见 1.4） |
| 主操作填充 | `--accent`(+`--accent-2` 渐变) + `--on-accent` | 沿用 `.btn.primary`，白字对比 5.17:1（四主题实测） |
| 选中 / hover 底 | `--accent-soft` | 列表选中、菜单 hover、toggle 开启底 |
| 危险 / 警告 / 成功 | `--coral` / `--amber` / `--mint`（各配 `*-soft` 底） | 文字用法受 1.4 主题规则约束 |
| 圆角 | `--radius-xs:6` / `--radius-sm:8` / `--radius:12` / `--radius-lg:14` | 小控件 6、按钮输入 8、卡片菜单 12、模态浮层 14 |
| 间距 | 4 / 8 / 12 / 16 / 24 / 32 | 新布局严格 4 倍数；工具栏 `8px 12px`、模态 body `16px`、组间 `16px`、区块间 `24px` |
| 字号（新 UI 阶梯） | 12 / 12.5 / 13 / 14 / 16 / 20 | meta·标签 12，按钮 12.5，正文·列表 13，模态标题 14，分区标题 16，空态标题 20。**新界面不再新增 <12px 字号**（既有 10/11px badge 保留不扩散） |
| 字体 | `--font-ui` / `--font-mono` | 路径、命令、计数、速率一律 `--font-mono` + `font-variant-numeric: tabular-nums` |
| 动效 | 150–200ms · `var(--ease)` | 沿用全局 `prefers-reduced-motion` 降级（global.css 已含） |
| 图标 | 线性 SVG，`stroke=currentColor`，stroke-width 1.8–2.2，尺寸 12/14/16 | 与 TabBar/Sidebar 现有图标同语言；**新 UI 禁止 emoji**（既有 🗑/+ 建议顺手替换为线性 SVG，非强制） |

### 1.3 通用控件规格（新界面共用，先于各节定义）

| 控件 | 规格 | 状态 |
|------|------|------|
| 图标按钮 `.icon-btn` | 28×28（紧凑 24×24），radius 6，图标 14，色 `--text-2` | hover：bg `--surface-2` 色 `--text`；按下：bg `--surface-3`；focus-visible：`0 0 0 2px var(--bg), 0 0 0 4px var(--accent)`（同 `.btn`）；disabled：opacity .4 + not-allowed；toggle 开启：bg `--accent-soft` + 图标 `--accent`（图形对比 ≥3:1 即可） |
| 按钮 | 复用 `.btn` / `.btn.sm` / `.primary` / `.ghost` / `.outline` / `.danger` | 八态沿用 global.css，不另造按钮体系 |
| 输入框 | 复用全局 input 样式（bg `--bg`、边框 `--line`、radius 8、focus `--accent` + 3px `--accent-soft`） | 校验错误：边框 `--coral` + 下方 12px 错误文案（发生了什么+怎么办） |
| 分段选择 `.seg` | 容器 bg `--surface-2` radius 8 padding 2；选项 24/28 高 radius 6 | 选中：bg `--elevated` + `--shadow-sm` + 色 `--text`（图形类）或 bg `--accent-soft` + 链接色（文字类）；其余同图标按钮 |
| 列表行 | 高 32（紧凑）/ 40（⌘K）；padding `0 12px`；gap 8；radius 8 | hover `--surface-2`；选中 `--accent-soft`；focus-visible 同按钮 ring（inset） |
| 徽标 chip | 沿用 `.badge`（10px 既有）；新 chip 用 12px + `*-soft` 底 + 语义色文字 | 计数 chip 数字用 mono tabular |
| 横幅 banner | 高 32–36，padding `0 12px`，左 3px 语义色条（同 toast），底 `*-soft` | 进入 160ms 下滑；可关闭按钮右置 |
| 空态 | 沿用 `.empty-state` 结构：图标 40（`--text-3`）→ 标题 16 `--text` → 说明 13 `--text-2`（max-width 320）→ **主/次动作按钮** | 任何空态必须带下一步动作 |
| 加载 | 14px spinner（2px `--line-strong` 环 + `--accent` 弧，0.8s 线性）；长任务用 `.progress-bar` indeterminate；状态点用 `.status-dot.connecting` pulse | 禁止整页白屏等待 |
| 键盘提示 kbd | 12px mono，bg `--surface-2`，边框 `--line`，radius 4，padding `0 4px` | 仅提示，不可点击 |

### 1.4 五主题适配规则（对比度实测，WCAG 相对亮度法）

实测关键对比度（正文需 ≥4.5:1）：

| 组合 | Graphite | Midnight | Sand | Nord |
|------|----------|----------|------|------|
| `--text` / surface | 13.94 | 15.56 | 17.34 | 8.73 |
| `--text-2` / elevated | 6.11 | 6.62 | 7.63 | 7.45 |
| `--text-3` / elevated | **4.27 ✗** | 4.66 | 5.48 | 4.81 |
| `--on-accent` / accent（主按钮） | 5.17 | 5.17 | 5.17 | 5.17 |
| `--accent` 做小字 / surface | **3.19 ✗** | **3.45 ✗** | 5.12 ✓ | **1.95 ✗** |
| `--coral` 做小字 / surface | 6.13 | 6.63 | 6.23 | **2.46 ✗** |
| `--amber` 做小字 / surface | 9.89 | 10.69 | 4.98 | 6.44 |
| `--mint` 做小字 / surface | 8.59 | 9.29 | 5.44 | 4.94 |

由此得出**强制规则**（全部使用既有令牌，不新增色）：

1. **辅助文字**：surface/elevated 上的可读 meta、说明、计数一律 `--text-2`。`--text-3` 只出现在 `--bg/--bg-deep` 底（Graphite 5.23:1 ✓）或 placeholder/装饰。
2. **链接/可点小字**（面包屑除外，既有不动）：Graphite/Midnight 用 `--blue`（6.49 / 9.90）；Sand 用 `--accent`（5.12）；Nord 用 `--cyan`（5.03）。实现建议：新增语义变量 `--link` 在四主题块内分别指向上述既有令牌（这是变量别名，不是新色）。
3. **危险小字**：Graphite/Midnight/Sand 用 `--coral`；**Nord 用 `--text` 文字 + `--coral` 图标/左条**（Nord coral 仅用于图形、边框、≥18px 大字）。建议语义变量 `--danger-text` 同理别名化。
4. **主色填充按钮**四主题统一 `--accent` + `--on-accent`（5.17:1），不用改。
5. **选中/hover 底**统一 `--accent-soft`；Sand 下 soft 透明度已调低（0.1），选中行文字仍用 `--text` 保证 17:1。
6. 图标/toggle 开启态可用 `--accent`（非文字，≥3:1 即可：Graphite 3.19 ✓、Nord 1.95 ✗ → **Nord 的 toggle 开启图标改用 `--cyan`**，与 `--link` 同策略）。
7. 新 UI 交付前必须在 Sand 与 Nord 各截一张图核对（Sand 防浅底浅字，Nord 防语义色发闷）。
8. **危险主按钮**（同步含删除执行等）：底 `--coral` + 文字 `--on-danger`。实测 `--text-inverse` 深蓝字在 Graphite/Midnight coral 上 5.97:1、Sand 白字 6.29:1 ✓；Nord coral 太闷（白字 4.09 ✗）→ Nord 下改为 `--coral-soft` 底 + `--coral` 边框 + `--text` 文字。
9. **本轮允许新增的 CSS 变量仅 3 个别名**（指向既有令牌，非新色）：`--link`（G/M=`--blue`，Sand=`--accent`，Nord=`--cyan`）、`--danger-text`（G/M/Sand=`--coral`，Nord=`--text`）、`--on-danger`（G/M/Sand=`--text-inverse`，Nord=`--text`）。

### 1.5 通用八态定义（各节只写差异）

| 态 | 通用表现 |
|----|----------|
| default | 按各节规格 |
| hover | 背景三级递进 surface→2→3；图标按钮 text-2→text；150ms |
| active |  pressed= surface-3；toggle/选中= accent-soft + 语义图标色 |
| focus-visible | 按钮/行：`0 0 0 2px var(--bg), 0 0 0 4px var(--accent)`；输入：既有 focus ring；菜单项同按钮 |
| disabled | opacity .4 + cursor not-allowed；**必须附 title 说明原因**（如「没有可用的终端」） |
| loading | spinner / indeterminate progress / pulse 点；操作按钮变 disabled+spinner，文案不变 |
| empty | `.empty-state` + 下一步动作按钮；搜索无结果单独文案「没有匹配项，换个关键词试试」+「清除搜索」 |
| error | 语义色图标 + `--danger-text` 文案（发生了什么+怎么办）+ 重试/关闭动作；行内错误不阻断其他区域 |

---

## 二、逐界面设计

### 2.1 快捷命令面板（⌘K）

**入口**：⌘K / Ctrl+K；侧边栏底部「快捷命令」图标按钮（与隧道/设置同排）。
**形态**：Raycast 式居中浮层，顶部 12vh，宽 560（max `calc(100vw - 40px)`），max-height `min(480px, 70vh)`；bg `--elevated`，边框 `--line-strong`，radius 14，`--shadow-lg`；进入 180ms modal-in。

```
┌──────────────────────────────────────────────┐
│ 🔍(svg) 搜索或输入命令名…              [esc] │ 44px 行，input 14px 无边框
├──────────────────────────────────────────────┤
│ ▸ 查看磁盘空间        df -h            [⏎] │ 40px 行：名 13 + 预览 mono 12 text-2
│   清理 journal 日志   journalctl --vac…  ✎ 🗫 │ ← hover 行尾出现 编辑/删除 icon-btn
│   重启 nginx          sudo systemctl…       │ ← 选中行 accent-soft
├──────────────────────────────────────────────┤
│ [+ 新建]  [管理…]   ↑↓ 选择 · ⏎ 发送 · ⌘E 编辑 │ 36px footer，kbd 提示 12
└──────────────────────────────────────────────┘
```

- 行结构：左 名称 13 `--text`（ellipsis）→ 中 内容预览 `--font-mono` 12 `--text-2`（flex:1 min-width:0 ellipsis）→ 右 发送 icon-btn（回车图标，24×24）。`appendNewline=false` 的命令在预览尾加 chip「无换行」12。
- **一键发送**：选中行 ⏎ 或点击行尾发送按钮 → 关闭面板 + toast.success「已发送到 <页签名>」；发送到**当前活动终端**，无活动终端时发送按钮 disabled + title「没有可用的终端」。
- **CRUD**：行 hover/选中显示 ✎（编辑）🗫（删除，线性 svg）；删除走 `askConfirm`（danger）。新建/编辑打开**内联编辑器**（替换列表区，高约 200）：名称 input（13）→ 内容 textarea（mono 12，min-height 84，同 server-form）→ checkbox「发送后追加换行」（默认开）→ 右对齐 [取消][保存 primary]。保存校验：名称/内容非空，行内错误文案。
- footer：[+ 新建]（btn sm）[管理…]（btn sm ghost → 打开设置·快捷命令分区）；右侧 kbd 提示。
- 搜索：名称+内容模糊匹配，200ms  debounce；无结果空态见通用规则。

**尺寸/间距**：面板 padding 0；搜索行 padding `0 16px` gap 12；列表 padding `8px`，行 radius 8；footer padding `8px 12px`，border-top `--line`，bg `--surface`。
**五主题**：浮层 `--elevated`；预览文字 `--text-2`（规则 1.4-1）；选中行 `--accent-soft` + 名称 `--text`；发送图标开启色按 1.4-6。
**八态差异**：loading=设置异步读取时列表区 3 行骨架（surface-2 条 pulse）；empty=图标+「还没有快捷命令」+「把常用命令存起来，⌘K 一键发送」+[创建第一条命令 primary]；error=发送失败 toast.error「发送失败：<原因>。请确认终端已连接后重试」，面板不关闭；disabled=无终端时发送按钮。

### 2.2 同步向导（模态三步）

**形态**：复用 `.modal`，宽 720（max `calc(100vw - 40px)`），height `min(600px, calc(100vh - 48px))`；header 14px 标题「文件夹同步」+ 右侧步骤指示器；body flex:1 overflow auto；footer 复用 `.modal-footer`。
**步骤指示器**：header 内右置，三步 `1 方向与目录 — 2 比较预览 — 3 执行`；当前步=accent 圆点 18 + 文字 `--text` 12；完成步=mint 勾；未到步=`--text-3`（header 底是 elevated → 改用 `--text-2`，规则 1.4-1）；连接线 16px `--line-strong`。

**Step 1 · 方向与目录**

```
方向  [ 本地 → 远端 ]  [ 远端 → 本地 ]        ← seg 两选，箭头 svg
本地目录  [/Users/me/site            ] [浏览…]
远端目录  [/var/www/site             ]        ← mono input
删除策略  (•) 不删除目标多余文件
          ( ) 镜像删除目标多余文件 ⚠ 不可恢复   ← 选中时整行 coral-soft 底
增量说明  按修改时间 + 大小比较，只传输有变化的文件   ← 12 text-2
──────────────────────────────────────────────
                        [取消]  [比较预览 →]
```

- 方向 seg 高 40（同 `.seg-grid .btn`），选中 primary 渐变；切换方向时两个目录值互换。
- 目录 input mono 12.5；本地行尾 [浏览…]（btn sm outline，调系统目录选择）；远端无浏览。
- 删除策略 radio 组 gap 8；选「镜像删除」时该行 bg `--coral-soft` radius 8 padding `8px 12px` + 警告图标 `--coral` + 文案 `--danger-text`。
- [比较预览] 两目录非空才可点（disabled + title「请先填写两侧目录」）。

**Step 2 · 比较预览**（高保真示意 `mockups/sync-wizard.html` 即此步）

```
[＋ 新增 12] [～ 更新 5] [－ 删除 3] [＝ 跳过 128]   ← chip：mint-soft/amber-soft/coral-soft/surface-2
┌ ⚠ 将删除远端 3 个文件，此操作不可恢复。        ┐ ← banner coral-soft，仅镜像删且删除>0
│   [✓] 我已核对删除清单                        │ ← checkbox 勾选后才可执行
└──────────────────────────────────────────────┘
│ ＋ assets/app.js        12.4 KB   本地较新    │ 32px 行：类型图标+路径 mono 12 ellipsis+meta 12 text-2
│ ～ index.html            3.1 KB   大小不同    │
│ － old/logo.png          8.2 KB   仅目标存在   │ ← 删除行图标 coral，路径 --danger-text
──────────────────────────────────────────────
              [← 上一步]  [开始同步（含 3 项删除）]
```

- 清单 VirtualList 行高 32；类型图标：＋ mint / ～ amber / － coral（线性 svg 14）；meta 右对齐 `--text-2`。
- 删除行：bg `--coral-soft`（整行淡底）+ 路径 `--danger-text`。
- 无删除时不显示 banner；执行按钮 primary「开始同步」。有删除时按钮变 `.btn.danger`「开始同步（含 N 项删除）」且 checkbox 未勾选 disabled。
- 清单为空（完全一致）：空态「两侧已一致，无需同步」+[完成]。
- loading（扫描中）：indeterminate progress + 「正在比较… 已扫描 N 个文件」mono 计数；可取消。

**Step 3 · 执行进度**

- 顶部总进度 `.progress-bar`（3px）+ 统计行 12：`完成 8/20 · 失败 1 · 速度 1.2 MB/s`（mono tabular）。
- 逐条列表行 32：状态图标（✓ mint / spinner accent / ✗ coral）+ 路径 + 右侧状态文案；失败行展开第二行 12 `--danger-text` 错误原因 + [重试] btn sm。
- footer：执行中 [取消同步]（ghost，点击 askConfirm「停止后已完成部分保留」）；结束后 [关闭] primary + 有失败时 [重试失败项]；全部成功进度条变 `.success`。
- error：整体失败（如连接断开）banner coral「同步中断：<原因>。检查连接后可重试」+[重试]。

**五主题**：chip/行底全用 `*-soft`；删除文字按 1.4-3；步骤指示器文字 `--text-2`。
**八态差异**：empty=Step1 未填目录（按钮 disabled+title）/ Step2 无差异；loading=扫描 indeterminate；error=可读+重试；disabled=未勾选确认/目录为空。

### 2.3 终端分屏

**入口**：终端工具栏右侧新增分屏 icon-btn（16px 分屏 svg）→ 下拉菜单（复用 `.context-menu`）：[垂直分割（左右）] [水平分割（上下）] [关闭当前 pane]。快捷键 ⌘D / ⌘D。
**pane 结构**：每个 pane 自带**紧凑工具条**（高 32，padding `0 12px`，bg `--surface`，border-bottom `--line`）：status-dot + 主机名 12 `--text-2` ellipsis + flex + 广播小点（若开启，amber）+ pane 关闭 icon-btn（18×18，×）。pane 体沿用 term-shell（bg `--bg-deep`）。

```
┌ 工具栏（页签级，既有）────────────────────────┐
├───────────────────────┬───────────────────────┤
│ ● web-01          ×   │ ● db-01           ×   │ 32px pane 工具条
│ (终端内容)            ┊ (终端内容)            │
│                       ┊                       │
└───────────────────────┴───────────────────────┘
        分割线：可见 1px --line-strong，命中区 4px
```

- **焦点指示**：聚焦 pane 工具条 bg `--surface` + 主机名 `--text` + 工具条顶部 2px `--accent` 条；非聚焦 pane 工具条 bg `--bg-deep` + 主机名 `--text-2` + 内容区 opacity 1（**不降透明度**，终端可读性优先）。点击 pane 任意处或 ⌘[/⌘] 切换焦点。
- **分割线**：可见 1px `--line-strong`，拖拽命中 4px（hover 时 `--accent-soft`），cursor col-resize / row-resize；拖拽时显示 mono 12 比例气泡（可选）。
- **关闭**：聚焦 pane 的 × 常显，其余 hover 显示；关闭最后一个 pane = 关闭页签（走既有确认）。
- **降级策略**：pane 最小宽 280 / 最小高 160。窗口宽 <900 或分割后任一侧 < 最小值时，菜单项 disabled + title「窗口太小，无法继续分割」；已存在的分屏在窗口缩小时保持比例、允许低于最小值但不再新增分割。
- pane 级错误：复用既有重连遮罩，**只覆盖该 pane**；其余 pane 不受影响。

**间距/字号**：pane 间分割 4px 命中区；工具条 gap 8；主机名 12。
**五主题**：焦点条 `--accent`（图形）；非聚焦工具条 `--bg-deep` 上文字可用 `--text-2`（≥5:1）。
**八态差异**：loading=新 pane 连接中（status-dot.connecting + 既有连接动画）；error=pane 内遮罩；disabled=最小窗口菜单项；empty 不适用。

### 2.4 终端搜索条增强

沿用既有搜索条位置（工具栏下，bg `--surface`，border-bottom `--line`，padding `8px 12px`，gap 8），一行排布：

```
[搜索终端输出…        ]  3/17  [∧][∨] │ [Aa][.*] │ [×]
 input flex max360      mono12  24×24   toggle24   24×24
```

- 匹配计数：`--font-mono` 12 tabular，min-width 56，右对齐；`当前/总数`；0 匹配时 `0/0` + `--danger-text`；搜索中 `…`。
- 上一个/下一个：24×24 icon-btn（chevron svg），title「上一个 (Shift+Enter)」「下一个 (Enter)」；无匹配时 disabled。
- 开关：`Aa`（区分大小写）`.*`（正则）24×24 toggle，文字 12 mono；开启=accent-soft 底 + `--accent` 字（图形化字符，Nord 改 `--cyan`，规则 1.4-6）+ aria-pressed。
- 分隔：1px `--line` 竖线，高 16，margin `0 4px`。
- 正则非法：input 边框 `--coral` + 计数位显示「正则无效」12 `--danger-text`（title 给具体错误）。
- 900px 降级：input `min-width:120px; flex:1`，固定部分合计约 250px，不溢出不换行。
- 键盘：Enter 下一个 / Shift+Enter 上一个 / Esc 关闭并清除高亮（既有行为保留）。

**五主题**：计数 `--text-2`（surface 底）；toggle 见上。
**八态差异**：loading=计数 `…`；empty=0/0；error=正则无效；disabled=无匹配时导航按钮。

### 2.5 广播输入指示

**开启确认**：首次开启走 `askConfirm`「广播输入会把你的按键同时发送到全部 N 个打开的终端。确定开启？」（默认关闭）。
**横幅**：开启后终端区顶部（页签级工具栏之下、pane 之上）通栏 banner，高 32：

```
┃ ⚠ 广播输入已开启 · 按键将同步发送到 3 个会话        [关闭广播] ┃
  amber 左条3px + amber-soft 底 + 警告svg amber + 文字 --text 12.5
```

- 左 3px `--amber` 条（同 toast 结构）；底 `--amber-soft`；文字 `--text`（四主题 ≥8:1）；会话数 mono。
- 右 [关闭广播] btn sm outline，一键关闭，横幅 160ms 收起。
- 工具栏广播 toggle 同步变开启态（amber-soft 底 + amber 图标）；每个 pane 工具条出现 amber 小点（6px）。
- 多 pane 时横幅只出现一次（页签级），不重复。
- **不用 coral**：广播是「警示」不是「错误」，amber 语义正确且四主题对比达标。

**八态差异**：default=关闭（无横幅）；active=开启（横幅+toggle+pane 点）；hover=关闭按钮；focus-visible=同按钮；disabled=仅 1 个会话时 toggle disabled + title「至少打开两个终端才能广播」；loading/error/empty 不适用。

### 2.6 页签右键菜单与固定/颜色标记

**菜单**（复用 `.context-menu`，min-width 188）：

```
重命名
固定页签 / 取消固定        ← 固定后文案切换
颜色标记  ▸               ← submenu：● 蓝 ● 薄荷 ● 琥珀 ● 珊瑚 ● 紫 ● 青 / 无颜色
──────────
关闭
关闭其他
关闭右侧全部
```

- 颜色 submenu：16px 圆点横排（gap 8，padding `8px 10px`），色值取既有令牌 `--accent --mint --amber --coral --violet --cyan`；当前色外圈 2px `--text` ring + 勾；「无颜色」= 虚线圆 + 文字 12。
- 重命名：行内 input 替换 tab-title（既有 askPrompt 亦可），Enter 确认 Esc 取消。
- **固定（pin）**：固定页签移到列表最左；形态收缩为 icon-only：kind 图标 + pin 图标 10（`--text-2`），宽 44，无标题无关闭按钮（title  tooltip 显示全名）；右键可取消固定。拖拽排序时固定区与自由区以 1px `--line-strong` 分隔，固定页签不可拖出固定区。
- **颜色标记位置**：页签**顶部 2px 色条**（left:0 right:0 top:0，色=所选令牌），与底部 active 渐变条不冲突；未激活页签色条 opacity .8，激活 1。kind-dot 保留不变。
- 拖拽排序：拖动中页签 opacity .5 + 目标位 2px `--accent` 竖线指示。

**五主题**：色条直接用令牌原色（图形 ≥3:1，Nord coral 2.46 仅作装饰条可接受，不承载文字）；pin 图标 `--text-2`。
**八态差异**：hover/active 沿用 `.tab`；disabled=「关闭其他」仅 1 页签时；颜色菜单 focus-visible 同菜单项；loading/error/empty 不适用。

### 2.7 传输队列增强

沿用既有队列形态（头 36px + body 148px，bg `--surface`）。增量：

- **头部限速指示**：标题后 chip（gauge svg 12 + `512 KB/s` mono 12 `--text-2`，bg `--surface-2` radius 99 padding `0 8px`），仅 speedLimitKBs>0 显示；点击 → 打开设置·文件传输。0=不限时不显示。
- **行内暂停/恢复**：running 行在 × 前加 24×24 icon-btn：暂停（双竖线 svg）；paused 行：恢复（三角 svg）+ 状态文案「· 已暂停」`--amber`；queued 行「· 排队中」`--text-2`。
- 行状态色：running=accent 进度条；paused=进度条保持但降 opacity .5 + amber 文案；done=mint；error=coral + 续传按钮（既有）。
- **持久化恢复提示**：启动时若有未完成任务，队列自动展开，body 顶部 banner（高 32，bg `--surface-2` + 左 3px `--accent`）：「已恢复上次退出的 N 个未完成任务」+ [全部恢复 btn sm primary] [清空 btn sm ghost]；处理后 banner 消失。
- 头部「全部暂停」对 running+queued 生效；存在 paused 时变「全部恢复」。
- 900px：行内 meta（大小/速度）保留 min-width，文件名 flex ellipsis（既有已做）。

**五主题**：paused 文案 amber 四主题达标；banner 文字 `--text`。
**八态差异**：loading=恢复中 spinner；empty=队列无任务时整体不渲染（既有）；error=恢复失败转 error 行 + 续传；disabled=暂停按钮对 done/error 行不渲染。

### 2.8 SFTP 视图切换与工具栏新按钮

**页签级工具栏**（`.panel-chrome toolbar-row`）右侧、书签按钮前插入：

```
… [同步] [远端搜索] │ [≡][][≣] │ [书签▾]
   btn sm outline   icon-btn    seg 三选
```

- [同步]：btn sm outline + sync svg 14 + 文字「同步」→ 打开同步向导（2.2），方向默认 本地→远端、目录预填当前双栏路径。
- [远端搜索]：icon-btn（search svg）→ 工具栏下方展开搜索行（同终端搜索条形态）：input「远端文件名模式（如 *.log）」+ 深度 select（1/3/5/不限，默认 3）+ [搜索 primary sm] [取消 ghost sm]；结果以临时列表替换远端面板内容，行尾 [跳转] [下载] icon-btn；可取消（搜索中按钮变 spinner+「取消」）。
- **视图 seg**（≡ 列表 / ⊞ 图标网格 / ≣ 详细列）：24×24 三选，容器 surface-2 radius 8；**作用于双栏两侧**（统一切换，状态持久化到 settings）；切换保持排序与选择。
  - 列表＝现有表格隐藏「类型/权限」列（行高 28 不变）；
  - 详细列＝现有完整表格（默认，零回归）；
  - 图标网格＝cell 96×96（缩略图 64×64 radius 8 + 名称 12 两行 line-clamp-2），gap 8，padding 12，VirtualList 改网格行高 112。
- **缩略图三态**：加载=bg `--surface-2` + pulse 占位（64×64 radius 8）；成功=object-fit cover；失败/非图片=文件类型线性图标 28 `--text-3` 居中 + title「缩略图不可用」；**失败不重试风暴**，缓存失败标记。
- 面板级工具栏（每栏搜索框那行）不再加按钮，避免拥挤。

**五主题**：seg 选中图标 `--accent`（Nord `--cyan`）；网格名称 `--text`，meta `--text-2`。
**八态差异**：loading=远端搜索 indeterminate + 已找到 N；empty=搜索无结果空态+[清除搜索]；error=搜索失败 banner「搜索失败：<原因>。检查连接后重试」；disabled=未连接时同步/搜索 disabled+title。

### 2.9 QuickLook 预览浮层

**触发**：SFTP 选中文件按空格；右键菜单加「预览」。
**形态**：居中浮层（`.modal` 变体），宽 `min(860px, 80vw)`，max-height 80vh；bg `--elevated` radius 14 `--shadow-lg`；遮罩 `--overlay`。

```
┌ [文件icon] photo.png  2.4 MB · 2026-11-09      [用默认应用打开] [×] ┐ 44px header
│                                                                    │
│                     (图片 contain / 文本 mono)                      │ body bg --bg-deep
│                                                                    │
└────────────────────────────────────────────────────────────────────┘
```

- header：名称 13 ellipsis + meta 12 `--text-2`；右 [用默认应用打开] btn sm outline + × icon-btn。
- 图片：bg `--bg-deep`，object-fit contain，padding 16；加载中 spinner 居中。
- 文本：`--font-mono` 12，padding 16，pre-wrap，overflow auto；**大文件只读头部 256KB**，footer 提示条 12 `--text-2`「仅显示前 256 KB，完整内容请用默认应用打开」。
- 其他类型：空态形态（图标 40 + 「该类型暂不支持内置预览」+ [用系统 QuickLook 打开 primary]（qlmanage）+ [用默认应用打开 outline]）。
- **关闭**：Esc / 空格 / 点击遮罩 / ×；关闭后焦点回文件列表。
- 左右方向键切换同目录上/下一个文件（可选增强，header 加 ‹ › icon-btn）。

**五主题**：文本底 `--bg-deep` 上文字 `--text`（四主题 ≥13:1）；meta `--text-2`。
**八态差异**：loading=spinner；error=「预览失败：<原因>」+[重试]+[用默认应用打开]；empty=空文件「文件为空」；disabled 不适用。

### 2.10 设置新分区

沿用既有设置模态（640×500，顶部 tab 下划线式）。**不新增顶层 tab 超过 6 个**：终端/文件传输 tab 内扩展 + 新增「快捷命令」tab（顺序：外观 / 终端 / 文件传输 / 快捷命令 / 安全 / 关于）。

**终端 tab 增补**（既有字体/颜色组之后，组间 gap 14，标签 12 `--text-2` marginBottom 6）：

```
光标样式   [█ 块] [＿ 下划线] [│ 条]        ← seg 三选，字形即预览
配色方案   [Graphite 默认 ▾]               ← select，预设含 ANSI 16 色
保持连接   间隔 [10] 秒   重试 [6] 次       ← number 宽 80；hint「0 = 禁用」12 text-2
[✓] 断线自动重连
会话日志   [✓] 自动记录所有会话
           目录 [/Users/me/Library/Logs/Shelflux] [浏览…]
```

**文件传输 tab 增补**：

```
限速       [0] KB/s   hint「0 = 不限速」
[✓] 传输完成时系统通知    [✓] 提示音（通知关闭时 disabled）
```

**快捷命令 tab**（CRUD 管理主阵地）：

- 顶部 [+ 新建命令 primary sm]；列表行 40（同 ⌘K 行：名 13 + 预览 mono 12 text-2 + 「无换行」chip + ✎/🗫 icon-btn）。
- 编辑/新建＝内联编辑器卡片（bg `--surface` 边框 `--line` radius 12 padding 12，同 2.1 编辑器字段）。
- 空态：「还没有快捷命令」+「新建第一条」primary；说明「在终端里按 ⌘K 快速发送」。
- 与 ⌘K 面板数据同源（settings.quickCommands），任一处修改即时同步。

**五主题**：全部既有表单令牌；hint `--text-2`（规则 1.4-1）。
**八态差异**：disabled=提示音随通知联动、浏览按钮随自动日志联动；error=目录不存在行内「目录不存在，请先创建或更换路径」；loading=保存即时，无；empty=快捷命令空态。

### 2.11 批量重命名对话框

**形态**：`.modal` 宽 640，height `min(560px, calc(100vh - 48px))`；header「批量重命名（N 个文件）」。

```
模式  [查找替换] [正则] [前后缀]            ← seg
查找  [____________]  替换为 [____________]  ← mono input，正则模式占位符变「如 ^IMG_(\d+)」
[✓] 区分大小写   （正则模式额外 [✓] 多行）
── 预览（M 项可执行，K 项冲突跳过）──────────
│ IMG_001.jpg  →  2026-11-09_001.jpg        │ 32px 行：旧名 text-2 → 新名 text
│ IMG_002.jpg  →  ⚠ 2026-11-09_001.jpg 冲突 │ ← 冲突行 coral-soft 底 + 新名 --danger-text
──────────────────────────────────────────────
                    [取消]  [重命名 M 项]
```

- 预览实时（200ms debounce）；旧名 ellipsis + title 全名；箭头 svg 12 `--text-3`（elevated 底 → 用 `--text-2`）。
- 冲突检测：新名重复 / 与未选中文件重名 / 非法字符；冲突行整行 `--coral-soft` + ⚠ svg + title 原因；**冲突项自动跳过不执行**，banner（coral-soft）「K 项冲突已跳过：新名称重复或含非法字符」。
- 执行按钮 primary「重命名 M 项」，M=0 disabled；执行中 spinner；逐条失败行转 error + 原因，footer [重试失败项]。
- 正则非法：替换输入边框 coral + 行内「正则无效：<原因>」。
- 前后缀模式：查找/替换两输入变「添加前缀」「添加后缀」。

**五主题**：冲突文字按 1.4-3；旧名 `--text-2`。
**八态差异**：empty=未选中文件时入口 disabled（菜单项 title「先选择文件」）；loading=执行中；error=正则无效/执行失败；disabled=M=0。

### 2.12 会话日志指示

**位置**：终端页签级工具栏右侧（搜索按钮旁）icon-btn（录制圆点 svg 14）。

- 关闭态：ghost，`--text-2`，title「记录会话日志」。
- 开启态：图标变 **coral 实心圆点 8px + pulse**（复用 status-dot 语言）+ 文字「记录中」12 `--danger-text`（Nord 规则 1.4-3）；title「正在记录到 <文件名>」。
- 点击开启 → 直接开始（非破坏性）；点击开启态 → 菜单（`.context-menu`）：[停止记录] [导出滚屏为 .txt] [打开日志目录]。
- 自动日志（设置开启）时：新会话自动进入开启态，无需手动。
- 导出：调系统保存对话框，成功 toast「已导出 <文件名>」；失败 toast.error「导出失败：<原因>。请检查目录权限后重试」。
- 多 pane：日志按 pane 独立记录，工具栏指示反映**聚焦 pane** 的状态；菜单内标注当前 pane 主机名。

**五主题**：coral 点为图形（Nord 可用）；文字按 1.4-3。
**八态差异**：active=记录中；hover=菜单/按钮；disabled=未连接时；error=写入失败 toast + 指示变 error 点（coral 常亮不 pulse）+ title 原因；loading=导出中 spinner；empty 不适用。

---

## 三、开发实现注意事项

1. **复用优先**：按钮/输入/模态/菜单/toast/进度条/状态点/空态全部复用 global.css 既有类（`.btn .modal .context-menu .toast .progress-bar .status-dot .empty-state .badge`）。新组件类名建议前缀：`qc-`（快捷命令）、`sync-`（同步）、`pane-`（分屏）、`ql-`（QuickLook）、`rename-`（重命名）。**不要另造第二套按钮/模态体系。**
2. **语义色别名**：在 global.css 四主题块内新增 `--link`、`--danger-text`、`--on-danger` 三个**别名变量**（指向既有令牌，见 1.4），新 UI 文字一律走别名；这是本轮唯一允许新增的 CSS 变量，且不得引入新色值。
3. **对比度红线**：surface/elevated 上可读辅助文字用 `--text-2`；Nord 的 coral 小字、暗主题的 accent 小字一律按 1.4 替换。交付前 Sand + Nord 各截图核对。
4. **布局红线**：所有 flex 子项 `min-width:0`；长路径/文件名/命令 `overflow:hidden; text-overflow:ellipsis; white-space:nowrap` + title 全名；900×600 无横向滚动（搜索条、队列行、⌘K、同步向导均已按此设计）。
5. **间距/字号**：新布局间距严格 4/8/12/16/24/32；新字号只用 12/12.5/13/14/16/20；既有 7px/13px 按钮 padding 与 10/11px badge 属历史遗留，复用即可不扩散。
6. **动效**：150–200ms `var(--ease)`；全局 `prefers-reduced-motion` 已覆盖，新动画不要绕过（不要用 JS 驱动动画）。
7. **破坏性默认值**：广播默认关 + 开启确认 + 常驻横幅；镜像删除默认「不删除」+ 预览勾选确认 + danger 按钮；批量重命名冲突自动跳过。三者缺一不可。
8. **焦点与键盘**：⌘K/同步向导/QuickLook 需焦点陷阱 + Esc 关闭（注意既有 `hasOpenDialog()` 层级，确认对话框优先）；关闭后焦点回触发元素；列表 ↑↓ 导航 + aria-activedescendant；toggle 用 aria-pressed。
9. **图标**：线性 SVG currentColor，stroke 1.8–2.2；新 UI 禁 emoji；建议把队列 🗑、SFTP 📁+ 顺手换成线性 svg（非阻塞）。
10. **大文件约束**：`SftpView.tsx` / `TerminalView.tsx` 串行修改（design.md 风险 1）；网格视图改 VirtualList 行高时注意既有 `contain:content` 注释（不要用 content-visibility）。
11. **截图证据**：每个新界面至少 主态/空态/错误态/900×600 四张，入 `.devflow/screens/` 并 `devflow.py shot` 登记；本轮美工已提供同步向导与 ⌘K 面板的 Graphite + Sand 高保真截图作基线。
12. **数据兼容**：所有新设置字段带默认值合并（design.md 已列），UI 读取旧配置不得崩溃；视图模式/分屏布局等持久化字段 likewise。

---

## 附：高保真示意清单

| 文件 | 呈现状态 | 主题 |
|------|----------|------|
| `.devflow/mockups/sync-wizard.html` | Step2 比较预览 + 镜像删除警告 + 确认勾选 | 默认 Graphite，`#sand` 切 Sand |
| `.devflow/mockups/quick-commands.html` | ⌘K 面板列表态（选中行 + hover 行操作） | 默认 Graphite，`#sand` 切 Sand |

截图与登记见 `.devflow/screens/index.md`。