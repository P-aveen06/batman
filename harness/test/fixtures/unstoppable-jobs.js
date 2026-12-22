import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { entrypoint, task } from "@future-agi/omega-core";
import { runContext } from "../../lib/run-context.js";
import { UnstoppableProcessError } from "../../lib/tirion.js";

// A child the harness cannot stop. Its handle keeps the event loop busy, and its pid goes to the workspace for cleanup.
const step = task("01-one", async () => {
    const { workspace } = runContext();
    const child = spawn("/bin/sleep", ["300"], { detached: true, stdio: "ignore" });
    writeFileSync(join(workspace, "unstoppable.pid"), String(child.pid));
    throw new UnstoppableProcessError();
});

export const JOBS = {
    build: {
        VERSION: "fake-v1",
        STEPS: ["01-one"],
        create({ journal }) {
            return entrypoint({ name: "build", journal }, async () => step());
        },
    },
};
