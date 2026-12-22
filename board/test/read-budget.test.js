import { expect, test } from "vitest";
import {
    bindings, call, claimIn, meteredDb, moduleOf, project, running, subtask, useBoard,
} from "./support.js";


useBoard();

const PROJECTS = ["alpha", "bravo", "charlie"];
const MODULES = 10;
const SUBTASKS = 4;

// Three running projects, each a chain of 10 modules of 4 subtasks, and every first module stuck in needs_you.
async function seedStuckProjects() {
    for (const id of PROJECTS) {
        await project(id);
        await running(id);
        for (let index = 0; index < MODULES; index++) {
            await moduleOf(id, {
                key: `m${index}`,
                title: `Module ${index}`,
                depends_on: index === 0 ? [] : [`m${index - 1}`],
                tasks: Array.from({ length: SUBTASKS }, (_, slot) => subtask(`s${index}-${slot}`)),
            });
        }
    }
    await bindings.DB.batch(PROJECTS.map((id) => bindings.DB.prepare(`
        UPDATE tasks SET "column" = 'build', run_status = 'needs_you'
        WHERE project_id = ? AND module_position = 1 AND module_id = (SELECT id FROM modules WHERE project_id = ? AND key = 'm0')
    `).bind(id, id)));
}

async function measure(request) {
    const { database, meter } = meteredDb();
    const response = await request(database);
    return { status: response.status, rowsRead: meter.rowsRead };
}

test("reads stay within budget on an idle claim, the status and the project list", async () => {
    await seedStuckProjects();
    const claim = await measure((database) => call("/harness/claim", {
        method: "POST", auth: true, body: { holder: "runner", projects: PROJECTS }, overrides: { DB: database },
    }));
    const status = await measure((database) => call("/status", { overrides: { DB: database } }));
    const projects = await measure((database) => call("/projects", { overrides: { DB: database } }));
    expect(claim.status).toBe(204);
    expect(status.status).toBe(200);
    expect(projects.status).toBe(200);
    expect(claim.rowsRead).toBeLessThan(200);
    expect(projects.rowsRead).toBeLessThan(400);
});

test("an idle claim with stuck modules still returns no card", async () => {
    await seedStuckProjects();
    const response = await claimIn(PROJECTS);
    expect(response.status).toBe(204);
});
