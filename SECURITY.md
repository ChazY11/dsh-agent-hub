# Security

## What this plugin keeps on disk

| Path | Contents |
|---|---|
| `<DSH_HOME>/agent-hub/runs.jsonl` | Every run: prompt, stdout, stderr, cwd, tokens, cost |
| `<DSH_HOME>/agent-hub/sessions.json` | Agent session ids per thread, used for resume |
| `<DSH_HOME>/agent-hub/board.json` | The shared task board |
| `<DSH_HOME>/agent-hub/scripts/` | Scripts materialised from inline `code` |

**`runs.jsonl` stores prompts and outputs verbatim.** If you point this plugin at
client code or private infrastructure, treat that directory as sensitive. It is
listed in `.gitignore` for exactly this reason.

No telemetry. Nothing is uploaded anywhere by this plugin. Cost and token figures
are read from each CLI's own local logs.

## Credentials

This plugin does not store credentials. It inherits whatever the agent CLIs
already have:

- Codex, Kimi, OpenCode and WorkBuddy each keep their own login.
- Nothing is written into `cordis.patch.yml`.
- The optional `sandboxModes` setting changes a CLI's own sandbox mode; it does
  not move any secret.

## Code execution

`agent_hub { action: "script" }` runs a file you name, through an agent CLI.
It does not evaluate the file itself and it does not sandbox it. The agent CLI's
own approval and sandbox settings decide what that file may touch.

## Reporting

Open a `Security` issue, or if the report itself is sensitive, contact the
maintainer through the GitHub profile listed on the repository. Please do not
include working exploit details or live credentials in a public issue.

Expect an acknowledgement within a few days. This is a personal project, not a
funded product, so there is no paid response window.
