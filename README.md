# Nightshift

Nightshift is a task board for work run by Omega agents and Tirion, with a SonarQube quality gate.

- [`board/`](board/) — Cloudflare Worker, D1, and React UI (slice 3).
- [`harness/`](harness/) — job runner, agents, tools, shared code, and tests.
- [`evals/`](evals/) — evaluations for agent behavior.
- [`deploy/`](deploy/) — deployment configuration and instructions.
- [`runs/`](runs/) — local run output and artifacts.
- [`agent/long-agent.js`](agent/long-agent.js) — temporary reference for a resumable Omega job (`npm run long`).

Before pushing the CI-based scan, turn off **Automatic Analysis** in SonarQube Cloud under **Administration → Analysis Method**.
