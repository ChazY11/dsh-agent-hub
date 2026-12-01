# Contributing

## Before you open a PR

```bash
node --check index.js
python selfcheck.py
```

Both must pass. `selfcheck.py` validates the runtime data contract (`runs.jsonl`, `stats.json`, `sessions.json`, `board.json`), the panel payload size, and scans for dead code — it is the cheapest way to catch a regression before review.

## What is easy to contribute

- **A new agent adapter.** Most value, lowest risk. The adapter is a plain object in `ADAPTERS` (`index.js`) with `id`, `locate()`, `argv()`, and optionally `parseOutput` / `prepare` / `captureSession`. Include the CLI version you tested with and one real run's output in the PR description.
- **Usage extraction.** If a CLI writes token/cost data to a local log, a `read<Agent>RunUsage(startedAt, sessionId)` style reader can attach it to the run record. Per-call records are summed; do not estimate.
- **Verifier improvements.** `runVerifyCommand` is security-sensitive: it must never execute a workspace shim, and a missing command must be classified as an infrastructure error rather than a failed check.

## What needs more care

- **The pipeline scheduler.** `start()` returns a handle immediately and callers poll with `waitFor()`. Do not reintroduce blocking behaviour — it is what made `wait=false` and `cancel` broken for months.
- **Output handling.** Agent output can be hundreds of KB. Parse event streams incrementally instead of buffering, or a long run will lose its answer to a truncation.
- **Anything that writes to `runs.jsonl`.** Use `commitRun()` so stats and history move together. Two paths writing separately is how the counters drifted.

## Reporting an adapter break

Include:

1. the CLI name and `--version` output,
2. the exact command this plugin spawned (visible in the run's `stderr` or the panel),
3. the raw error,
4. whether plain CLI usage still works outside the plugin.

## Data in issues

Run records contain prompts and outputs verbatim. Redact local paths, private hostnames and anything from a client engagement before pasting logs into an issue.
