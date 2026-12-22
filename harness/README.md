Nightshift's Node.js harness for running jobs with Omega agents and Tirion.

`INTEGRATION_BRANCH` defaults to `agent/integration` (must use the `agent/` namespace).
`BASE_BRANCH` defaults to `main`.

## Projects

`HARNESS_PROJECTS_FILE` names a JSON file that lists several repos, one entry per project. Under systemd the file is read from `$CREDENTIALS_DIRECTORY/projects.json` when the unit loads it. A claimed card's project id (from the board) picks the repo, Sonar project, and app commands for the whole card. Without a projects file the harness works on `HARNESS_REPO_URL` alone. The format is in `deploy/projects.example.json`; `node lib/check-projects.js <file>` validates a file with the same parser the harness uses.
