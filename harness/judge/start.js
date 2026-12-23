import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { subprocessEnv } from "../lib/config.js";
import { runLogFile } from "../lib/run-log.js";
import { prepareBoard, startBoard, startFront } from "./board.js";
import { createPlug } from "./plug.js";
import { createJudgeServer } from "./server.js";
import { createServices } from "./services.js";
import { publicUrl, ROOT } from "./settings.js";
import { loadDemo } from "./tickets.js";

const HARNESS = fileURLToPath(new URL("./harness.js", import.meta.url));
const TIRION = fileURLToPath(new URL("./tirion.js", import.meta.url));
const PORT = 8787;

const QUOTE_IN_SHELL = String.raw`'\''`;
const quoted = (text) => `'${text.replaceAll("'", QUOTE_IN_SHELL)}'`;

// The harness starts Tirion as one executable file, so the stand-in gets a small one that calls Node.
async function tirionCommand(dir) {
    const file = join(dir, "simulated-tirion");
    await writeFile(file, `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(TIRION)} "$@"\n`, { mode: 0o700 });
    return file;
}

async function boardToken(dir) {
    const file = join(dir, "token");
    if (!existsSync(file)) await writeFile(file, randomUUID(), { mode: 0o600 });
    return readFile(file, "utf8");
}

// The harness gets none of the judge's own keys, only made-up ones that work with the stand-ins on this computer.
export function harnessEnv({ dir, boardUrl, serverUrl, token, tirion, settings }, env = process.env) {
    return {
        ...subprocessEnv(env),
        BOARD_URL: boardUrl, HARNESS_TOKEN: token, HARNESS_DATA_DIR: join(dir, "harness"), HOLDER: "judge-run-simulated",
        JUDGE_DIR: dir, JUDGE_GITHUB_URL: `${serverUrl}/github`, SONAR_BASE_URL: `${serverUrl}/sonar`,
        GITHUB_TOKEN: randomUUID(), SONAR_TOKEN: randomUUID(), SONAR_POLL_INTERVAL_MS: "2000",
        HARNESS_CLAIM_MS: "1000", HARNESS_HEARTBEAT_MS: "10000",
        HARNESS_APP_INSTALL_CMD: "", HARNESS_APP_BUILD_CMD: "", HARNESS_APP_TEST_CMD: "npm test", HARNESS_APP_START_CMD: "node server.js",
        TIRION_BIN: tirion, TIRION_MODEL: "simulated", INTEGRATION_BRANCH: "agent/integration", BASE_BRANCH: "main",
        ...settings,
    };
}

// Any free port will do: a judge never opens this one.
async function listen(server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return `http://127.0.0.1:${server.address().port}`;
}

async function isRunning(port) {
    try {
        const response = await fetch(`http://127.0.0.1:${port}/judge/status`, { signal: AbortSignal.timeout(3_000) });
        return response.ok && Boolean((await response.json()).plug);
    } catch {
        return false;
    }
}

function plugLine({ state, pid, signal }) {
    if (state === "running") return `Plugged in: the harness runs as process ${pid}.`;
    return signal === "SIGKILL" ? `Plug pulled: process ${pid} was killed with SIGKILL.` : `The harness has stopped (process ${pid}).`;
}

// Starts everything and resolves with the address and a function that stops it all.
// The tests bring their own board and shorter waits (settings).
export async function startJudgeRun({
    dir, port = PORT, address = publicUrl(port), print = console.log, prepare = prepareBoard, board = startBoard, analysisMs, settings,
}) {
    await mkdir(dir, { recursive: true });
    const token = await boardToken(dir);
    const built = await prepare(dir);
    const { url: boardUrl, stop: stopBoard } = await board({ ...built, port: port + 1, token });
    const stops = [stopBoard];
    const data = { dir, boardUrl, token, tirion: await tirionCommand(dir), settings };
    const services = createServices({ dir, address, analysisMs });
    const env = {};
    const plug = createPlug({ file: HARNESS, env, onChange: (status) => print(plugLine(status)) });
    const server = createJudgeServer({ boardUrl, token, dir, plug, services, logFile: runLogFile(join(dir, "harness")) });

    async function stop() {
        await plug.stop();
        for (const stopServer of stops) stopServer();
        server.closeAllConnections();
        server.close();
    }
    try {
        const serverUrl = await listen(server);
        const front = await startFront({ site: built.site, port, boardUrl, judgeUrl: serverUrl });
        stops.push(front.stop);
        Object.assign(env, harnessEnv({ ...data, serverUrl }));
        await loadDemo({ boardUrl, dir });
        plug.plugIn();
        return { url: address, localUrl: front.url, plug, stop };
    } catch (error) {
        await stop();
        throw error;
    }
}

const intro = (url) => `
Batman is ready. Open ${url}

  1. Turn on "Project" and "Autopilot" on the Corner Café card, then open it to watch the board.
  2. While a ticket is in Build, press "Pull the plug" at the bottom. That kills the harness with SIGKILL.
  3. Press "Plug it back in". The bar says what was kept from before the kill and which step started over.

SIMULATED here: the AI model's answers, Tirion, SonarQube and GitHub.
Real here: the board, the harness, the Omega agents and their journal, Git, the tests and the kill.
Ctrl+C stops it. Your tickets stay until you run: npm run judge -- --reset
`;

async function main() {
    if (process.platform === "win32") throw new Error("The judge run needs macOS or Linux. On Windows, open it in GitHub Codespaces.");
    const dir = join(ROOT, ".judge");
    if (await isRunning(PORT)) {
        console.log(`Batman is already running. Open ${publicUrl(PORT)}`);
        return;
    }
    if (process.argv.includes("--reset")) await rm(dir, { recursive: true, force: true });
    console.log("Starting Batman's judge run. The first start takes about a minute.");
    const run = await startJudgeRun({ dir });
    console.log(intro(run.url));
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => void run.stop().then(() => process.exit(0)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await main();
    } catch (error) {
        console.error(error.message);
        process.exit(1);
    }
}
