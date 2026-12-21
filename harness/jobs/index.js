import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as build from "./build.js";
import * as validation from "./validation.js";
import * as ship from "./ship.js";

export const JOBS = { build, validation, ship };

export async function loadJobs(modulePath) {
    if (!modulePath) return JOBS;
    const url = modulePath.startsWith("file:") ? modulePath : pathToFileURL(resolve(modulePath));
    const loaded = await import(url);
    if (!loaded.JOBS || typeof loaded.JOBS !== "object") throw new Error("Jobs module must export JOBS");
    return loaded.JOBS;
}
