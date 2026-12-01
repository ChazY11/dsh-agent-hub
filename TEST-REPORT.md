# Agent Hub 全量测试报告与优化方案

日期：2026-10-21
环境：Windows / DSH desktop profile / Agent Hub 插件（codex、kimi、opencode、workbuddy、ollama）

## 一、测试范围

| 类别 | 用例 | 结果 |
|---|---|---|
| 基础 | `list` / `models` / `usage` / `sessions` / `status` / `cancel` | 通过（有 1 个健壮性问题） |
| 错误处理 | 未知 agent、未知 run id、取消已完成 run | 通过（报错清晰，无副作用） |
| 会话复用 | opencode / workbuddy / codex 同一 thread 追问 | 通过（分别答出 SUITE-OC-7、GREEN-9、777） |
| 计划评审 | `planReview=always`：评审 + 修订 + 执行 | 通过（critic=Kimi，verdict=revise，2 issues，已修订） |
| 计划评审 | `planReview=auto`：单步跳过 / 多步触发 | 通过（单步 18.1s 无评审；多步触发评审） |
| 计划评审 | `planReview=off` | 通过（14.5s，无评审） |
| 验收 | `fileContains` | 通过 |
| 验收 | `command`（PowerShell Select-String） | **失败/发现严重问题**（见 P0-1） |
| 失败重试 | 故意不可能的 `fileContains: NEVER-MATCH` | 通过：attempts=3、pipeline failed、board blocked |
| worktree | 干净仓库并行合并 | 通过（2 个 merge commit，分支清理，基线干净） |
| worktree | 冲突 | 通过（s1 合并、s2 冲突 abort、保留 worktree+branch，pipeline blocked） |
| worktree | 脏仓库回退 | 通过（Worktree: off，原因 "working tree is dirty"，共享执行成功） |
| 异步 | `pipeline wait=false` + `pipeline-status` | 通过（74.2s 后取回完整结果） |
| 并发 | 两条 async pipeline 同时跑 | 通过（都完成，但耗时 27.1s vs 70.2s，无队列） |
| 持久化 | toggle 插件后 `status` / `sessions` | 通过（历史 run 和会话都还在） |
| 面板 | 控件、用量、卡片状态 | 通过（计划评审/隔离/复核/执行手/步数均显示） |
| 多会话共享 | 观察其他 DSH 会话与插件状态 | **发现跨会话共享/干扰**（见 P0-6） |
| 本地模型 | 以 Ollama 为 brain 出计划 | **失败**（ANSI 污染 + JSON 解析失败，见 P0-3） |

## 二、问题清单（按严重度）

### P0-1 验收命令的执行环境与计划不一致，且可被 workspace 里的垫片绕过
- 复现：计划要求 `verify.type=command`，命令是 PowerShell 的 `Select-String ...`；`runShellCommand` 用 `cmd.exe` 执行，连续 3 次失败。
- 手（OpenCode）在 workspace 里创建了 `Select-String.cmd` 垫片（626 B），因为 `cmd.exe` 默认优先当前目录，验收随后 `exit=0` 通过；步骤状态 done，pipeline 也算成功。
- 证据：耗时 205.9s，attempts=3，目录里多出 `Select-String.cmd`；验证输出 `exit=0 expected=0 | output: z1.txt:1:Z1`。
- 风险：验收可被执行者"改环境"糊弄；workspace 被污染；Windows 计划里的 PowerShell 命令默认不可用。

### P0-2 计划评审的 major 问题在修订后仍未解决，且没有复查
- 同一用例中 critic（Kimi）明确指出 `Select-String` 在未匹配时仍可能返回 0（major），修复建议是改用 fileContains 或断言命令。
- 作者修订版仍保留了同一条 `Select-String` 命令，但 `planReview.revised=true` 被当作已解决，直接执行。
- 证据：修订前后 s1.verify.command 相同；没有 round 2 复查。

### P0-3 Ollama 输出被 ANSI 旋转动画污染，JSON 计划损坏
- 原始输出含大量 `ESC[1G`、`ESC[K` spinner 帧；`cleanText` 去掉转义后帧被拼接，文本出现重复片段（`depeC:\...suit`、`...suitC:\...`）。
- `parsePlan` 解析失败 → `Plan source: text-fallback` → 没有任何 `[EXECUTE]` → `no executable steps`，流水线 blocked。
- 另：Ollama 的 token 用量在面板显示 0/0（无法统计）。

### P0-4 `run wait=false` 实际不生效
- `run`（含 delegate）传 `wait=false` 仍然等待跑完才返回：`TEN-DONE` 用时约 13.4s、`SLEEP-DONE` 51.7s；返回内容是最终 done，而不是 running。
- `pipeline wait=false` 正常，说明问题在 run/delegate 分支或参数传递；导致长任务无法异步、也无法做取消测试。

### P0-5 流水线不可取消
- 只有单次 `run` 的 cancel；异步 pipeline 没有 cancel API，面板也只能取消具体 run。
- 影响：长流水线只能等；取消无法传播到当前步骤/子进程/worktree。

### P0-6 多个 DSH 会话共享同一份插件状态（跨会话干扰）
- 测试末尾 `list` 显示 `Running: kimi#fe303d5e`，但这条 run 不是本会话发起的：进程命令行里的 prompt 是另一个会话的任务（与本插件无关的本地项目分析），创建时间 01:11:40，测试期间一直占用 Kimi。
- 说明 runs、sessions、board、models.json 都是**全局共享**的：另一个会话的运行会出现在本面板、可被本会话 cancel；模型 override 也可能被另一个会话改写（本次清理前 `models.json` 曾出现 `kimi=k3`、`codex=gpt-6.1-sol`）。
- 风险：互相对话污染、误取消/误改模型、任务板串项目、thread 名冲突；并发优先级不可控。


### P1-1 模型列表会瞬时退化成 1 个
- 第一次 `models free` 返回 `free 1/1`（只配置模型），第二次正常 `free 10/11`；期间直接执行 `opencode models` 输出为空。
- 风险：面板模型下拉可能只剩当前模型；用户会以为没有免费模型可选。

### P1-2 会话池无 TTL/清理
- 测试期间 `sessions` 累积 20+ 条 `pipeline:*` 记录；Kimi 不支持会话复用但也会记录线程名。
- 风险：长期使用后状态膨胀，旧会话上下文误导后续追问。

### P1-3 模型只读约束只在 UI 生效
- Codex 卡片标记"模型只读"，但 `models.json` 中出现过 `codex: gpt-6.1-sol`、`kimi: kimi-code/k3` override（本次已重置清理）。
- `set_model` 传空值时行为是"写默认值"，不是删除 override（本次清理后最终只剩 opencode）。

### P1-4 并发流水线无全局队列/上限
- 两条 async pipeline 同时跑：A 27.1s、B 70.2s；B 明显被拖慢，但没有任何排队或 per-agent 上限。
- 风险：多个 DSH 会话同时使用时互相拖慢/抢占额度。

### P1-5 弱模型/坏 JSON 没有计划修复循环
- Ollama 的 JSON 损坏后直接失败；没有"带解析错误重试一次"的机制。
- 建议：plan repair loop（最多 1–2 次），把错误位置回喂；或对支持的模型启用 JSON mode。

### P1-6 重试成本不受控
- 故障注入用例 attempts=3、55.5s；命令验收用例 attempts=3、205.9s、23k tokens。
- 没有单步 token/时间上限；无法区分"执行错误"和"验收条件本身不可能"。

### P1-7 异步结果/进度没有面板入口
- `pipeline-status` 只有工具；面板只能看同步运行的流水线结果，没有进度、取消、错误详情入口。

### P2 观察项
- `runs.jsonl` 只截断保存 4000 字符，无完整 stdout/diff/verification 证据文件。
- worktree 冲突保留的分支/worktree 没有清理命令或面板入口。
- 用量只有 agent 汇总，没有按任务/步骤归因；Ollama 显示 0/0。
- board 没有 CAS/全局锁；并发写任务未测。
- 面板结果只有"从面板发起"的流水线才显示；工具发起的看不到评审明细。

## 三、优化方案（按优先级）

### P0（先修正确性与安全，1–2 天量级）
1. **验收执行器加固**
   - `verify.command` 增加显式 `shell`（默认 Windows PowerShell，可选 cmd/bash）；或由计划声明。
   - 执行时设置 `NoDefaultCurrentDirectoryInExePath=1`，PATH 只保留系统目录，禁止 workspace 内同名可执行文件劫持。
   - 把"命令不存在/语法错误"归类为基础设施错误，不盲目重试、不判通过。
   - 记录完整 verify stdout/stderr/exit code 到 run artifacts。
   - 回归用例：workspace 放一个假的 `Select-String.cmd`，确认验收不会被它骗过。
2. **评审闭环**
   - 作者必须逐条回应 issue：`fixed` / `rejected`（附理由）/ `not_applicable`；orchestrator 校验。
   - 存在未解决 blocker/major 时禁止执行（或强制 blocked 并要求人确认）；支持 `planReviewRounds: 2` 复查。
3. **异步与取消**
   - 修复 `run wait=false`（返回 running + runId）；新增 `run-status`/`pipeline-cancel`。
   - 取消传播：终止子进程树、清理/保留 worktree、更新 board。
4. **Ollama 适配器改用 HTTP API**
   - 调 `POST /api/generate`（`stream:false`、`format:"json"` 可选），彻底避开 spinner/ANSI/换行污染；返回 eval counts 用于用量。
5. **多会话作用域与所有权**
   - 给 run/thread/model override/board 加 owner（DSH 会话/工作区）标记；默认只展示和取消本会话的 run，跨会话操作需显式确认。
   - 模型 override 默认为会话级或明确提示"全局覆盖"；并发共享队列按 owner 隔离/限权。

### P1（质量与成本，3–5 天量级）
6. **计划解析修复循环**：parse 失败/无步骤 → 带错误重试一次（可要求 JSON mode），再失败才 blocked。
7. **模型目录弹性**：失败重试 + 上次成功缓存 + 面板显示"目录不可用"；避免 1/1 假象。
8. **会话/历史生命周期**：session TTL、`sessions clear`、按 pipeline 清理；worktree 保留分支清理命令。
9. **模型 override 一致性**：API 也尊重 `modelEditable`；空值删除 override；面板显示 override 来源。
10. **并发治理**：全局 run queue + per-agent 并发上限 + 可配置优先级；流水线级/步骤级 token/time 上限与成本归因。

### P2（体验与智能，后续）
11. **Mode B 产物评审**：执行后看 diff + 测试证据，critic → 手修订 → 合并闸门。
12. **面板异步体验**：SSE 进度、pipeline 取消、评审 issues 详情、完整 run artifacts/diff 查看。
13. **结果驱动路由**：记录 agent/model/critic 的成功率、耗时、成本，按数据选路；评审者可靠性评分。
14. **board CAS / 全局锁**；多项目作用域与记忆。

## 四、建议起手顺序

1. 验收执行器加固（P0-1）——这是"自动合并/自动验收"的信任基础；
2. 评审闭环 + 未解决 major 阻断（P0-2）——否则评审只是形式；
3. 修复 run wait=false + pipeline cancel（P0-4）——没有取消的长任务不可用；
4. Ollama HTTP 适配器（P0-3）——本地模型目前实际不可靠；
5. 多会话 owner 标记 + 并发上限（P0-5/P1-10）——目前已经出现跨会话运行/模型互相干扰；
6. 然后做 P1-6（计划修复）和 P1-10（成本上限），再回到面板/评审 B。

## 五、回归验收标准（建议固化为自动化测试）

- 假 `.cmd` 垫片存在时，命令验收仍必须失败；PowerShell 命令默认可用。
- 评审存在未解决 major 时 pipeline 必须 blocked 或要求确认，不能直接 done。
- `run wait=false` 立即返回 running；cancel 后进程消失、状态 cancelled。
- Ollama 在固定 prompt 下 JSON 解析成功率 ≥ 90%（或明确重试修复）。
- 并发两条 pipeline 不互相拖垮：有队列/上限，耗时方差可解释。
- 模型目录失败时，面板保留上次可用列表并提示。
- 测试产生的文件/任务/会话自动清理（测试脚本收尾）。

## 六、优化实施与回归结果（2026-10-21）

### 已实现并验证

