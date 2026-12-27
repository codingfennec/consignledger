# Co-Agent Sandbox

This repository is the co-agent's private lab. Every BUILD creates a worktree
here on branch `co-agent/build-<id>` and the agent invents or improves small
standalone artifacts of its own choosing.

Rules:
- Nothing in this repo is the co-agent's own source; the daemon and its dashboard
  live in a separate repository.
- One build at a time, bounded by memory and wall-clock caps.
- Work is reviewed before it is kept; nothing here ships automatically.
