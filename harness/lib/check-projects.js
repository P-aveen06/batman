import { pathToFileURL } from "node:url";
import { readHarnessConfig, safeError } from "./config.js";
import { readProjects } from "./projects.js";

// Validates a projects file with the harness parser. It reads no environment settings and no secrets,
// so deploy/install.sh can run it as root.
export function checkProjects(file) {
    const config = readHarnessConfig({ BOARD_URL: "http://127.0.0.1", HARNESS_TOKEN: "projects-check" });
    const { ids } = readProjects(config, { HARNESS_PROJECTS_FILE: file });
    return `Projects file is valid: ${ids.length} project(s).`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const [file] = process.argv.slice(2);
        if (!file) throw new Error("Usage: check-projects.js <projects-file>");
        console.log(checkProjects(file));
    } catch (error) {
        console.error(safeError(error));
        process.exitCode = 1;
    }
}