| 项 | 实现 | 回归证据 |
|---|---|---|
| P0-1 验收加固 | `verify.shell`；Windows 默认 PowerShell；`NoDefaultCurrentDirectoryInExePath=1` + PATH 清理；infra error 不重试 | PowerShell 命令验收通过（`shell=powershell exit=0`）；cmd 下执行 PowerShell 命令被判 infra error、**attempts=1**；工作区放 `Select-String.cmd` 假垫片时验证器仍报 "not recognized"（未被垫片劫持） |
| P0-2 评审闭环 | 修订后复查（`planReviewRounds=2`）；未解决 blocker/major → blocked | 实测 Kimi major → 作者修订 → Recheck verdict=accept，随后执行成功；block 分支已实现（本轮未触发到 reject） |
| P0-3 Ollama HTTP | `/api/generate` + `format:"json"` + token 计数 | Ollama 作为 brain 的流水线：`Plan source: json`，正常执行，用量不再 0/0（run.tokens 来自 prompt_eval/eval） |
| P0-4 异步/取消 | 新 `start` 动作（立即返回 runId）；`pipeline-status`/`pipeline-cancel`；取消检查覆盖规划/评审/执行/重试 | `start` 立即返回 id（不再等 50s+）；`pipeline-cancel` 后 `pipeline-status=cancelled` 且任务板 blocked；Ollama brain 启动后取消仍在跑中场景未稳定复现（见残余） |
| P0-5 多会话 owner | run/thread/pipeline 带 owner（DSH_SESSION_ID）；跨会话 cancel 需 `force:true` | 代码路径已接；本轮同一 Host 环境无法模拟多会话端到端取消 |
| P1-6 计划修复 | JSON 解析失败/无步骤 → 带错误重试一次（JSON mode） | 已实现；Ollama 修复后能出合法 JSON（repair 分支未单独触发） |
| P1-7 模型目录弹性 | 失败重试 2 次 + 上次成功缓存（`model-lists.json`） | 成功写入缓存文件；瞬时 1/1 时可用缓存兜底 |
| P1-8 会话/清理 | TTL=7d 启动清理；`sessions prune/clear` | `sessions prune` 正常返回；worktree 目录清理保持 |
| P1-9 模型只读 | API 尊重 `modelEditable`；空值删除 override | `set_model codex` 被拒绝："read-only (managed by the agent itself)" |
| P1-10 并发/预算 | `maxConcurrentRuns=4`、`perAgentRuns=2` 队列；`stepTokenLimit`；连续失败降级路由；`stats.json` | 正常并发运行；stats.json 已生成；路由降级代码已接 |
| P2-11 Diff 评审 | 执行后 critic 看真实 git diff + diffstat | git 仓库用例：Kimi `verdict=accept, issues=0`，diffstat 正确（2 files, 2 insertions） |
| P2-12 面板异步 | 「Diff 评审」「后台」开关、后台轮询、取消按钮、issues 展示 | 面板 UIA 确认控件存在：`计划评审 / Diff 评审 / 后台 / 用量汇总` |
| P2-14 Board CAS | 条目 `version` + `boardVersion` CAS | 错误版本更新被拒（"version conflict ... expected 99, current 1"），正确版本成功 |

### 残余/未完全验证

- **取消运行中任务**：本轮多次尝试都被 agent 的快速完成/窗口延迟干扰，未稳定复现"cancel 正在运行的 CLI 子进程"；代码路径已实现（killTree + 状态 cancelled + 取消后不再重试），建议后续用自动化集成测试覆盖。
- **多会话 owner 端到端**：owner 已落到 run/thread/pipeline，取消守卫已接，但本轮只有单一 Host 环境，未做两个会话互相取消的实测。
- **SSE 实时进度**：面板目前是 3s 轮询（后台流水线轮询 3s），不是 SSE/WebSocket。
- **board 全局锁**：只实现了 CAS，没有跨进程锁；多会话同时写仍可能冲突后重试。
- **结果驱动路由**：stats 已记录并在连续失败时切备用手脚，但没有做成功率/成本的加权打分。
- **测试清理**：本次测试产生的临时仓库、目录、worktree、任务板条目已清理；`sessions.json`/`runs.jsonl`/`stats.json` 是插件正常数据，保留。

## 七、V2.2 Mission 运行时回归（2026-10-21）

| 能力 | 结果 |
|---|---|
| supervised 审批流 | 创建 → `run` 停在 `awaiting_approval`（planOnly，只出计划）→ `approve` 后执行 → `done`，文件内容 `MISSION-OK` 正确 |
| 自动记忆/技能 | Mission 完成后 `memory.json` 自动新增 mission-outcome（面板搜索可命中）；`skills.json` 自动沉淀 1 条计划 |
| 持久化 | 插件 toggle 后 `mission list` 仍返回全部历史（done/rolled-back/cancelled），状态不丢 |
| pr-only | 在干净 git 仓库创建 Mission → `awaiting_merge`，基线无新文件、分支/worktree 保留；`approve` 合并后文件出现、分支清理；`rollback` 用 `git revert -m 1` 撤销 merge 后文件消失、仓库 clean |
| 记忆注入 | Mission eval 时 hand/brain 提示词中实际出现 `PROJECT MEMORY` 段（面板输出可验证） |
| 技能重放 | `skill run` 生成新 Mission 并执行 → `done` |
| Golden eval | `eval smoke` 1 条任务 → `1/1 passed (100%)`，22.5s，结果写入 `eval-results.json` |
| 面板 | UIA 确认「Mission 控制台 / 创建 Mission / autonomy 下拉 / 项目记忆输入」渲染正常 |

**V2.2 残余**：
- `interval` 触发依赖每分钟 tick，未做长时间等待实测；
- 面板的 Mission 按钮走 HTTP + snapshot 轮询，未做端到端点击测试（工具路径已实测）；
- 回滚只覆盖"已合并 commit"，对未合并的 pr-only 分支用取消/手动删除；
- 没有真正容器级沙箱，仍依赖 CLI 自带 sandbox + 验收 shell 消毒；
- eval 只有一个 smoke 套件（1 任务），需要真实 golden 任务集才有统计意义。


