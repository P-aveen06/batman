import { readStatus } from "../db-status.js";
import { projectRef } from "../db-projects.js";
import { loadRunLog } from "../db-run-log.js";
import { usedRuns } from "../db.js";
import { runDay } from "../rules.js";
import { json, notFound, HttpError } from "../http.js";
import { isIso, canonicalIso } from "../time.js";

async function statusRoute({ database, clock, config, now }) {
    const day = runDay(clock, config.runDayTimeZone);
    const quota = { day, used: await usedRuns(database, day), limit: config.runLimit };
    return json(await readStatus(database, now, quota));
}

async function runLogRoute({ database, request, config, now }) {
    const params = new URL(request.url).searchParams;
    const from = params.get("from");
    const to = params.get("to");
    const project = params.get("project");
    if (from !== null && !isIso(from)) throw new HttpError(400, "Invalid from");
    if (to !== null && !isIso(to)) throw new HttpError(400, "Invalid to");
    if (project !== null && !await projectRef(database, project)) throw notFound("Project not found");
    return json(await loadRunLog(database, {
        now,
        from: from === null ? null : canonicalIso(from),
        to: to === null ? null : canonicalIso(to),
        project: project ?? undefined,
        leaseMinutes: config.leaseMinutes,
    }));
}

export const insightRoutes = [
    ["GET", /^\/api\/status$/, statusRoute],
    ["GET", /^\/api\/run-log$/, runLogRoute],
];
