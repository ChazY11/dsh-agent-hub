# Agent Hub（智能体联动中心）

> English: [README.md](README.md)

把本机上的各个 AI agent 收进一个面板，并让 DSH 的对话能把活转交给它们。

## 角色分工：身体 / 大脑 / 手脚

DeepSeek Harness 是**身体**（总调度），其余 agent 按角色分工：

- **大脑（brain）**：`codex`（ChatGPT 订阅额度，用最好的 GPT 模型）、`kimi`（Kimi 额度）——负责思考、分析、规划、决策、审阅。
- **手脚（hands）**：`opencode`、`workbuddy`（免费额度/活动额度）——负责执行简单、繁琐、批量的步骤。
- **通用（general）**：其他 agent（Ollama、ZCode 等），不预设角色。

工具里对应三个动作：

| action | 含义 |
|---|---|
| `think` | 把问题交给大脑，返回结构化 JSON 计划（`goal` + `steps[{id,action,agent,dependsOn,verify}]`） |
| `execute` | 把计划中的具体步骤交给手脚去执行（自动带上共享任务板） |
| `run` / `delegate` | 不区分角色的原始派活/转交；`run` 支持 `thread` 复用会话 |
| `start` | 真正异步：立即返回 runId，用 `status` 轮询、`cancel` 取消 |
| `status` / `sessions` / `pipeline-status` / `pipeline-cancel` | 查单次运行、持久会话池（list/prune/clear）、后台流水线进度与取消 |

默认角色可在配置里改：

```yaml
- id: agent-hub
  config:
    roles:
      brain: ['codex', 'kimi']
      hands: ['opencode', 'workbuddy']
    maxParallel: 2          # 无依赖步骤最多并行数（同一 agent 仍串行）
    taskBudgetUsd: 2        # 单条流水线费用上限（只对 OpenCode 美元计费生效）
    taskMaxMs: 900000       # 单条流水线时间上限（15 分钟）
    worktree: auto          # auto | always | off（并行步骤的 git worktree 隔离）
    planReview: auto        # auto | always | off（Mode A：独立大脑评审 + 作者修订）
    planReviewRounds: 2     # 有 blocker/major 时修订后的复查轮数（1=不复查）
    diffReview: auto        # auto | always | off（Mode B：执行后评审真实 git diff）
    diffReviewStrict: false # true 时 diff 评审有 blocker/major 会让 pipeline 失败
    sessionTtlDays: 7       # 持久会话 TTL（sessions prune 使用）
    maxConcurrentRuns: 4    # 全局同时运行上限
    perAgentRuns: 2         # 单个 agent 并发上限
    stepTokenLimit: 0       # >0 时单步 token 超限即失败
    verifyCommands: true    # 允许验收器执行计划里的 check 命令
    retryTransient: 1       # timeout/spawn/crash 的自动重试次数
```

## 怎么判断一个模型是不是免费

三层依据，从权威到启发式：

