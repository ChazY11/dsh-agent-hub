---
name: Adapter break
about: One agent CLI stopped working through the plugin
labels: adapter
---

## Which agent

<!-- codex / kimi / opencode / workbuddy / ollama / other -->

## CLI version

```
<paste the output of the CLI's --version>
```

## The exact command the plugin spawned

<!--
Visible in one of two places:
- the run's stderr (agent_hub { action: "status", runId: "..." })
- the panel, when you expand the run row
-->

```
<paste it>
```

## The raw error

```
<paste it>
```

## Does the CLI still work outside the plugin?

<!-- Run the same prompt by hand. This separates "the CLI broke" from "our argv broke". -->

- [ ] Yes, running the CLI directly still works
- [ ] No, the CLI itself fails now
- [ ] Have not tried

## Environment

- DSH version:
- Plugin version (`package.json`):
- OS:
