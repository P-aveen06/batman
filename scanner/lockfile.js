// v1 dependency scanner, slice 1: read production packages from an npm lockfile.
import { readFileSync } from "node:fs";

const nodeModules = "node_modules/";

function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getPackages(lockfile) {
    const version = lockfile?.lockfileVersion;
    const packages = lockfile?.packages;
    if (version === 1 || !isObject(packages)) {
        throw new Error("Lockfile is version 1 (npm 6 or older). Regenerate it with npm 7 or newer: npm install --package-lock-only.");
    }
    if (version !== 2 && version !== 3) {
        const label = typeof version === "number" ? String(version) : JSON.stringify(version);
        throw new Error(`Unsupported lockfileVersion: ${label}. Expected 2 or 3.`);
    }
    return packages;
}

function compareStrings(left, right) {
    if (left === right) {
        return 0;
    }
    return left < right ? -1 : 1;
}

function addPackage(groups, name, version, direct, path) {
    const id = JSON.stringify([name, version]);
    const existing = groups.get(id);
    if (existing) {
        existing.direct ||= direct;
        existing.paths.push(path);
    } else {
        groups.set(id, { name, version, direct, paths: [path] });
    }
}

export function parseLockfile(lockfile, { warn = console.warn } = {}) {
    const packages = getPackages(lockfile);
    const dependencies = packages[""]?.dependencies;
    const directDependencies = isObject(dependencies) ? dependencies : {};
    const groups = new Map();

    for (const [path, entry] of Object.entries(packages)) {
        const location = path.lastIndexOf(nodeModules);
        if (location === -1 || entry?.dev === true || entry?.link === true) {
            continue;
        }

        const version = entry?.version;
        if (typeof version !== "string" || version.length === 0) {
            warn(`Skipping lockfile entry "${path}": missing or invalid version.`);
            continue;
        }

        const name = path.slice(location + nodeModules.length);
        const direct = path === `${nodeModules}${name}` && Object.hasOwn(directDependencies, name);
        addPackage(groups, name, version, direct, path);
    }

    const result = [...groups.values()];
    for (const entry of result) {
        entry.paths.sort(compareStrings);
    }
    return result.sort((left, right) => compareStrings(left.name, right.name)
        || compareStrings(left.version, right.version));
}

export function readLockfile(path, options) {
    let contents;
    try {
        contents = readFileSync(path, "utf8");
    } catch (cause) {
        throw new Error(`Lockfile at "${path}" could not be read.`, { cause });
    }

    let lockfile;
    try {
        lockfile = JSON.parse(contents);
    } catch (cause) {
        throw new Error(`Lockfile at "${path}" is not valid JSON.`, { cause });
    }
    return parseLockfile(lockfile, options);
}
