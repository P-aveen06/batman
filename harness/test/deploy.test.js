import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readHarnessConfig } from "../lib/config.js";
import { readProjects } from "../lib/projects.js";

const deployDir = new URL("../../deploy/", import.meta.url);
const readDeploy = (name) => readFileSync(new URL(name, deployDir), "utf8");
const exec = promisify(execFile);

function directives(text) {
    return text.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
}

test("the systemd unit runs the harness with the required environment and lifecycle settings", () => {
    const unit = directives(readDeploy("nightshift-harness.service"));
    assert.deepEqual(unit.filter((line) => line.startsWith("EnvironmentFile=")), [
        "EnvironmentFile=/etc/nightshift/opencode.env",
        "EnvironmentFile=/etc/nightshift/github.env",
        "EnvironmentFile=/etc/nightshift/sonar.env",
        "EnvironmentFile=/etc/nightshift/harness.env",
    ]);
    for (const line of [
        "User=paveenkumar",
        "Group=nightshift",
        "Environment=HARNESS_DATA_DIR=/var/lib/nightshift",
        "Environment=OMEGA_TRACE_DIR=/var/lib/nightshift/state/logs/traces",
        "Environment=TIRION_RUN_AS=tirion",
        "Environment=TIRION_BIN=/usr/local/bin/tirion",
        "UMask=0007",
        "ProtectHome=read-only",
        "KillMode=control-group",
        "TimeoutStopSec=10min",
        "PrivateTmp=yes",
        "Restart=on-failure",
    ]) {
        assert.ok(unit.includes(line), `Missing unit directive: ${line}`);
    }
    const writePaths = unit.filter((line) => line.startsWith("ReadWritePaths="))
        .flatMap((line) => line.slice("ReadWritePaths=".length).split(/\s+/u));
    assert.ok(writePaths.includes("/var/lib/nightshift"));
    assert.ok(unit.includes("ProtectSystem=full"));
    assert.ok(writePaths.includes("/home/tirion"));
});

test("the sudoers drop-in grants only the Tirion command as tirion", () => {
    assert.deepEqual(directives(readDeploy("sudoers-nightshift-tirion")), [
        "Defaults:paveenkumar !requiretty",
        "Defaults:paveenkumar umask=0007",
        "Defaults:paveenkumar umask_override",
        'Defaults!/usr/local/bin/tirion env_keep += "npm_config_cache npm_config_logs_dir"',
        "paveenkumar ALL=(tirion) NOPASSWD: /usr/local/bin/tirion *",
    ]);
});

test("the installer uses strict Bash syntax and does not print environment secrets", async () => {
    const script = readDeploy("install.sh");
    assert.match(script, /^#!\/(?:usr\/bin\/env bash|bin\/bash)\r?\nset -euo pipefail\r?\n/u);
    assert.match(script, /^visudo\s+-cf\s+/mu);
    assert.doesNotMatch(script, /\bcat\s+["']?\/etc\/nightshift\b/u);
    assert.doesNotMatch(script, /\becho\b[^\r\n]*\$\{?\w*(?:TOKEN|KEY|SECRET)\w*/u);
    await exec("bash", ["-n", fileURLToPath(new URL("install.sh", deployDir))]);
});

test("the installer provisions the shared npm cache and logs with setgid permissions", () => {
    const script = readDeploy("install.sh").replace(/\\\r?\n/gu, "");
    assert.match(script, /install -d -o paveenkumar -g nightshift -m 2770 --\s+"\$data_dir\/workspaces" "\$data_dir\/npm-cache" "\$data_dir\/npm-cache\/_logs"/u);
});

test("deployment keeps environment files private to root", () => {
    const script = readDeploy("install.sh").replace(/\\\r?\n/gu, "");
    assert.match(script, /600:root:root/u);
    assert.doesNotMatch(script, /640:root:nightshift/u);
    assert.doesNotMatch(script, /\b(?:chgrp|chown)\b[^\r\n]*[ \t:'"]nightshift(?=\s|['"]|$)/mu);
    assert.doesNotMatch(script, /\binstall\b(?=[^\r\n]*\/etc\/nightshift\b)[^\r\n]*(?:[ \t]-g[ \t]+|[ \t]--group[= \t])["']?nightshift\b/u);

    const readme = readDeploy("README.md");
    assert.doesNotMatch(readme, /root:nightshift[^\r\n]*env|env[^\r\n]*root:nightshift/iu);
    assert.match(readme, /\b0600\b/u);
});

test("pull-logs.sh is an executable strict script that downloads all log sources, including the per-card traces", async () => {
    const path = fileURLToPath(new URL("pull-logs.sh", deployDir));
    assert.ok((statSync(path).mode & 0o111) !== 0, "pull-logs.sh must be executable");
    const script = readDeploy("pull-logs.sh");
    assert.match(script, /^#!\/usr\/bin\/env bash\r?\n(?:#[^\r\n]*\r?\n)*set -euo pipefail\r?\n/u);
    for (const source of ["logs/omega-trace.json", "logs/traces", "logs/tirion.jsonl", "run-log.jsonl", "journal"]) {
        assert.ok(script.includes(source), `pull-logs.sh must mention ${source}`);
    }
    await exec("bash", ["-n", path]);
});

test("the systemd unit loads the projects file as a credential, right after the environment files", () => {
    assert.match(readDeploy("nightshift-harness.service"),
        /^EnvironmentFile=\/etc\/nightshift\/harness\.env\r?\n# \/etc\/nightshift is root-only, so systemd hands the service a readable copy\.\r?\nLoadCredential=projects\.json:\/etc\/nightshift\/projects\.json\r?\n/mu);
});

test("the installer checks the projects file like the env files, and validates it with the harness parser", () => {
    const script = readDeploy("install.sh").replace(/\\\r?\n/gu, "");
    assert.match(script, /for env_file in \/etc\/nightshift\/\{opencode,github,sonar,harness\}\.env \/etc\/nightshift\/projects\.json; do/u);
    assert.match(script, /if \[\[ -f \/etc\/nightshift\/projects\.json \]\] && ! "\$node_path" "\$deploy_dir\/harness\/lib\/check-projects\.js" \/etc\/nightshift\/projects\.json; then/u);
    assert.ok(script.indexOf("check-projects.js") < script.indexOf("Install and enable the systemd unit"));
    assert.ok(existsSync(new URL("../lib/check-projects.js", import.meta.url)));
});

test("the example projects file is valid for the harness, and lists the todo app with today's commands", () => {
    const config = readHarnessConfig({ BOARD_URL: "http://127.0.0.1", HARNESS_TOKEN: "deploy-check" });
    const projects = readProjects(config, { HARNESS_PROJECTS_FILE: fileURLToPath(new URL("projects.example.json", deployDir)) });
    assert.deepEqual(projects.ids, ["todo-app", "placeholder-app"]);
    const todo = projects.configFor("todo-app");
    assert.equal(todo.repoUrl, "https://github.com/P-aveen06/nightshift-todo-app");
    assert.equal(todo.repo, "P-aveen06/nightshift-todo-app");
    assert.equal(todo.sonar.projectKey, "P-aveen06_nightshift-todo-app");
    assert.equal(todo.sonar.organization, "p-aveen06");
    assert.deepEqual(todo.app, {
        installCmd: "npm ci", testCmd: "npm test", buildCmd: "npm run build --workspace web",
        startCmd: "npm start --workspace server", readyPath: "/",
    });
});
