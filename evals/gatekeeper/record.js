import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { collectFindings } from "../../harness/lib/findings.js";
import { createSonarClient, sonarFilename } from "../../harness/lib/sonar-client.js";

export { sonarFilename };

const DIR = dirname(fileURLToPath(import.meta.url));
const keyed = new Map([["hotspot", "hotspot"], ["sourceLines", "lines"], ["duplications", "dups"], ["rule", "rule"]]);
export const SONAR_PROJECT = "P-aveen06_nightshift-todo-app";
export const isReportedGate = (status) => ["OK", "WARN", "ERROR"].includes(status);

export function createRecordingClient(options) {
    return createSonarClient({ ...options, organization: "p-aveen06", projectKey: SONAR_PROJECT });
}

function captureClient(client, pending) {
    const methods = ["gate", "issues", "hotspots", "measures", ...keyed.keys()];
    return Object.fromEntries(methods.map((method) => [method, (...args) => {
        const kind = keyed.get(method);
        const filename = kind === undefined ? `${method}.json` : sonarFilename(kind, args[0]);
        if (!pending.has(filename)) {
            pending.set(filename, client[method](...args));
        }
        return pending.get(filename);
    }]));
}

async function movePrevious(dest, backup) {
    try {
        if (!(await lstat(dest)).isDirectory()) {
            throw new Error("The existing sonar fixture is not a directory.");
        }
        await rename(dest, backup);
        return true;
    } catch (error) {
        if (error.code !== "ENOENT") {
            throw error;
        }
        return false;
    }
}

async function publish(caseDir, records) {
    const dest = join(caseDir, "sonar");
    const stage = await mkdtemp(join(caseDir, ".sonar-"));
    const next = join(stage, "next");
    const backup = join(stage, "previous");
    let preserveStage = false;
    try {
        await mkdir(next);
        for (const [file, data] of records) {
            await writeFile(join(next, file), `${JSON.stringify(data, null, 4)}\n`, { flag: "wx" });
        }
        const hadPrevious = await movePrevious(dest, backup);
        try {
            await rename(next, dest);
        } catch (error) {
            if (hadPrevious) {
                preserveStage = true;
                await rename(backup, dest).catch(() => {
                    throw new Error(`Could not restore the previous recording; it is saved at ${backup}.`);
                });
                preserveStage = false;
            }
            throw error;
        }
    } finally {
        if (!preserveStage) {
            await rm(stage, { recursive: true, force: true });
        }
    }
}

export async function recordCase({ caseDir, pr, client }) {
    if (!(await lstat(caseDir)).isDirectory()) {
        throw new Error("Expected a Gatekeeper fixture directory.");
    }
    const pending = new Map();
    const sonar = captureClient(client, pending);
    const gate = await sonar.gate(pr);
    if (!isReportedGate(gate.status)) {
        throw new Error("Sonar has not reported a quality gate for this PR.");
    }
    const { findings } = await collectFindings({ sonar, pr });
    const rules = new Set(findings.filter(({ source }) => source === "issue" || source === "hotspot")
        .map(({ ruleKey }) => ruleKey).filter((key) => key && /^[\w.-]+:[\w.-]+$/u.test(key)));
    await Promise.all([...rules].sort().map((key) => sonar.rule(key)));
    const records = await Promise.all([...pending].map(async ([file, value]) => [file, await value]));
    await publish(caseDir, records);
    return records.length;
}

async function recordCli() {
    const { values } = parseArgs({ options: { case: { type: "string" }, pr: { type: "string" } } });
    const pr = Number(values.pr);
    if (!/^G[1-9]$/u.test(values.case ?? "") || !/^[1-9]\d*$/u.test(values.pr ?? "") || !Number.isSafeInteger(pr)) {
        throw new Error("Usage: record.js --case G1 --pr N");
    }
    const client = createRecordingClient({ token: process.env.SONAR_TOKEN });
    const count = await recordCase({ caseDir: join(DIR, "fixtures", values.case), pr, client });
    console.log(`Recorded ${count} Sonar responses for ${values.case} (PR #${pr}).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await recordCli();
    } catch (error) {
        console.error(`gatekeeper record: ${error.message}`);
        process.exitCode = 1;
    }
}
