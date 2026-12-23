# The judge run

Try Batman without any keys: `npm ci`, then `npm run judge` from the repository root (Node 22.18 or later, macOS or Linux). In GitHub Codespaces it starts by itself. Open the address it prints, turn on **Project** and **Autopilot**, and use the plug buttons at the bottom of the page.

- **Real:** the board and its database, the dispatcher and its jobs, three of the four Omega agents (Planner, Builder and Shipper) and their journal, Git, the app's tests and acceptance checks, and the kill (SIGKILL).
- **Simulated:** the AI model's answers (`model.js`), Tirion (`tirion.js`), and SonarQube and GitHub's pull requests (`services.js`). The quality gate always passes, because nothing is analysed, so the fourth agent, the Gatekeeper, has nothing to do.

`front.js` is the one address a judge opens. `harness.js` passes the stand-ins to the same dispatcher and jobs that the real run uses. Its run log says `SIMULATED` on every line. Everything it writes is in `.judge/`, which Git ignores. `npm run judge -- --reset` starts over.

One thing is faster here than on the live board: the judge run tells its board about a pulled plug at once (`stops.js`). The live board notices after 3 minutes of silence.
