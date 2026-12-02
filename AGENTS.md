# AGENTS.md

## 开发流程（必须遵守）

本项目使用全局技能 **`software-dev-lifecycle`**（devflow 全流程门禁）。

开始任何功能、重构或发版前：

1. 加载技能 `software-dev-lifecycle`。
2. 在项目根目录初始化（首次）：
   `python3 ~/.agents/skills/software-dev-lifecycle/scripts/devflow.py init`
3. 按 **design → code → review → test → bugs → polish → release** 推进；
   每个阶段结束运行对应 `gate`，失败必须修复，不得静默跳过。
4. UI 改动必须提供截图证据：
   `devflow shot <图片> --view <界面> --size 1280x800`，至少覆盖主界面、空态、错误态、最小窗口。
5. 交付前运行 `gate release --approve` 与 `report`，
   以 `.devflow/report.md` 结论「✅ 可交付」为验收标准。

## 质量红线

- 美观：间距/字号/圆角使用设计令牌；1280/1024/900 三档无横向滚动；亮暗主题对比达标。
- 可用：核心任务 ≤3 次点击；空态有下一步动作；错误文案可执行；键盘可达。
- 证据：不接受"应该没问题"，以命令输出、截图、测试结果为准。
