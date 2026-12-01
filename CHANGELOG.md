# Changelog

## 1.3.0 — 2026-12-02

收窄工具面，把已经做出来的东西讲清楚。这一版不新增编排能力。

### 新增

- **`auto`**：一句话目标，brain / hands / 步数 / 评审全部走默认，后台运行并返回 `pipelineId`；`wait: true` 则同步等结果。实测 26.0s / $0.0031 / 一步验收通过。
- `docs/demo.md`：三条命令的真实输出，可直接对照复现。

### 变更

- **工具面从 23 个 action 收到 20 个**：`mission` / `memory` / `skill` / `eval` 不再进入工具的 enum。代码和 HTTP 路由都保留，面板不受影响；需要时把 `config.experimental` 设为 `true` 即可重新暴露。
- **主描述重写**：从罗列 action 改为"什么时候该用哪个"，细节交给 action 自己的 `description`。原来那段 1300 字符的功能清单已删除。

### 文档

- README 新增 **What this has actually run**：430 次运行 / 43 天 / 94.4% 完成率 / 中位 36s / 全期花费 $0.50，含 12 次超时、8 次错误、4 次取消的失败分布。
- README 新增 **Related work**：点名 `dsh-ensemble`、`dsh-pipeline-executor`、`dsh-cybernetics`，说明本插件组合出的四点差异，并直接写明"只要调度和看板的话，dsh-ensemble 更合适"。

### 验证

- `auto` 实跑：26.0s，`verify=passed`，board 任务落盘
- `node --check` 通过；`selfcheck.py` 18/18；GitHub Actions success

## 1.2.0 — 2026-12-02

把原先独立的 `artex` 插件并进 agent-hub，作为 `script` 动作。

### 新增

- **`script`**：把脚本文件交给 hand 执行，原样回传 stdout/stderr。
  - 机械框架（"run this command, paste the output"），不让 hand 重新理解任务
  - 拒绝检测 + 换紧措辞重试一次，保留非拒绝或更长的结果
  - `dry: true` 只返回命令与将要发送的 prompt，不派发
  - 内联 `code` 自动落盘到 `<dataDir>/scripts/`
  - 解释器：python / pwsh / node / bash / cmd / none
  - 走正常的 `start` + `waitFor`，所以进 `runs.jsonl`、带 token/cost、可 `cancel`

### 修复

- **`run.exitCode` 从未被赋值**，一直是 `null`；现在在子进程 close 时写入真实退出码。
- **`pickHandAgent` 读错了字段**：它读 `agent.role`，但 agent 记录上没有该字段，导致总是退回列表第一个（往往是最贵的 brain）。改为读 `roles.hands`。

### 变更

- 独立 `artex` 插件停用，能力并入 `script`；两者的 agent 探测、spawn、run 记录本来就重复。

### 验证

- `script` dry：内联代码落盘 + 解释器解析 + 完整 prompt，未派发
- `script` 实跑：`agent=opencode interp=python exit=0 4528ms`，stdout 正确回传
- `node --check` 通过；`selfcheck.py` 18/18

## 1.1.1 — 2026-12-02

面板端到端验证（真机点击）后修掉的问题，其中第一条是老 bug 的根因。

### 修复

- **`start` 实际是阻塞的**：宿主机型 agent 的 run Promise 只在 `finish()` 里 resolve，于是 `start` 要等整轮跑完才返回（一次 600s 的任务直接把工具调用拖到超时）。改为 spawn 成功后立即 `resolve(run)`，调用方一律用 `waitFor()` 轮询。**这同时是老问题“`run wait=false` 不生效”的真正根因**。
- **取消在运行中失效**：配合上面的改动，`cancel` 现在能在 run 刚开始时命中。实测 `start` → `cancel` 后 2.6s 结束、状态 `cancelled`、无残留进程。
- **codex 无法执行命令（错误码 5）**：根因是 Codex 自身在 Windows 上要 `SetNamedSecurityInfoW` 改写 `~/.codex/.sandbox-bin` 的 ACL，被 DSH 文件沙箱拒绝。新增 `sandboxModes` 配置，默认给 codex 用 `danger-full-access`（DSH 仍在外层管权限）。实测 codex 现在能跑 `Write-Output`。
- **board 多会话互相覆盖**：`add/update/remove/list` 前先 `reload()` 读盘，避免两个 DSH 会话各自持有旧副本覆盖对方。
- **历史 run 查不到**：`status` 增加 `findRun()`，内存未命中时回落 `runs.jsonl`。
- **`sessions list` 无使用信息**：每条带 `runs=N`、`last=YYYY-MM-DD HH:mm`、`resumable`。

### 新增

- `reconcile` 动作：从 `runs.jsonl` 重建 `stats.json`，实测后各 agent 计数与历史 diff=0。
- `sandboxModes` 配置项（`config.sandboxModes.<agent>`）。
- 面板 lite 快照补齐 `run-detail` 展开链路，真机验证：展开 WorkBuddy 记录后出现 `model=codebuddy · tokens=24140 · 6.9s` 与输出正文。

### 变更

- Mission 控制台改为可折叠（`<details>`，默认收起，标题标注“实验”）。
- 删除死代码 `runShellCommand`（验收早已改用 `runVerifyCommand`）。
- `parseOpencodeJson` 从死代码转为“opencode 输出非 JSON”时的兜底。

