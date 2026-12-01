# Demo

Three commands, in order. All output below is real, from a Windows machine with
Codex, Kimi, OpenCode and WorkBuddy installed.

## 1. What is on this machine

```
agent_hub { action: "list" }
```

```
Roles: brain=codex/kimi | hands=opencode/workbuddy
Agents: codex(brain), ollama, opencode(hands), zcode, workbuddy(hands), kimi(brain), claude (missing), gemini (missing)
Board: empty
```

Two strong models with quota, two cheap executors, one local model. Everything
below is decided from this list.

## 2. One sentence, the whole loop

```
agent_hub {
  action: "auto",
  cwd: "C:/work/scratch",
  prompt: "在 C:/work/scratch 下创建 ok.txt，内容一行 AUTO-OK。"
}
```

```
Pipeline: Codex (brain) → OpenCode (hands)
Goal: 在 C:/work/scratch 下创建 ok.txt，内容一行 AUTO-OK。
Plan source: json | plan goal: 在 C:/work/scratch 下创建 ok.txt，内容仅一行 AUTO-OK。
Worktree: off (not a git repository)

PLAN:
{"goal":"...","steps":[{"id":"s1","action":"使用 PowerShell 执行 Set-Content ... 使内容仅为一行 AUTO-OK。","agent":"auto","dependsOn":[],"risk":"low","verify":{"type":"fileContains","path":"...\\ok.txt","text":"AUTO-OK","shell":"powershell","expectExit":0}}]}

EXECUTED STEPS (1, parallel=2):
1. [done] agent=opencode attempts=1 verify=passed(content matched: ...\ok.txt)
   [cost=$0.0031 tokens=3748in/148out/42reasoning]

Elapsed: 26.0s, total cost: $0.0031
Board task: fbf27a80 [done] Pipeline: 在 ... 下创建 ok.txt
```

Note what the caller did **not** do: choose an agent, write a prompt for it,
decide how to verify, or check the result. One sentence in, verified artifact out,
26 seconds, three tenths of a cent.

## 3. When the work is already written down

```
agent_hub {
  action: "script",
  code: "print('merged-script-ok', sum(range(10)))",
  interpreter: "python"
}
```

```
Script OK  agent=opencode  interp=python  exit=0  4528ms

--- stdout ---
merged-script-ok 45
```

The hand is not asked to understand the script. It is asked to run one command
and paste the output, which is why the answer comes back verbatim.

---

## Recording it

If you want a terminal GIF for a README: `asciinema rec demo.cast`, run the three
calls above, `asciinema upload demo.cast`. For a silent 15-second clip, crop a
1280x720 region around the terminal and start it just before step 2.