1. **模型目录定价（权威）**：OpenCode 的模型目录来自 [models.dev](https://models.dev)。价格 `cost.input = cost.output = 0` 才是真免费；插件里的 `agent_hub` 动作 `models` 会拉取这份目录，直接标 `[FREE]` / `[PAID]`，并给出 reasoning 选项（例如 `low / high / max`）。
2. **每次运行的实际账单（权威）**：OpenCode 用 `--format json` 运行时，`step_finish` 事件带 `cost` 字段。插件已经按 JSON 解析并显示在结果和面板里——`免费` 或 `$0.0000` 就是这次真的没花钱，`$0.00xx` 就是花了钱。
3. **模型名字后缀（启发式，仅离线兜底）**：`-free` 后缀（如 `deepseek-v4.1-flash-free`）通常表示免费额度模型，但名字不能当合同——拉不到目录时才用它兜底。

注意区分「免费」和「有额度」：ChatGPT / Kimi 这类是订阅额度（不按美元计费，但有速率/额度限制）；OpenCode 的免费模型是价格为零，可能随时限流或下架。

默认的手脚模型已经设成免费 + 最大思考：

```yaml
- id: agent-hub
  config:
    models:
      opencode: 'opencode/deepseek-v4.1-flash-free#max'
      # 也可以换成其他免费模型，例如：
      # opencode: 'opencode/glm-5.3-flash-free#max'
      # opencode: 'opencode/kimi-k2.5-free#max'
```

`#max` 对应模型目录里的 `reasoning_options[].values = ["low","high","max"]`，即最大思考档。

面板上每个可切换模型的 agent 卡片都有「模型」下拉框：展开时自动拉取该 agent 的模型列表（带 `免费` / `max` 标注），选中后立即写盘并生效；选择保存在 `<DSH_HOME>/agent-hub/models.json`，重启后保留。选「默认」会恢复配置里的默认值。

另外每张卡片会显示**额度类型**，用来区分"免费"和"有额度"：

| 额度类型 | 含义 |
|---|---|
| ChatGPT 订阅额度 | Codex 走 ChatGPT 登录，不按美元计费，但有速率/额度限制 |
| Kimi 额度 | Kimi CLI 走 Kimi Code 套餐额度 |
| 免费/活动额度 | WorkBuddy/CodeBuddy 的免费或活动额度 |
| 按量计费 | OpenCode 按目录价计费；当前模型是免费模型时显示"免费/活动额度" |
| 本地免费 | Ollama 本机模型，不产生费用 |

Codex 的模型直接读 `~/.codex/config.toml`（如 `gpt-6.1-sol`）；Kimi 的模型列表从 `~/.kimi/config.toml` 的 `[models."..."]` 读取，可在下拉里切换（`-m` 传入），额度信息来自凭据类型。Codex/WorkBuddy 的模型只读展示。

## 会话复用（多轮/追问）

同一个 `thread` 重复派活会**续用同一个 agent 会话**，不再每次冷启动、不再重灌上下文：

| Agent | 复用方式 |
|---|---|
| OpenCode | 首次运行捕获 `ses_...` sessionID，之后 `-s <id>` 续聊 |
| Codex | 首次运行从 `~/.codex/sessions` 捕获 session id，之后 `codex exec resume <id>` |
| WorkBuddy | 首次运行用 `--session-id <agenthub-uuid>` 创建，之后 `-r <id>` 续聊 |
| Kimi | 首次运行从 stderr 的 `To resume this session: kimi -r <id>` 捕获会话 id，之后 `-r <id>` 续聊 |

会话映射持久化在 `<DSH_HOME>/agent-hub/sessions.json`，重启后仍在；流水线里大脑和每个步骤也各有独立会话，重试/追问时自动续用。

```jsonc
// agent_hub run
{ "action": "run", "agent": "opencode", "thread": "my-task", "prompt": "记住暗号 BANANA-42" }
// 下一次同 thread 直接追问
{ "action": "run", "agent": "opencode", "thread": "my-task", "prompt": "暗号是什么？" }
```

## 流水线 v2：结构化计划 + 验收 + 并行 + 预算

`agent_hub pipeline`（或面板顶部）现在的流程：

1. 大脑输出**严格 JSON 计划**（不是散文），解析失败会回退到旧的 `[EXECUTE]` 文本模式；
2. 计划会自动**去重、瘦身**（丢掉"检查/确认/汇报/更新任务板"这类编排器步骤）；
3. 每一步按类型**路由**到合适的手脚（代码/文件→OpenCode，文档/整理→WorkBuddy，其余默认手）；
4. 按 `dependsOn` 组成 DAG，**无依赖步骤并行**（默认最多 2 个并发，同一 agent 串行避免争抢）；
5. 每步执行后跑**自动验收**（`fileExists` / `fileContains` / `command` 退出码）；失败会带着失败原因重试；
6. 失败分类：`auth` / `denied` 不重试；`timeout` / `spawn` / `crash` 自动重试一次；`rate-limit` 在 OpenCode 上自动**轮换到另一个免费模型**；仍失败可换另一个手脚再试一次；
7. **预算护栏**：单任务默认最多 $2、15 分钟（`taskBudgetUsd` / `taskMaxMs`），超了会停止剩余步骤并在任务板标记 blocked；
8. 可选大脑复核（`review: true`），最后自动更新共享任务板。

长流水线可以异步跑：

```jsonc
{ "action": "pipeline", "wait": false, "prompt": "..." }   // 立即返回 pipelineId
{ "action": "pipeline-status", "pipelineId": "..." }        // 轮询结果
```

单次运行结果也会落盘到 `<DSH_HOME>/agent-hub/runs.jsonl`（内存与面板保留最近 30 条；文件超过 8MB 自动轮转，只留最后 800 条），重启后面板仍能看到历史；`status` 可查任意一次运行的详情、耗时、tokens 和会话信息。

## worktree 级并行隔离

并行步骤现在可以各自在独立的 git worktree/branch 里执行，完成后自动提交、按序合并回基线：

- **触发**：`worktree: auto`（默认）且一次批处理有 2 个以上并行步骤，目标是干净 git 仓库（有 HEAD、无未提交改动）；`always` 让单步也隔离；`off` 关闭。
- **路径改写**：计划里的绝对路径（基线目录 / 仓库根）会自动映射到对应 worktree，验收命令也在 worktree 内执行。
- **合并**：每个成功步骤自动 `git add -A` → commit → `git merge --no-ff`；成功后清理 worktree 和临时分支。
- **冲突**：merge 失败会 `git merge --abort`，保留该步骤的 worktree + 分支供手动解决，流水线标记 blocked，步骤显示 `wt=failed`（不会静默丢改动）。
- **入口**：面板流水线行有「隔离」勾选框；工具 `pipeline` 支持 `worktree: auto|off|always`；配置里也可设 `worktree`。
- **git**：PATH 没有 git 时会自动使用 WorkBuddy 自带的 PortableGit（`...\PortableGit\cmd\git.exe`）。
- **限制**：基线工作区必须干净（有未提交改动会跳过隔离并说明原因）；被 `.gitignore` 忽略的文件不会被合并；Windows 路径分隔符会自动处理。

## 计划评审（Mode A：多个大脑互相质疑）

在规划阶段就引入"独立批评 + 作者修订"，而不是执行完才发现问题：

1. **起草**：大脑 A 输出严格 JSON 计划（现状）；
2. **评审**：另一个大脑（默认是另一个家族的 brain，如 Codex 起草时用 Kimi）按 rubric 找具体问题——缺失步骤、动作不自包含、依赖/顺序错误、验收太弱、风险、冗余步骤；必须给出 `severity / claim / evidence / fix`，不允许空泛点评；
3. **修订**：原作者带着批评重写计划；**只有 verdict 不是 accept 或存在 blocker/major 时才采用修订版**，否则保留草案（critique 仍记录）；
4. **回退**：批评 JSON 解析失败/评审失败/预算不足时自动回退到草案，不会卡死流水线。

开关：面板流水线行「计划评审」勾选框；工具 `pipeline` 支持 `planReview: auto|off|always`（auto = 多步/有风险/非 JSON 计划时才评）和 `critic: <agentId>`；配置 `planReview`。评审与修订的成本计入单次流水线预算，结果里包含 `planReview`（verdict、issues、blockers、是否修订、cost）。

## 健壮性与治理（P0/P1/P2 优化）

**验收加固**
- `verify.command` 支持显式 `shell: powershell|cmd|bash`；Windows 默认 PowerShell（不再把 PowerShell 命令丢给 cmd）。
- 验收在独立进程执行，设置 `NoDefaultCurrentDirectoryInExePath=1` 并从 PATH 移除工作区，防止目录里的 `*.cmd` 垫片劫持验收。
- 命令不存在/语法错误归为 **infrastructure error**：不重试、不判通过，直接失败并提示改 `shell`。

**评审闭环**
- 存在 blocker/major 时，作者修订后会再让 critic 复查一次（`planReviewRounds`，默认 2）。
- 复查仍有 blocker/major 或作者未能修订 → pipeline **blocked**，不会带着未解决问题执行。

**异步与取消**
- `start` 动作：立即返回 runId（真正的异步，不再依赖 `wait=false`）。
- `pipeline-status` / `pipeline-cancel`：后台流水线可轮询、可取消；取消会终止当前步骤的子进程并标记任务板 blocked。

**本地模型**
- Ollama 改用 HTTP API（`/api/generate`，brain 计划自动 `format:"json"`），不再受 CLI spinner/ANSI 污染，并返回真实 token 用量。

**多会话/状态**
- run/thread/pipeline 带 owner（默认 `DSH_SESSION_ID`）；取消其他会话的 run/pipeline 需要 `force:true`。
- `sessions` 支持 `prune`（按 `sessionTtlDays`，默认 7 天）和 `clear`。
- 模型列表拉取失败会重试并使用上次成功缓存（`model-lists.json`）；`set_model` 尊重 `modelEditable`（Codex 等只读模型直接拒绝）。

**调度与成本**
- 全局 run 队列：`maxConcurrentRuns`（默认 4）、`perAgentRuns`（默认 2）；步骤可选 token 上限 `stepTokenLimit`。
- 计划 JSON 解析失败/无步骤时会带错误让大脑修复一次（plan repair loop）。
- 运行统计落到 `stats.json`；连续失败 ≥2 的 agent 会被路由降级到备用手脚。

**Mode B 与面板**
- `diffReview: auto|off|always`：执行后让 critic 看真实 git diff（含 diffstat），输出 verdict/issues；`diffReviewStrict: true` 时 blocker/major 会让 pipeline 失败。
- 面板流水线新增「Diff 评审」「后台」开关、后台流水线状态与**取消**按钮；评审 issues 直接展示。
- 任务板条目带 `version`，`board update` 支持 CAS（`boardVersion`），冲突会被拒绝。

## V2.2：Mission 运行时 / 记忆 / 技能 / 评估 / 自治阶梯

**Mission（持久化目标）**
- `mission` 动作：`create | list | status | run | approve | cancel | resume | rollback`；
- 状态持久化在 `<DSH_HOME>/agent-hub/missions.json`；插件重启后 `running` 会标成 `interrupted`，用 `resume` 恢复，不丢计划/分支/事件；
- `trigger: manual | once | interval`（interval 用 `everyMinutes`，Host 每分钟检查到期任务）；
- 每次状态变化写 `events`（created/run-start/awaiting-approval/merged/failed/rolled-back…）。

**自治阶梯**
| 等级 | 行为 |
|---|---|
| `suggest` | 只出计划 + 评审，停在 `awaiting_approval`；批准后才执行 |
| `supervised` | 执行前必须批准计划（默认） |
| `pr-only` | 在独立 git worktree/branch 执行、不合并；停在 `awaiting_merge`，批准后合并 |
| `auto` | 执行 + diff 评审 + 自动合并 |

**记忆 / 技能 / 评估**
- `memory` 动作：`add | list | search | remove`，存 `memory.json`；按项目目录 + 关键词评分注入 brain 计划与 hand 任务提示词（面板可直接写）；
- `skill` 动作：`save | list | run`；Mission 成功后自动把计划沉淀为 skill（可关 `autoSkill:false`），`run` 用已批准计划直接执行；
- `eval` 动作：`run | list`；从 `evals.json` 的 golden suite 跑任务，结果写 `eval-results.json`（通过率/成本/耗时）。

**回滚**
- Mission 合并后的 commit 记录在 `mergedCommits`；`mission rollback` 用 `git revert`（merge commit 自动 `-m 1`）撤销，工作区保持干净。

**面板**
- 新增「Mission 控制台」：目标、项目目录、autonomy、trigger（manual/once/interval）、创建按钮；任务列表带运行/批准执行/批准合并/取消/恢复/回滚按钮；还有项目记忆输入框。

**新增数据文件**：`missions.json`、`memory.json`、`skills.json`、`evals.json`、`eval-results.json`。

面板顶部有「用量汇总」：可选今日 / 近 7 天 / 近 30 天，按 agent 显示调用次数、tokens、费用和额度类型；工具里对应 `agent_hub usage`（`days`、`refresh`）。

数据来源（都是各 agent 自己的本地记录，不是估算）：

| Agent | 来源 | 说明 |
|---|---|---|
| OpenCode | `opencode stats --json` | 权威：含 cost、分模型明细 |
| Codex | `~/.codex/sessions/**.jsonl` 的 `token_usage_record` | ChatGPT 订阅，不按美元计费；包含 Codex 桌面端的历史会话 |
| Kimi | `~/.kimi/sessions/**/wire.jsonl` 的 `StatusUpdate.token_usage` | Kimi 额度，不按美元计费 |
| WorkBuddy | `~/.codebuddy/logs/<date>/*.log` 的 `agent.model_call.completed` | 免费/活动额度，含桌面端调用 |

注意：

- 缓存 token 是按次累加的"处理量"（包含上下文重复读取），和账单口径可能不同；
- Codex 之前用 `--ephemeral` 不落盘，为了统计已去掉该参数，会话会保留在 `~/.codex/sessions`；
- 汇总结果缓存 60 秒，点「刷新」可立即重扫；`ollama` 等无持久记录的 agent 只统计本插件实例的运次。

## 能力

- **统一面板**：侧边栏「智能体联动中心」列出发现在本机的 agent，显示是否可用、可执行文件、运行状态。
- **派活（一次性任务）**：在卡片里填一段自包含提示词直接执行，结果出现在「最近的派活」里，可展开看输出。
- **互相转交**：DSH 对话里的模型工具 `agent_hub` 可以 `run` 指定 agent，或用 `delegate` 带着共享任务板把任务转交出去并取回结果。
- **一键流水线**：`agent_hub` 的 `pipeline`（面板顶部也有输入框 + 执行手/步数/复核控件）一次调用完成：大脑输出 JSON 计划 → 路由 + 去重 → 并行执行 → 每步自动验收 →（可选）大脑复核 → 自动更新任务板；支持 `wait:false` 后台跑 + `pipeline-status` 轮询。
- **共享任务板**：一条任务列表，面板、`agent_hub` 工具、被转交的 agent 都能看到；默认存于 `~/.dsh/agent-hub/board.json`。

## 自动发现的 agent

| id | 程序 | 无头调用方式 |
|---|---|---|
| `codex` | OpenAI Codex CLI（AppData 或 WindowsApps 内置） | `codex --no-daemon -a never exec --skip-git-repo-check -s workspace-write -C <cwd> "<prompt>" -o <file>`；续聊用 `codex exec resume <session-id>` |
| `ollama` | 本机 Ollama（默认模型 `qwen3:8b`） | 必要时自动 `ollama serve`，再 `ollama run <model> "<prompt>" --think=false --hidethinking` |
| `opencode` | OpenCode 桌面版内置 `opencode-cli.exe` | `opencode run --auto --format json --model "<free-model>#max" "<prompt>"`（默认免费模型 `opencode/deepseek-v4.1-flash-free#max`，运行结果带真实 cost） |
| `workbuddy` | 腾讯 WorkBuddy / CodeBuddy CLI（官方原生版 `%LOCALAPPDATA%\codebuddy\bin\codebuddy.exe`，已安装并登录） | `codebuddy -y -p "<prompt>" --output-format text`（`-y` 自动批准工具调用，作为手脚执行） |
| `zcode` | Z.AI ZCode 的 `zcode.cjs`（需要 `~/.zcode/cli/config.json` 里的模型配置） | `node zcode.cjs -p "<prompt>" --cwd <cwd>` |
| `kimi` | Kimi Code CLI 预编译版（`%LOCALAPPDATA%\kimi-cli\kimi.exe`，已登录，使用 Kimi 额度） | `kimi --quiet -p "<prompt>"`（需要 Git Bash，插件会自动指向 WorkBuddy 自带的 PortableGit） |
| `claude` / `gemini` | 未安装时显示「未找到」 | — |

判定标准：可执行文件存在即视为可用；点「检测」会对每个可用 agent 跑一次 `--version`。

### WorkBuddy 登录

WorkBuddy 通过官方 CodeBuddy CLI 原生版接入（`%LOCALAPPDATA%\codebuddy\bin\codebuddy.exe`），本机已经完成过一次登录，凭据保存在 `~/.codebuddy`。如果以后提示 `Authentication required`，双击同目录的 `login-workbuddy.cmd`，在打开的界面里输入 `/login` 完成一次浏览器授权即可。

### Kimi 登录

Kimi 用预编译版 Kimi Code CLI（`%LOCALAPPDATA%\kimi-cli\kimi.exe`），已经用设备码流程登录过，凭据在 `~/.kimi/credentials/kimi-code.json`。它需要 Git for Windows 的 bash，插件会自动把 `KIMI_CLI_GIT_BASH_PATH` 指向 WorkBuddy 自带的 PortableGit；如果以后登录失效，双击同目录的 `login-kimi.cmd`，或运行：

```powershell
& "$env:LOCALAPPDATA\kimi-cli\kimi.exe" login
```

### 豆包（Doubao）

豆包桌面版目前没有可用的编程接口：没有 CLI、没有对外本地 HTTP/CDP 端口，窗口的 Windows 无障碍树未开启（无法用 UI Automation 读写），网页版在当前网络会跳到区域限制页。所以它暂时不能被自动派活。可行替代：

1. 火山方舟/豆包 API：拿到 API key 后可通过 `config.agents` 加一个 OpenAI 兼容的 HTTP agent（插件当前的内置适配器是进程型，需要额外加一个 HTTP kind）。
2. 屏幕级 GUI 自动化：以截图 + 坐标点击 + OCR 读写豆包窗口，稳定性差，需要单独实现。


## 工具：`agent_hub`

| action | 作用 |
|---|---|
| `list` | 列出 agent（含角色/模型）、最近运行、任务板摘要 |
| `models` | 列出某个 agent 的模型：`[FREE]`/`[PAID]`、单价、reasoning 档位（默认 opencode，`free: true` 只看免费） |
| `usage` | 用量汇总：从各 agent 自己的记录里统计 tokens/费用（`days` 天数，默认 1；`refresh` 跳过 60s 缓存） |
| `set_model` | 持久化某个 agent 的模型选择（`agent`、`model`，如 `opencode/glm-5.3-flash-free#max`；空值恢复默认） |
| `refresh` | 重新探测本机 agent 并取版本号 |
| `pipeline` | **一键流水线**：`prompt` 是目标，大脑规划后自动把 `[EXECUTE]` 步骤交给手脚执行；可选 `agent`（大脑）、`hand`（手脚）、`maxSteps`（默认 3）、`review`（大脑复核） |
| `think` | 交给大脑思考/规划（`agent` 可指定 codex 或 kimi） |
| `execute` | 交给手脚执行具体任务（`agent` 可指定 opencode 或 workbuddy） |
| `run` | 给一个 agent 一段提示词并取回输出（`agent`、`prompt`、可选 `wait`/`timeoutMs`/`cwd`） |
| `delegate` | 通用转交：把任务和任务板一起写进提示词，返回该 agent 的报告 |
| `board` | `boardOp: list/add/update/remove`，维护共享任务板 |
| `status` | 查单次运行：详情、耗时、tokens、会话；支持历史记录（内存只留 30 条，更早的从 `runs.jsonl` 读） |
| `sessions` | 持久会话池：`list`（带 runs 次数、最后使用时间、是否可续聊）/ `prune` / `clear` |
| `reconcile` | 用 `runs.jsonl` 重建 `stats.json`（历史计数漂移时校准，单一事实源） |
| `cancel` | 取消某个正在运行的任务（`runId`）；排队/预检阶段也能取消 |

### Codex 的 Windows 沙箱

Codex 在 `workspace-write` 模式下要改写 `~/.codex/.sandbox-bin` 的 ACL（`SetNamedSecurityInfoW`），这一步会被 DSH 的文件沙箱拒绝，表现为“命令未能启动，错误代码 5”。本插件默认在 `cordis.patch.yml` 里给 codex 配了 `sandbox_mode="danger-full-access"`，命令执行恢复正常；DSH 仍持有外层权限与审批。想恢复 Codex 自身的沙箱，就删掉那条 `sandboxModes` 配置，并允许它修改该目录的 ACL。

## 配置（`cordis.patch.yml` 的 `config`）

```yaml
- id: agent-hub
  config:
    timeoutMs: 300000        # 单次运行默认超时（60000-900000，超出会被夹紧）
    sandboxModes:            # 覆盖某个 agent 的沙箱模式（目前只对 codex 有意义）
      codex: danger-full-access
    dataDir: ''              # 默认 <DSH_HOME>/agent-hub
    boardFile: ''            # 默认 <dataDir>/board.json
    ollamaAutoStart: true    # Ollama 服务未启动时是否自动拉起
    agents:                  # 追加/覆盖自定义 agent
      - id: my-agent
        name: My Agent
        executable: 'C:\path\to\agent.exe'
        args: ['--print', '{prompt}']   # 支持 {prompt}、{cwd}
        input: argv                     # 或 stdin（提示词写进标准输入）
        shell: false
```

## 2026-12-02 实战复盘修复

对 395 次真实运行（10/21–12/01）复盘后修掉的问题：

| 问题 | 修法 |
|---|---|
| opencode 的 `--format json` 事件流超过 240KB 被截断，解析失败后 output 变成原始 JSON | 改为流式增量解析（`createOpencodeStream`），边收边解，close 时用解析出的最终文本；截断也改为保留尾部 |
| `runs.jsonl` 首行带 BOM 导致 `JSON.parse` 抛错被静默跳过 | 所有状态文件统一 `readTextState()` 去 BOM（runs/stats/sessions/model-lists/model-overrides） |
| 用量只覆盖 opencode，workbuddy 无 model | workbuddy 标注 `codebuddy`；codex/kimi/workbuddy 的单次 run 从各自会话日志按 session id 精确回填 tokens（`token_usage_record` / `wire.jsonl` / `rawUsage`）；确实拿不到的显示「用量未统计」而不是 0 |
| 300s 默认超时被调用方放大到 23 分钟 | `timeoutMs` 硬限 60s–900s（schema + 代码双重夹紧） |
| `runs.jsonl` 只增不减 | 超过 8MB 自动轮转，保留最后 800 行（原子 rename） |
| stats 与 runs 计数漂移 | 合并为 `commitRun()`，统计与历史同一次提交 |
| 解析成功后被误标 `truncated` | 流式解析成功后清空该标志 |
| 面板每 3s 拉 121KB 全量数据 | 轮询改 `?lite=1`（只发元数据，30 条约 18KB）+ 展开时 `/agent-hub/run-detail` 拉单条；间隔 5s |
| kimi 每次冷启动 | 从 stderr 的 `kimi -r <uuid>` 捕获会话 id，支持 `-r` 续聊 |
| workbuddy 的 Git Bash 降级警告被吞掉 | `classifyStderr()` 提取告警到 `run.warnings`，面板展开可见 |
| `cancel` 依赖 active map，排队/预检窗口无法取消 | 改按 `run.status` 判定，清 timer，5 秒兜底落盘 |

回归：`node --check` 通过；opencode 实测输出 `STREAM-PARSE-OK`（纯文本、带 cost/tokens、`truncated=false`）；插件 toggle 重载正常。

## 实验特性（实战未使用）

Mission 运行时、项目记忆、技能沉淀、golden eval 是 V2.2 的实验能力：代码完整，但在 395 次真实运行里 **0 次调用**。

- 面板只显示这几项的计数；`lite` 快照不再下发 missions 列表。
- 需要时仍可用 `mission` / `memory` / `skill` / `eval` 动作，但不要把它们当默认路径。
- 下一轮若确认无用，直接从 snapshot 与面板移除，减少维护面。

## 安全与边界

- 面板数据通道走本机 `webServer` 的 `/agent-hub` 前缀路由，每次请求都用 `ctx.connection.admit()` 校验浏览器会话；非本机来源直接 403。
- 只允许启动上表与 `config.agents` 里登记的可执行文件，不提供任意命令执行。
- Codex 采用 `-a never`（不询问审批）+ `workspace-write` 沙箱；需要更严格时可在配置里把它换成只读（本插件的 codex 适配器固定参数，改动需编辑 `index.js`）。
- Ollama 自动拉起只在本机 11434 无响应时执行，且不会在插件卸载时结束该服务。

## 文件

- `index.js` — Host 半：发现、运行、任务板、HTTP API、`agent_hub` 工具
- `client.js` — Client 半：侧边栏图标 + 主面板
- `locale/{en,zh}.json`、`icon.svg` — 插件管理器展示信息
