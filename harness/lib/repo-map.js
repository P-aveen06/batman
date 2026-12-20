import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";
import { isRepoPath, resolveRepoPath } from "../tools/paths.js";

const git = promisify(execFile);
const MAX_MAP_BYTES = 8 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;
const OTHER_LOCKFILES = new Set(["npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]);

async function describeFile(repoDir, path) {
    try {
        const file = await resolveRepoPath(repoDir, path);
        const info = await stat(file);
        if (!info.isFile() || info.size > MAX_FILE_BYTES) {
            return null;
        }
        const content = await readFile(file, "utf8");
        if (content.includes("\0")) {
            return null;
        }
        const lineCount = content.length === 0 ? 0 : content.split(/\r\n|\r|\n/).length - Number(/[\r\n]$/.test(content));
        let scripts = "";
        if (basename(path) === "package.json") {
            const pkg = JSON.parse(content);
            if (pkg?.scripts && typeof pkg.scripts === "object") {
                scripts = `; scripts: ${JSON.stringify(pkg.scripts)}`;
            }
        }
        return `${path} (${lineCount} lines${scripts})`;
    } catch {
        return null;
    }
}

export async function buildRepoMap(repoDir) {
    const { stdout } = await git("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."], { cwd: repoDir });
    const paths = [...new Set(stdout.split("\0"))].filter((path) => isRepoPath(path) && !OTHER_LOCKFILES.has(basename(path)));
    // Put script entry points before source paths so large repos keep their build/test hints.
    paths.sort((a, b) => Number(basename(b) === "package.json") - Number(basename(a) === "package.json") || a.localeCompare(b));
    const lines = [];
    let bytes = 0;
    for (const path of paths) {
        const line = await describeFile(repoDir, path);
        if (line === null) {
            continue;
        }
        bytes += Buffer.byteLength(line) + 1;
        if (bytes > MAX_MAP_BYTES) {
            lines.push("[Repository map truncated]");
            break;
        }
        lines.push(line);
    }
    return lines.join("\n");
}