### 验证

- `node --check` 全过；插件 toggle 重载 8 次均 `applied`
- 面板真机点击：用量汇总 5 家全有数据、WorkBuddy 卡片显示 `codebuddy`、run 列表展开拉到详情
- `start` 秒回 → `cancel` 2.6s 生效
- codex 执行 PowerShell：`HUB-CODEX-SANDBOX-OK`
- `reconcile` 后 stats 与 runs diff=0
- **worktree 并行隔离全链路**（干净 git 仓库 / `worktree: always` / 2 步并行 / brain=codex + hand=opencode / planReview 由 kimi 评审）：两个 worktree 各自 commit → 按序 merge 回 master → 基线出现 `a.txt=A`、`b.txt=B`，工作区 clean、无残留 worktree 与分支，59.0s / $0.0067
- 新增 `selfcheck.py`：18 项自检（语法、版本、runs 完整性/BOM/时间戳、stats 一致性、sessions 结构、board 结构、lite 载荷、死代码扫描）全部通过

## 1.1.0 — 2026-12-02

基于 395 次真实运行复盘（2026-10-21 ~ 12-01）的修复与打磨。

### 修复

- **opencode 结果被截断破坏**：`--format json` 事件流超过 240KB 时头部截断导致 JSON 解析失败，`output` 变成原始 JSON 或一句话。改为 `createOpencodeStream()` 逐行增量解析（text / step_finish / sessionID），stdout 不再进入输出缓冲；解析成功后清空 `truncated`。截断策略改为保留尾部。非 JSON 意外输出走 `parseOpencodeJson` 兜底，不丢内容。
- **状态文件 BOM**：`runs.jsonl` 首行带 BOM 导致 `JSON.parse` 静默失败。新增 `stripBom()` / `readTextState()`，runs / stats / sessions / model-lists / model-overrides 统一去 BOM。
- **单次 run 缺 usage**：codex 从 `~/.codex/sessions/**/rollout-*.jsonl` 的 `token_usage_record`、kimi 从 `~/.kimi/sessions/<hash>/<sessionId>/wire.jsonl` 的 `token_usage`、workbuddy 从 `~/.codebuddy/projects/<ws>/<sessionId>.jsonl` 的 `providerData.rawUsage` 按 session id 精确回填。确实拿不到的显示「用量未统计」而不是 0。
- **workbuddy model 恒空**：`codebuddy.exe` 原生分支补 `model: 'codebuddy'`，lite 分支补 `model: 'codebuddy-lite'`。
- **超时失控**：`timeoutMs` 从"无上限、clamp 到 1 小时"收紧为 60s–900s，config getter / `start()` / `pipeline()` / 工具 schema 四处夹紧。
- **`status` 查不到历史**：内存只留 30 条时更早的 run 报 unknown。新增 `findRun()`，命中内存后回落到 `runs.jsonl`。
- **`cancel` 判定错误**：改为看 `run.status === 'running'`（不再依赖 `active` map），entry 带 `run` 引用、清 timer、5 秒兜底落盘防槽位泄漏。
- **stats 与 runs 漂移**：新增 `commitRun()` 单次提交；新增 `reconcile` 动作从 `runs.jsonl` 重建 `stats.json`（本次 412 条记录重建后 diff 全为 0）。
- **kimi 无法续聊**：从 stderr 的 `To resume this session: kimi -r <uuid>` 捕获会话 id，argv 支持 `-r`。

### 新增

- **面板 lite 快照**：`GET /agent-hub/state?lite=1` 只下发元数据（prompt 80 字符、无 output/stderr），新增 `GET /agent-hub/run-detail?id=` 供展开时拉单条。30 条记录的轮询载荷从 100.3KB 降到 18.5KB。
- **`sessions list` 增强**：每个 thread 带 `runs=N`、`last=YYYY-MM-DD HH:mm`、`resumable` 标记（读历史文件统计）。
- **`reconcile` 动作**：重建统计并输出每个 agent 的 runs/success/failure。
- **`run.warnings`**：`classifyStderr()` 把 Git Bash 降级、需要登录等信号提到面板。
- **runs.jsonl 轮转**：超过 8MB 保留尾部 800 行，原子 rename。

### 变更

- 面板轮询间隔 3s → 5s；`snapshot()` 默认预览裁剪（prompt 300 / output 4000 / stderr 1000）。
- Mission / 记忆 / 技能 / eval 标为实验特性：lite 快照只给计数，README 增加说明。
- `run.tokens` 为 null 时面板显示「用量未统计」（新增 locale key `panel.run.tokensUnknown`）。

### 验证

`node --check` 全过；插件 toggle 重载 5 次均 `applied`；真实 run 覆盖 opencode / codex / kimi（两轮 resume）/ workbuddy / ollama；pipeline（ollama brain → opencode hand）11.4s 通过含验收；轮转 1200→800 行单测通过；BOM 修复后全行可解析；`reconcile` 后 stats 与 runs 完全一致。

### 回滚

回滚包（1.0.0 的源码与当时的运行数据）不随仓库分发，需在本地自行保留。
