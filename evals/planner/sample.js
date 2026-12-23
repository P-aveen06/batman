import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { prepareApp } from "../../harness/lib/checks/app-runner.js";

const exec = promisify(execFile);
const SAMPLE_COMMIT = "adc9976";
const SAMPLE_ORIGIN = "https://github.com/P-aveen06/nightshift-todo-app";
const BUILD = "npm run build --workspace web";

function subprocessEnv() {
    const env = { ...process.env };
    delete env.OPENCODE_API_KEY;
    delete env.OPENAI_API_KEY;
    return env;
}

const command = (program, args, cwd) => exec(program, args, { cwd, env: subprocessEnv() });

async function exists(path) {
    try {
        await access(path);
        return true;
    } catch (error) {
        if (error.code !== "ENOENT") {
            throw error;
        }
        return false;
    }
}

function config(repoDir, revision, buildCmd, installCmd) {
    return {
        repoDir, revision, installCmd, buildCmd,
        startCmd: "node server/src/index.js --serve-web", readyPath: "/api/todos",
    };
}

export async function prepareSampleCheckout(cache) {
    await mkdir(cache, { recursive: true });
    const repoDir = join(cache, SAMPLE_COMMIT);
    if (!await exists(repoDir)) {
        try {
            await command("git", ["clone", "--no-checkout", SAMPLE_ORIGIN, repoDir], cache);
            await command("git", ["checkout", "--detach", SAMPLE_COMMIT], repoDir);
        } catch (error) {
            await rm(repoDir, { recursive: true, force: true });
            throw error;
        }
    }
    const { stdout } = await command("git", ["rev-parse", "--short=7", "HEAD"], repoDir);
    const status = await command("git", ["status", "--porcelain", "--untracked-files=no"], repoDir);
    if (stdout.trim() !== SAMPLE_COMMIT || status.stdout.trim()) {
        throw new Error(`Expected a clean sample checkout of ${SAMPLE_COMMIT} at ${repoDir}.`);
    }
    return repoDir;
}

export async function prepareSample(cache) {
    const repoDir = await prepareSampleCheckout(cache);
    const installed = await exists(join(repoDir, "node_modules/.package-lock.json"));
    const built = await exists(join(repoDir, "web/dist/index.html"));
    const app = config(repoDir, SAMPLE_COMMIT, built ? undefined : BUILD, installed ? undefined : "npm ci");
    await prepareApp(app);
    return app;
}

function archiveProcess(program, args, cwd, stdio) {
    const child = spawn(program, args, { cwd, env: subprocessEnv(), stdio });
    const done = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => code === 0 ? resolve() : reject(new Error(`${program} exited: ${signal ?? code}`)));
    });
    return { child, done };
}

export async function extractCommit(baseDir, target) {
    const archive = archiveProcess("git", ["archive", "--format=tar", SAMPLE_COMMIT], baseDir, ["ignore", "pipe", "inherit"]);
    const extract = archiveProcess("tar", ["-xf", "-"], target, ["pipe", "ignore", "inherit"]);
    await Promise.all([archive.done, extract.done, pipeline(archive.child.stdout, extract.child.stdin)]);
}

export async function prepareFixedSample(base, cache, id, patch) {
    const repoDir = await mkdtemp(join(cache, `${id}-fixed-`));
    try {
        await extractCommit(base.repoDir, repoDir);
        await command("patch", ["--batch", "--forward", "-p1", "-i", patch], repoDir);
        for (const path of ["node_modules", "server/node_modules", "web/node_modules"]) {
            const source = join(base.repoDir, path);
            if (await exists(source)) {
                await cp(source, join(repoDir, path), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
            }
        }
        const app = config(repoDir, `${SAMPLE_COMMIT}+${id}`, BUILD);
        await prepareApp(app);
        return { app, dispose: () => rm(repoDir, { recursive: true, force: true }) };
    } catch (error) {
        await rm(repoDir, { recursive: true, force: true });
        throw error;
    }
}
