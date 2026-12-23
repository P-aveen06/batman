import { pathToFileURL } from "node:url";
import { createDispatcher, createMirror } from "../dispatcher.js";
import { JOBS } from "../jobs/index.js";
import { createBoardClient } from "../lib/board-client.js";
import { environmentSecrets, readHarnessConfig, safeError } from "../lib/config.js";
import { createGitHub } from "../lib/github.js";
import { UnknownProjectError } from "../lib/projects.js";
import { createRunLog, runLogFile } from "../lib/run-log.js";
import { createState } from "../lib/state.js";
import { demoRepoIds } from "./demo-repo.js";
import { createSimulatedModel } from "./model.js";
import { bareRepo, repoOf } from "./settings.js";

// Batman's real dispatcher, jobs, Omega agents and journal. Only what needs an account is swapped: the AI model's answers,
// Tirion, SonarQube and GitHub. This is the process that "Pull the plug" kills.

// Every project of the judge run is a demo repo on this computer. The list is read again before each claim, so a project
// that a judge adds is picked up without a restart.
export async function createDemoProjects(config, dir) {
    let ids = await demoRepoIds(dir);
    return {
        get ids() { return ids; },
        async refresh() { ids = await demoRepoIds(dir); },
        configFor(id) {
            if (!ids.includes(id)) throw new UnknownProjectError();
            return Object.freeze({
                ...config, project: id, repo: repoOf(id), repoUrl: bareRepo(dir, id), projectIsBase: false,
                sonar: Object.freeze({ ...config.sonar, projectKey: id }),
            });
        },
    };
}

export async function createJudgeHarness(env = process.env) {
    const config = readHarnessConfig(env);
    const { JUDGE_DIR: dir, JUDGE_GITHUB_URL: apiUrl } = env;
    const projects = await createDemoProjects(config, dir);
    const provider = createSimulatedModel();
    const jobs = Object.fromEntries(Object.entries(JOBS).map(([name, job]) =>
        [name, { ...job, create: (options) => job.create({ ...options, provider, githubApiUrl: apiUrl }) }]));
    const state = createState(config.dataDir);
    // Every line of this log carries the word SIMULATED, so it can't be taken for the log of a real run.
    const log = createRunLog({ file: runLogFile(config.dataDir), sha: "SIMULATED", secrets: [config.token], mirror: createMirror() });
    const client = createBoardClient({ ...config, retryDelaysMs: config.intervals.retryDelaysMs, log });
    const board = { ...client, async claim(...args) {
        await projects.refresh();
        return client.claim(...args);
    } };
    return createDispatcher({
        config, board, jobs, state, log, projects,
        // No outside service is used, so there is no key to check and no usage limit to read.
        checkHealth: async () => [], usage: async () => null,
        gateOptions: { makeGitHub: (options) => createGitHub({ ...options, apiUrl }) },
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const dispatcher = await createJudgeHarness();
        const stop = () => void dispatcher.stop("shutdown").catch(() => { /* start() below rejects with the same error. */ });
        process.once("SIGTERM", stop);
        process.once("SIGINT", stop);
        await dispatcher.start();
    } catch (error) {
        console.error(safeError(error, environmentSecrets()));
        process.exitCode = 1;
    }
}
