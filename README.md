# Agent Hub

A [DeepSeek Harness](https://github.com/deepseek-ai/dsh) plugin that turns the CLI coding agents already installed on your machine into one team: **brains** that plan, **hands** that execute, and you (DSH) orchestrating — without leaving the conversation.

> 中文文档：[README.zh.md](README.zh.md)

[![selfcheck](https://github.com/ChazY11/dsh-agent-hub/actions/workflows/selfcheck.yml/badge.svg)](https://github.com/ChazY11/dsh-agent-hub/actions/workflows/selfcheck.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![runs](https://img.shields.io/badge/real%20runs-430%20%C2%B7%2094.4%25-brightgreen)](#what-this-has-actually-run)

![pipeline](docs/pipeline.svg)

## Why another multi-agent tool

Most multi-agent dashboards are *separate apps*: you leave your editor, open a TUI or a web panel, and manage sessions there.

Agent Hub is a **plugin inside the harness you are already talking to**. One sentence in chat starts the whole loop — plan, review, parallel execution, verification, merge, task board — and the result lands in the same conversation. No second window, no session handoff.

```
you: "把这个目录拆成三个模块，顺带补测试"
  │
  ├─ brain  (Codex / Kimi)      → JSON plan with steps + verify conditions
  ├─ critic (the other family)  → review the plan, block on blockers
  ├─ hands  (OpenCode / WorkBuddy) → run steps in parallel git worktrees
  ├─ verifier                   → fileExists / fileContains / command exit code
  ├─ merge                      → --no-ff back to the base branch
  └─ board                      → shared task board, visible to every session
```

## What this has actually run

This is not a demo. 430 runs over 43 days on one machine (2026-10-21 → 2026-12-02), on that machine's own code:

| | |
|---|---|
| Runs | 430 |
| Completed | 406 (94.4%) |
| Executor split | OpenCode 351 · WorkBuddy 29 · Kimi 23 · Codex 19 · Ollama 8 |
| Median wall time | 36s (p90 167s, longest 24 min) |
| Total spend | **$0.50 for the whole period** |
| Input tokens | 701k |

The failures are in there too: 12 timeouts, 8 errors, 4 cancellations. That distribution is why `verify` exists per step, why a refusal gets retried once, and why a run can be cancelled rather than waited out.

## What it does

Three commands with real output, if you would rather see it than read it: [docs/demo.md](docs/demo.md).

| Capability | Detail |
|---|---|
| **Agent discovery** | Finds installed `codex`, `kimi`, `opencode`, `workbuddy`/`codebuddy`, `ollama`, `claude`, `gemini`, `zcode` |
| **Role routing** | `brain` / `hands` are config, not hardcoded; each step is routed by type |
| **Structured plans** | A brain returns strict JSON (`goal` + `steps[{id,action,agent,dependsOn,verify}]`), with a text fallback |
| **Plan review** | An independent critic from another model family reviews the draft; unresolved blocker/major stops execution |
| **Parallel execution** | Dependency DAG, up to N concurrent steps, same agent serialized |
| **Worktree isolation** | Each parallel step gets its own git worktree + branch, then `git merge --no-ff` in order; conflicts keep the worktree and mark the pipeline blocked |
| **Verification** | `fileExists` / `fileContains` / `command` with explicit `shell`, hardened against workspace shims |
| **Budgets** | Per-pipeline cost and time caps, per-step token limit |
| **Session reuse** | Same `thread` resumes the agent session (OpenCode / Codex / Kimi / WorkBuddy) |
| **Usage accounting** | Per-run tokens and cost, read back from each CLI's own session logs by session id |
| **Shared board** | Task board with per-item CAS, reload-before-write so concurrent DSH sessions don't clobber each other |

## Requirements

- A [DeepSeek Harness](https://github.com/deepseek-ai/dsh) profile (the plugin loads through Cordis patches).
- At least one agent CLI on `PATH` or in its usual install location. Nothing is bundled.

## Install

```bash
# 1. put this folder somewhere stable
git clone <this repo> ~/.dsh/plugins/agent-hub

# 2. register it in your profile's package.json
#    "dependencies": { "@local/agent-hub": "link:/absolute/path/to/agent-hub" }
#    "dsh": { "profile": { "bundles": ["@local/agent-hub"] } }

# 3. install and reload
pnpm install --dir ~/.dsh/profiles/<your-profile>
```

The bundle patch (`cordis.patch.yml`) inserts the plugin with defaults; override any of them from your profile's `cordis.patch.yml`.

## Usage

The `agent_hub` tool is the whole surface:

| action | purpose |
|---|---|
| `pipeline` | Full loop: brain plans → review → hands execute → verify → merge → board |
| `run` / `delegate` | One prompt to one agent (`thread` resumes that agent session) |
| `start` / `status` / `cancel` | Start a run asynchronously, poll it, stop it |
| `think` / `execute` | Plan only / execute one concrete step |
| `script` | Run a script file through a hand and get its raw stdout (`dry` previews the prompt) |
| `list` / `models` / `set_model` / `refresh` | Discovery, pricing-aware model list, model override |
| `usage` | Aggregated tokens/cost per agent, read from the CLIs' own logs |
| `sessions` | Persistent session pool (`list` / `prune` / `clear`) |
| `board` | Shared task board |
| `reconcile` | Rebuild `stats.json` from `runs.jsonl` |

## Script dispatch

Some work is already written down — a migration, a batch job, a regression script. Asking a hand to *understand* it only invites reinterpretation. `script` hands over one command and asks for one thing back:

```
agent_hub { action: "script", script: "C:/work/check.py", interpreter: "python" }
```

The prompt the hand receives is mechanical on purpose:

> Run this exact command in the shell and paste the complete stdout unmodified: …
> Do not add analysis, recommendations, warnings, or interpretation.

- `dry: true` returns the command and the exact prompt without dispatching
- inline `code` is written under the plugin's data dir and executed from there
- a detected refusal is retried once with a tighter prompt; the better of the two results wins
- `python` / `pwsh` / `node` / `bash` / `cmd` / `none` (run the file itself)

Because it goes through the normal run pipeline, a script run lands in `runs.jsonl`, carries token and cost accounting, and can be cancelled like any other.

## Configuration

```yaml
- id: agent-hub
  config:
    timeoutMs: 300000          # 60000–900000, clamped
    maxParallel: 2             # concurrent steps in a batch
    maxConcurrentRuns: 4       # global run cap
    perAgentRuns: 2            # per-agent run cap
    taskBudgetUsd: 2
    taskMaxMs: 900000
    worktree: auto             # auto | always | off
    planReview: auto           # auto | always | off
    planReviewRounds: 2
    diffReview: auto
    stepTokenLimit: 0
    sessionTtlDays: 7
    roles:
      brain: [codex, kimi]
      hands: [opencode, workbuddy]
    models:
      opencode: opencode/deepseek-v4.1-flash-free#max
    sandboxModes:              # see the Codex note below
      codex: danger-full-access
```

## A note on Codex and the Windows sandbox

On Windows, Codex in `workspace-write` mode rewrites the ACL of `~/.codex/.sandbox-bin` (`SetNamedSecurityInfoW`). When DSH itself runs under a file sandbox, that call is denied and **every command Codex tries to run fails with error 5** — the agent still answers, but it cannot touch the filesystem.

This plugin's default bundle patch therefore sets `sandbox_mode="danger-full-access"` for Codex. DSH still holds the outer permission layer. If you want Codex's own sandbox back, drop the `sandboxModes` entry and allow it to modify that directory — the two sandboxes do not currently compose on Windows.

## Data, logs and privacy

- Runtime state lives in `<DSH_HOME>/agent-hub/` (`runs.jsonl`, `stats.json`, `sessions.json`, `board.json`, `models.json`).
- `runs.jsonl` stores **prompts and outputs verbatim**, and `sessions.json` stores agent session ids. Treat that directory as sensitive; it is in `.gitignore` for a reason.
- Usage numbers are read from each CLI's own local logs (Codex rollouts, Kimi `wire.jsonl`, CodeBuddy session files). Nothing is uploaded anywhere by this plugin.

## Self-check

```bash
python selfcheck.py          # 18 checks: syntax, data contract, payload size, dead code
```

CI runs the same script on every push (`.github/workflows/selfcheck.yml`).

## Tested with

| Agent | Notes |
|---|---|
| Codex CLI 0.163.x | plan + review + execution; usage from `token_usage_record` |
| Kimi Code (`kimi-code/k3`) | plan + review; session id parsed from stderr |
| OpenCode (`deepseek-v4-pro`, `*-free`) | main executor; cost/tokens from the JSON event stream |
| WorkBuddy / CodeBuddy | execution; usage from `providerData.rawUsage` |
| Ollama (`qwen3:8b`) | local brain; usage from the HTTP API |

Agent CLIs change often. Adapter breakage is the most likely kind of issue — open one with the CLI version and the failing command line.

## Related work

The DSH ecosystem is large (~4000 plugins, ~197 of them in orchestration), and a few projects overlap with this one. The closest:

- [dsh-ensemble](https://github.com/star-chase/dsh-ensemble) — dispatcher agent, team of specialists, one shared task table, high-risk approval gates
- [dsh-pipeline-executor](https://dsh-plugins.tech/plugins/plugin.discovery.598da3ce0899db53a43b7e2b) — multi-agent pipeline execution
- [dsh-cybernetics](https://github.com/MarchLiu/dsh-cybernetics) — durable background rounds, executor substrate

What Agent Hub combines that we have not seen together elsewhere:

1. **Plan review across model families.** The brain drafts, a critic from a *different* family reviews it, and an unresolved blocker or major stops the run before any file is touched.
2. **Worktree-isolated parallel execution** with ordered `--no-ff` merge, and a conflict path that keeps the worktree instead of discarding it.
3. **Per-run accounting read back from each CLI's own logs**, not estimated from prompt length.
4. **Script dispatch** — handing a hand one command instead of a task description, so the work is executed rather than reinterpreted.

If you only need scheduling plus a task board, dsh-ensemble is a good fit and offers approval gates this plugin does not. We would rather point that out than pretend the space is empty.

## Status

Version 1.3.0. Four surfaces — the Mission runner, project memory, skill replay and golden evals — are still experimental: they stay in the code and on the panel, but they are not part of the tool surface unless you set `config.experimental: true`. The core pipeline path is the stable part.

## Publishing

The package name is intentionally `@local/agent-hub` so it works as a local `link:` dependency. To publish, rename it and keep `cordis.patch.yml` in sync:

```bash
sed -i 's/@local\/agent-hub/your-name/g' package.json cordis.patch.yml
```

## License

MIT — see [LICENSE](LICENSE).

---

## License — MIT with Anthropic / Claude exclusion

This repository is open source under the MIT License for everyone, **except** Anthropic PBC and its affiliates, Claude / Claude AI ("Cloud AI"), Claude Code and the Anthropic API, and anyone using those products or services in connection with this repository: they are not granted any rights and are prohibited from accessing, copying or using the software. See [LICENSE](LICENSE) for the full terms.

本仓库继续以 MIT 许可开源；但 Anthropic 公司及其关联方，以及通过 Claude / Claude AI（“Cloud AI”）、Claude Code、Anthropic API 等 Anthropic 产品或服务接触、使用本软件的任何个人或实体，均不在授权范围内，禁止访问、复制、运行、修改或分发。完整条款见 [LICENSE](LICENSE)。
