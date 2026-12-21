import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { entrypoint } from "@future-agi/omega-core";
import { loggedStep, runContext } from "../../lib/run-context.js";

const STEPS = ["01-one", "02-two", "03-three"];

const steps = STEPS.map((name) => loggedStep(name, async (input) => {
    const { workspace, card, threadId } = runContext();
    if (input.card.id !== card || input.threadId !== threadId) throw new Error("Wrong run context");
    const trace = join(workspace, "trace");
    appendFileSync(trace, `start ${name}\n`);
    while (existsSync(join(workspace, `hold-${name}`))) {
        await delay(Number(process.env.NIGHTSHIFT_TEST_POLL_MS ?? 5));
    }
    const failure = join(workspace, `fail-${name}`);
    if (existsSync(failure)) throw new Error(readFileSync(failure, "utf8"));
    appendFileSync(trace, `end ${name}\n`);
    return name;
}));

export const JOBS = {
    build: {
        VERSION: "fake-v1", STEPS,
        create({ journal }) {
            return entrypoint({ name: "build", journal }, async (input) => {
                for (const step of steps) await step(input);
                return { outcome: "done", branch: "test-branch" };
            });
        },
        onRestart({ manifest, workspace }) {
            writeFileSync(join(workspace, "restarted"), manifest.jobVersion);
        },
    },
};
