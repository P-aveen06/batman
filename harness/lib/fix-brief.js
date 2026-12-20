import { lstat, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isRepoPath, resolveRepoPath } from "../tools/paths.js";
import { arraySchema, objectSchema, text } from "./checks/schema.js";
import { sanitizeText } from "./sanitize.js";

const MAX_BRIEF_BYTES = 4 * 1024;
const oneLine = (text) => text.replace(/\s+/gu, " ").trim().replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const nameIds = (ids) => ids.join(", ");
const span = ([from, to]) => from === to ? String(from) : `${from}-${to}`;
const string = (maxLength) => ({ ...text, maxLength });
const ids = arraySchema(text, { minItems: 1 });
const lines = arraySchema({ type: "integer", minimum: 1 }, { minItems: 2, maxItems: 2 });
const hotspot = objectSchema({
    findingId: text, proposal: { enum: ["safe", "fix"] }, reason: string(400), change: string(300),
}, ["findingId", "proposal", "reason"]);

export const fixBriefOutputSchema = objectSchema({
    summary: string(400),
    items: arraySchema(objectSchema({
        findingIds: ids, kind: { enum: ["fix_code", "add_test", "remove_duplication", "fix_check", "fix_test"] },
        file: text, lines, action: string(300), why: string(150),
    }), { maxItems: 8, description: "One to eight actions when needed; empty only when all findings go to hotspotProposals or needsHuman." }),
    hotspotProposals: arraySchema(hotspot),
    needsHuman: arraySchema(objectSchema({ findingIds: ids, reason: string(300) })),
    confidence: { enum: ["high", "medium", "low"] },
});

export function cleanBrief(value) {
    if (typeof value === "string") {
        return sanitizeText(value);
    }
    if (Array.isArray(value)) {
        return value.map(cleanBrief);
    }
    return value !== null && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([key, field]) => [key, cleanBrief(field)])) : value;
}

export function renderFixBrief(brief, findings = []) {
    const label = new Map(findings.map(({ id, file, lines }) => [id, file && lines ? `${oneLine(file)}:${span(lines)}` : ""]));
    const sections = [[oneLine(brief.summary)]];
    if (brief.items.length) {
        sections.push(brief.items.map(({ file, lines, action, findingIds }) =>
            `- [ ] ${oneLine(file)}:${span(lines)} — ${oneLine(action)} (${nameIds(findingIds)})`));
    }
    if (brief.hotspotProposals.length) {
        sections.push(["Hotspot proposals:", ...brief.hotspotProposals.map(({ findingId, proposal, reason, change }) => {
            const location = label.get(findingId);
            const reference = location ? `${findingId} (${location})` : findingId;
            const explanation = change ? `${oneLine(reason)} Change: ${oneLine(change)}` : oneLine(reason);
            return `- ${reference} — ${proposal}: ${explanation}`;
        })]);
    }
    if (brief.needsHuman.length) {
        sections.push(["Needs human input:", ...brief.needsHuman.map(({ findingIds, reason }) => `- ${nameIds(findingIds)} — ${oneLine(reason)}`)]);
    }
    return `${sections.map((section) => section.join("\n")).join("\n\n")}\n`;
}

async function newTestPath(repoDir, file) {
    if (!file.split("/").slice(0, -1).some((part) => /^(?:tests?|__tests__)$/u.test(part))) {
        return false;
    }
    // Only permit absent paths. An existing symlink or unreadable path is not a new test file.
    for (let path = file; path !== "."; path = dirname(path)) {
        const entry = await lstat(join(repoDir, path)).catch((error) => error.code === "ENOENT" ? null : false);
        if (entry === false || (entry && path === file)) {
            return false;
        }
        if (entry) {
            const resolved = await resolveRepoPath(repoDir, path).catch(() => null);
            return resolved !== null && (await stat(resolved)).isDirectory();
        }
    }
    return true;
}

async function knownFile(repoDir, file) {
    if (!isRepoPath(file) || file.split("/").some((part) => part === "" || part === ".")) {
        return false;
    }
    try {
        return (await stat(await resolveRepoPath(repoDir, file))).isFile();
    } catch (error) {
        return error.code === "ENOENT" && newTestPath(repoDir, file);
    }
}

const issue = (path, message) => ({ path, message: `Gatekeeper: ${sanitizeText(message)}` });

function coverageIssues(brief, findings) {
    const remaining = new Map(findings.map(({ id, source }) => [id, source]));
    const used = new Set();
    const issues = [];
    function claim(id, path) {
        if (used.has(id)) {
            issues.push(issue(path, `finding ${id} appears more than once`));
        } else if (!remaining.has(id)) {
            issues.push(issue(path, `unknown finding ${id}`));
        } else {
            const expectsHotspot = remaining.get(id) === "hotspot";
            if (expectsHotspot !== (path[0] === "hotspotProposals")) {
                issues.push(issue(path, expectsHotspot ? `hotspot ${id} belongs only in hotspotProposals` : `${id} is not a hotspot`));
            }
            remaining.delete(id);
            used.add(id);
        }
    }
    for (const part of ["items", "needsHuman"]) {
        brief[part].forEach(({ findingIds }, index) => findingIds.forEach((id) => claim(id, [part, index, "findingIds"])));
    }
    brief.hotspotProposals.forEach(({ findingId, proposal, change }, index) => {
        const path = ["hotspotProposals", index];
        claim(findingId, [...path, "findingId"]);
        if (proposal === "fix" && !sanitizeText(change ?? "").trim()) {
            issues.push(issue([...path, "change"], `hotspot ${findingId} needs a change for a fix proposal`));
        }
    });
    for (const id of remaining.keys()) {
        issues.push(issue(["items"], `finding ${id} missing from the brief`));
    }
    return issues;
}

export async function validateFixBrief(brief, findings, repoDir) {
    const issues = coverageIssues(brief, findings);
    const paths = await Promise.all(brief.items.map(async ({ file, lines: [from, to] }, index) => {
        if (file !== sanitizeText(file) || !await knownFile(repoDir, file)) {
            return issue(["items", index, "file"], `unknown file ${file}`);
        }
        return to < from ? issue(["items", index, "lines"], `lines are reversed for ${file}`) : null;
    }));
    issues.push(...paths.filter(Boolean));
    if ([brief, cleanBrief(brief)].some((candidate) => Buffer.byteLength(renderFixBrief(candidate, findings)) >= MAX_BRIEF_BYTES)) {
        issues.push(issue(["items"], "rendered brief must be under 4 KB"));
    }
    return issues;
}
