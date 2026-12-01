#!/usr/bin/env python3
"""Agent Hub 自检：一条命令验证插件与运行数据的状态。

用法：python selfcheck.py [DSH_HOME]
退出码 0 = 全部通过，1 = 有失败项。
"""
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser(sys.argv[1] if len(sys.argv) > 1 else "~/.dsh")
DATA = os.path.join(HOME, "agent-hub")
RUNS = os.path.join(DATA, "runs.jsonl")
STATS = os.path.join(DATA, "stats.json")
SESSIONS = os.path.join(DATA, "sessions.json")
BOARD = os.path.join(DATA, "board.json")

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + ((" — " + detail) if detail else ""))
    return ok


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return default


# 1. syntax
for f in ("index.js", "client.js"):
    p = os.path.join(HERE, f)
    if not os.path.exists(p):
        check(f"{f} exists", False)
        continue
    if f == "index.js":
        r = subprocess.run(["node", "--check", p], capture_output=True, text=True)
        check("index.js syntax", r.returncode == 0, r.stderr.strip()[:160])
    else:
        check("client.js present", os.path.getsize(p) > 1000, f"{os.path.getsize(p)} bytes")

# 2. version
pkg = read_json(os.path.join(HERE, "package.json"), {})
version = pkg.get("version", "")
changelog = ""
try:
    with open(os.path.join(HERE, "CHANGELOG.md"), encoding="utf-8") as f:
        changelog = f.read(400)
except Exception:
    pass
check("package.json version", bool(version), version)
check("CHANGELOG mentions version", version in changelog, f"looking for {version}")

# README drifts silently; make it fail loudly instead.
try:
    with open(os.path.join(HERE, "README.md"), encoding="utf-8") as f:
        readme_head = f.read()
    declared = re.search(r"^Version (\d+\.\d+\.\d+)", readme_head, re.M)
    check("README version matches package.json", bool(declared) and declared.group(1) == version,
          f"README says {declared.group(1) if declared else 'nothing'}, package says {version}")
except Exception as e:
    check("README version matches package.json", False, str(e))

# 3. runs.jsonl
records = []
parse_errors = 0
bom = False
if os.path.exists(RUNS):
    with open(RUNS, "rb") as f:
        raw = f.read()
    bom = raw[:3] == b"\xef\xbb\xbf"
    for line in raw.decode("utf-8-sig", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            records.append(json.loads(line))
        except Exception:
            parse_errors += 1
check("runs.jsonl readable", os.path.exists(RUNS), f"{len(records)} records")
check("runs.jsonl no BOM", not bom)
check("runs.jsonl no corrupt lines", parse_errors == 0, f"{parse_errors} bad")

required = {"id", "agentId", "status", "startedAt"}
missing = [r.get("id", "?") for r in records if not required.issubset(r)]
check("runs have required fields", not missing, f"{len(missing)} incomplete")

running = [r for r in records if r.get("status") == "running"]
check("no stale running records", not running, f"{len(running)} left running")

bad_time = [r for r in records if r.get("finishedAt") and r.get("startedAt") and r["finishedAt"] < r["startedAt"]]
check("timestamps monotonic", not bad_time, f"{len(bad_time)} inverted")

size = os.path.getsize(RUNS) if os.path.exists(RUNS) else 0
check("runs.jsonl below rotation threshold", size < 8 * 1024 * 1024, f"{size/1024:.0f} KB / 8192 KB")

# 4. stats consistency
stats = read_json(STATS, {})
agents = stats.get("agents", {})
counts = {}
for r in records:
    counts[r.get("agentId")] = counts.get(r.get("agentId"), 0) + 1
drift = {a: v.get("runs", 0) - counts.get(a, 0) for a, v in agents.items()}
drift = {a: d for a, d in drift.items() if d != 0}
check("stats matches runs", not drift, str(drift) if drift else f"{len(agents)} agents")

# 5. sessions
sessions = read_json(SESSIONS, {})
threads = sessions.get("threads", {})
bad_sessions = []
for thread, bucket in threads.items():
    if not isinstance(bucket, dict):
        bad_sessions.append(thread)
        continue
    for agent_id, rec in bucket.items():
        if not isinstance(rec, dict) or not rec.get("sessionId"):
            bad_sessions.append(f"{thread}/{agent_id}")
check("sessions well formed", not bad_sessions, f"{len(threads)} threads")


def clock(ts):
    import datetime
    return datetime.datetime.fromtimestamp(ts / 1000).strftime("%Y-%m-%d") if ts else "-"


if threads:
    newest = max((v.get("updatedAt", 0) for t in threads.values() for v in t.values()), default=0)
    check("sessions have timestamps", newest > 0, f"newest {clock(newest)}")

# 6. board
board = read_json(BOARD, {})
items = board.get("items", []) if isinstance(board, dict) else []
bad_items = [i for i in items if not i.get("id") or not i.get("title")]
check("board well formed", not bad_items, f"{len(items)} items")

# 7. payload estimate (what the panel polls)
last = records[-30:]
if len(last) < 5:
    check("lite snapshot is small", True, f"skipped (only {len(last)} records)")
else:
    full = len(json.dumps(last, ensure_ascii=False).encode())
    lite = len(json.dumps([{k: r.get(k) for k in ("id", "agentId", "agentName", "model", "status", "thread", "owner",
                                                  "sessionId", "sessionMode", "cost", "tokens", "warnings", "error",
                                                  "exitCode", "startedAt", "finishedAt", "truncated", "cwd")} for r in last],
                          ensure_ascii=False).encode())
    check("lite snapshot is small", lite < full * 0.4, f"{lite/1024:.1f} KB vs full {full/1024:.1f} KB")

# 8. dead-code scan
try:
    src = open(os.path.join(HERE, "index.js"), encoding="utf-8").read()
    defs = re.findall(r"^(?:async )?function\s+([A-Za-z0-9_$]+)\s*\(", src, re.M)
    unused = [n for n in defs if len(re.findall(r"(?<![A-Za-z0-9_$.])" + re.escape(n) + r"\s*\(", src)) <= 1
              and len(re.findall(r":\s*" + re.escape(n) + r"\b", src)) == 0]
    check("no unreferenced functions", not unused, str(unused))
    check("no console.log/debugger", "console.log(" not in src and "debugger" not in src)
except Exception as e:
    check("dead-code scan", False, str(e))

failed = [n for n, ok, _ in results if not ok]
print()
print(f"{len(results) - len(failed)}/{len(results)} checks passed")
if failed:
    print("failed: " + ", ".join(failed))
sys.exit(1 if failed else 0)
