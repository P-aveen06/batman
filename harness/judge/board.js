import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { RUN_STARTED_AT } from "../../board/src/ui/run-config.js";
import { subprocessEnv } from "../lib/config.js";
import { runProcess } from "../lib/run-shell.js";
import { ROOT } from "./settings.js";

const BOARD = join(ROOT, "board");
const WRANGLER = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const VITE = join(ROOT, "node_modules", "vite", "bin", "vite.js");
const SITE = fileURLToPath(new URL("./site/", import.meta.url));
const DATABASE = "nightshift-board";
const COMMAND_MS = 180_000;
const READY_MS = 90_000;

const boardEnv = () => ({ ...subprocessEnv(), CI: "1", WRANGLER_SEND_METRICS: "false" });

async function run(label, script, args) {
    let output = "";
    const onOutput = (chunk) => { output = (output + chunk).slice(-2_000); };
    const { code } = await runProcess(process.execPath, [script, ...args], {
        cwd: BOARD, env: boardEnv(), timeoutMs: COMMAND_MS, onStdout: onOutput, onStderr: onOutput,
    });
    if (code !== 0) throw new Error(`${label} failed:\n${output}`);
}

// The board counts from the start of the real run on 23 December. Here it counts from the first start of this judge run.
export async function countFrom(siteDir, startedAt) {
    const assets = join(siteDir, "assets");
    for (const name of (await readdir(assets)).filter((file) => file.endsWith(".js"))) {
        const code = await readFile(join(assets, name), "utf8");
        if (code.includes(RUN_STARTED_AT)) await writeFile(join(assets, name), code.replaceAll(RUN_STARTED_AT, startedAt));
    }
}

// The board's own page, with the bar that says what is simulated and holds the plug's two buttons.
export async function addBar(siteDir) {
    const page = join(siteDir, "index.html");
    const html = await readFile(page, "utf8");
    const tags = `<link rel="stylesheet" href="/judge/bar.css">\n<script type="module" src="/judge/bar.js"></script>\n</head>`;
    await cp(SITE, join(siteDir, "judge"), { recursive: true });
    await writeFile(page, html.replace("</head>", tags));
}

// The real board, with a database of its own in the judge folder. The empty project that the migrations add is taken out.
export async function prepareBoard(dir) {
    const ready = join(dir, "board-ready");
    const [state, site] = [join(dir, "board"), join(dir, "site")];
    if (!existsSync(WRANGLER) || !existsSync(VITE)) throw new Error("Run npm ci in the batman folder first.");
    if (!existsSync(ready)) {
        await rm(state, { recursive: true, force: true });
        const database = ["d1", "migrations", "apply", DATABASE, "--local", "--persist-to", state];
        await run("The board's database", WRANGLER, database);
        await run("The board's database", WRANGLER, ["d1", "execute", DATABASE, "--local", "--persist-to", state,
            "--command", "DELETE FROM projects WHERE id = 'todo-app'"]);
        await writeFile(ready, new Date().toISOString());
    }
    await run("The board's page", VITE, ["build", "--outDir", site, "--emptyOutDir", "--logLevel", "error"]);
    await countFrom(site, await readFile(ready, "utf8"));
    await addBar(site);
    return { state, site };
}

async function answers(url) {
    try {
        return (await fetch(url, { signal: AbortSignal.timeout(5_000) })).ok;
    } catch {
        return false;
    }
}

export async function startBoard({ state, site, port, token }) {
    const child = spawn(process.execPath, [WRANGLER, "dev", "--ip", "127.0.0.1", "--port", String(port),
        "--inspector-port", String(port + 1), "--persist-to", state, "--assets", site, "--var", `HARNESS_TOKEN:${token}`,
        "--show-interactive-dev-session=false", "--log-level", "error"], {
        cwd: BOARD, env: boardEnv(), detached: true, stdio: ["ignore", "ignore", "inherit"],
    });
    const url = `http://127.0.0.1:${port}`;
    const stop = () => {
        try {
            process.kill(-child.pid, "SIGTERM");
        } catch {
            // The board has already stopped.
        }
    };
    const deadline = Date.now() + READY_MS;
    while (!await answers(`${url}/api/projects`)) {
        if (child.exitCode !== null || Date.now() > deadline) {
            stop();
            throw new Error("The board did not start.");
        }
        await sleep(300);
    }
    return { url, stop };
}
