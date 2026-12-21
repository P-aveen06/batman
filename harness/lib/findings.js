import { readFile, stat } from "node:fs/promises";
import { isRepoPath, resolveRepoPath } from "../tools/paths.js";
import { isFailedCheck } from "./check-status.js";
import { truncateBytes } from "./sanitize.js";
import { stripSonarHtml } from "./sonar-text.js";

const MAX_FINDINGS = 50;
const MAX_SNIPPET_BYTES = 8 * 1024;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MIN_COVERAGE = 80;
const SOURCE_ORDER = { check: 0, test: 1, hotspot: 3, coverage: 5, duplication: 6 };
const SEVERITY_ORDER = new Map([
    ["BLOCKER", 0], ["CRITICAL", 1], ["HIGH", 1], ["MAJOR", 2], ["MEDIUM", 2], ["MINOR", 3], ["LOW", 3], ["INFO", 4],
]);

const list = (value) => Array.isArray(value) ? value.filter((entry) => entry != null) : [];
const safePath = (value) => isRepoPath(value) ? value : null;
const keyPath = (key) => typeof key === "string" && key.includes(":") ? key.slice(key.indexOf(":") + 1) : null;
const identifier = (value) => typeof value === "string" && value.length ? value : null;

function number(value) {
    if (typeof value !== "number" && !(typeof value === "string" && value.trim())) {
        return null;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function line(value) {
    const parsed = number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function lineRange(range, fallback) {
    const start = line(range?.startLine ?? range?.start ?? range?.[0]) ?? line(fallback);
    const end = line(range?.endLine ?? range?.end ?? range?.[1]);
    return start === null ? null : [start, Math.max(start, end ?? start)];
}

function display(value) {
    if (typeof value === "string") {
        return value;
    }
    if (value instanceof Error) {
        return value.message;
    }
    try {
        return JSON.stringify(value) ?? "";
    } catch {
        return "";
    }
}

function shortText(value, max) {
    const text = display(value);
    return text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/u, "");
}

function checkFinding(check) {
    const checkId = identifier(check.checkId ?? check.id);
    const title = identifier(check.title) ?? checkId ?? "Acceptance check failed";
    const lastFailed = list(check.steps).findLast((step) => step.passed === false);
    const actual = truncateBytes(display(check.actual ?? check.error ?? lastFailed?.detail), 1024);
    return {
        source: "check", ruleKey: checkId, ruleName: title, severity: "MAJOR", file: safePath(check.file),
        lines: lineRange(check.lines, check.line), message: actual || title,
        checkId, title, expected: check.expected ?? null, actual,
    };
}

function testFinding(test) {
    const testName = identifier(test.name);
    const testMessage = truncateBytes(display(test.message), 1024);
    return {
        source: "test", ruleKey: testName, ruleName: testName, severity: "MAJOR", file: safePath(test.file),
        lines: lineRange(test.lines, test.line), message: testMessage || testName || "Test failed", testName, testMessage,
    };
}

function componentPaths(...responses) {
    const paths = new Map();
    for (const response of responses) {
        for (const component of list(response?.components)) {
            if (component.key && safePath(component.path)) {
                paths.set(component.key, component.path);
            }
        }
    }
    return paths;
}

function componentPath(component, paths) {
    const key = typeof component === "string" ? component : component?.key;
    return safePath(component?.path ?? paths.get(key) ?? keyPath(key));
}

function impactSeverity(impacts) {
    let highest = null;
    for (const { severity } of list(impacts)) {
        if (severityRank(severity) < severityRank(highest)) {
            highest = severity;
        }
    }
    return highest;
}

function issueFindings(data, paths) {
    const rules = new Map(list(data?.rules).map((rule) => [rule.key, rule]));
    const seen = new Set();
    const findings = [];
    for (const issue of list(data?.issues)) {
        const rule = rules.get(issue.rule);
        const type = issue.type ?? rule?.type ?? null;
        if (type === "SECURITY_HOTSPOT" || (issue.key && seen.has(issue.key))) {
            continue;
        }
        seen.add(issue.key);
        findings.push({
            source: "issue", ruleKey: identifier(issue.rule), ruleName: identifier(rule?.name),
            severity: issue.severity ?? impactSeverity(issue.impacts) ?? rule?.severity ?? impactSeverity(rule?.impacts), type,
            file: componentPath(issue.component, paths), lines: lineRange(issue.textRange, issue.line),
            message: issue.message ?? rule?.name ?? "Sonar issue", issueKey: identifier(issue.key),
        });
    }
    return findings;
}

function hotspotFinding(summary, detail, paths) {
    const rule = detail?.rule;
    const probability = detail?.vulnerabilityProbability ?? rule?.vulnerabilityProbability ?? summary.vulnerabilityProbability;
    const risk = stripSonarHtml(rule?.riskDescription) || stripSonarHtml(detail?.riskDescription ?? detail?.risk)
        || "Sonar did not provide a risk description.";
    return {
        source: "hotspot", ruleKey: identifier(rule?.key ?? summary.ruleKey), ruleName: identifier(rule?.name),
        severity: probability ?? null, file: componentPath(detail?.component, paths) ?? componentPath(summary.component, paths),
        lines: lineRange(detail?.textRange ?? summary.textRange, detail?.line ?? summary.line),
        message: detail?.message ?? summary.message ?? rule?.name ?? "Security hotspot requires review",
        hotspotKey: identifier(summary.key), category: detail?.securityCategory ?? rule?.securityCategory ?? summary.securityCategory ?? null,
        vulnerabilityProbability: probability ?? null, risk: shortText(risk, 800),
    };
}

async function hotspotFindings(sonar, data, paths) {
    const seen = new Set();
    const findings = [];
    for (const summary of list(data?.hotspots)) {
        if (summary.key && seen.has(summary.key)) {
            continue;
        }
        seen.add(summary.key);
        const detail = summary.key ? await sonar.hotspot?.(summary.key) : null;
        findings.push(hotspotFinding(summary, detail, paths));
    }
    return findings;
}

function metric(component, key) {
    const measure = list(component.measures).find((entry) => entry.metric === key);
    return number(measure?.value ?? measure?.period?.value ?? measure?.periods?.[0]?.value);
}

function uncoveredRanges(data) {
    const uncovered = list(data?.sources)
        .filter((entry) => entry.isNew === true && entry.lineHits === 0)
        .map((entry) => line(entry.line)).filter(Boolean);
    const ranges = [];
    for (const current of [...new Set(uncovered)].sort((left, right) => left - right)) {
        const last = ranges.at(-1);
        if (last && last[1] + 1 === current) {
            last[1] = current;
        } else {
            ranges.push([current, current]);
        }
    }
    return ranges;
}

// A per-file lookup that still fails after Sonar's retries must not fail the whole validation step.
async function sourceLinesOrEmpty(sonar, key, pr) {
    try {
        return await sonar.sourceLines?.(key, pr);
    } catch {
        return null;
    }
}

async function duplicationsOrNull(sonar, key, pr) {
    try {
        return await sonar.duplications?.(key, pr);
    } catch {
        return null;
    }
}

async function coverageFindings(sonar, pr, measures, paths) {
    const findings = [];
    const seen = new Set();
    for (const component of list(measures?.components)) {
        const { key } = component;
        const newCoverage = metric(component, "new_coverage");
        if (!key || seen.has(key) || newCoverage === null || newCoverage >= MIN_COVERAGE) {
            continue;
        }
        seen.add(key);
        const uncovered = uncoveredRanges(await sourceLinesOrEmpty(sonar, key, pr));
        findings.push({
            source: "coverage", ruleKey: "new_coverage", ruleName: "Coverage on new code", severity: "MAJOR",
            file: componentPath(component, paths), lines: uncovered[0] ?? null, newCoverage, uncovered, metric: "new_coverage",
            message: `New-code coverage is ${newCoverage}% (target ${MIN_COVERAGE}%).`,
        });
    }
    return findings;
}

function duplicationBlock(block, files, paths) {
    const from = line(block.from);
    const size = line(block.size);
    const file = componentPath(files?.[block._ref], paths);
    if (!file || !from || !size || !Number.isSafeInteger(from + size - 1)) {
        return null;
    }
    return { file, lines: [from, from + size - 1] };
}

function duplicateLocations(duplication, files, paths) {
    const locations = new Map();
    for (const entry of list(duplication.blocks)) {
        const block = duplicationBlock(entry, files, paths);
        if (block) {
            locations.set(JSON.stringify([block.file, ...block.lines]), block);
        }
    }
    return locations;
}

function duplicationFinding(locations, file) {
    const blocks = [...locations.values()];
    const primary = blocks.find((block) => block.file === file) ?? blocks[0];
    return {
        source: "duplication", ruleKey: "new_duplicated_lines", ruleName: "Duplication on new code", severity: "MAJOR",
        ...primary, blocks, metric: "new_duplicated_lines", message: `Duplicated code appears in ${blocks.length} locations.`,
    };
}

async function duplicationFindings(sonar, pr, measures, paths) {
    const findings = [];
    const files = new Set();
    const groups = new Set();
    for (const component of list(measures?.components)) {
        const { key } = component;
        if (!key || files.has(key) || metric(component, "new_duplicated_lines") <= 0) {
            continue;
        }
        files.add(key);
        const data = await duplicationsOrNull(sonar, key, pr);
        for (const duplication of list(data?.duplications)) {
            const locations = duplicateLocations(duplication, data.files, paths);
            const group = JSON.stringify([...locations.keys()].sort((a, b) => a.localeCompare(b)));
            if (locations.size >= 2 && !groups.has(group)) {
                groups.add(group);
                findings.push(duplicationFinding(locations, componentPath(component, paths)));
            }
        }
    }
    return findings;
}

function failedConditions(gate) {
    return list((gate?.projectStatus ?? gate)?.conditions).filter(({ status }) => status === "ERROR")
        .map(({ metric, metricKey, comparator, errorThreshold, threshold, actualValue, actual }) => ({
            metric: metricKey ?? metric ?? null,
            comparator: comparator ?? null,
            threshold: number(errorThreshold ?? threshold) ?? errorThreshold ?? threshold ?? null,
            actual: number(actualValue ?? actual) ?? actualValue ?? actual ?? null,
        }));
}

function sortGroup(finding) {
    if (finding.source !== "issue") {
        return SOURCE_ORDER[finding.source];
    }
    return finding.type === "BUG" || finding.type === "VULNERABILITY" ? 2 : 4;
}

function severityRank(severity) {
    return SEVERITY_ORDER.get(severity) ?? SEVERITY_ORDER.size;
}

function fingerprint({ source, ruleKey, file, lines }) {
    return `${source}|${ruleKey ?? ""}|${file ?? ""}|${Math.floor((lines?.[0] ?? 0) / 5)}`;
}

async function loadSource(repoDir, file) {
    try {
        const path = await resolveRepoPath(repoDir, file);
        const info = await stat(path);
        if (!info.isFile() || info.size > MAX_SOURCE_BYTES) {
            return [];
        }
        return (await readFile(path, "utf8")).split(/\r\n|\r|\n/u);
    } catch {
        return [];
    }
}

async function snippetFor(repoDir, cache, { file, lines }) {
    if (!repoDir || !file || !lines) {
        return null;
    }
    if (!cache.has(file)) {
        cache.set(file, loadSource(repoDir, file));
    }
    const source = await cache.get(file);
    const from = Math.max(1, lines[0] - 5);
    const to = Math.min(source.length, lines[1] + 5);
    const numbered = [];
    let bytes = 0;
    for (let index = from; index <= to && bytes < MAX_SNIPPET_BYTES; index++) {
        const row = `${index}: ${source[index - 1]}`;
        numbered.push(row);
        bytes += Buffer.byteLength(row) + 1;
    }
    return numbered.length ? truncateBytes(numbered.join("\n"), MAX_SNIPPET_BYTES) : null;
}

export async function collectFindings({ sonar, pr, repoDir, checks, tests, previousFindings }) {
    const [gate, issues, hotspots, measures] = await Promise.all([
        sonar.gate?.(pr), sonar.issues?.(pr), sonar.hotspots?.(pr), sonar.measures?.(pr),
    ]);
    const paths = componentPaths(issues, hotspots, measures);
    const details = await Promise.all([
        hotspotFindings(sonar, hotspots, paths), coverageFindings(sonar, pr, measures, paths), duplicationFindings(sonar, pr, measures, paths),
    ]);
    const all = [
        ...list(checks).filter(isFailedCheck).map(checkFinding), ...list(tests).map(testFinding), ...issueFindings(issues, paths), ...details.flat(),
    ].sort((left, right) => sortGroup(left) - sortGroup(right) || severityRank(left.severity) - severityRank(right.severity));
    const previous = new Set(list(previousFindings?.findings ?? previousFindings).map((item) => item.fingerprint ?? fingerprint(item)));
    const cache = new Map();
    const findings = await Promise.all(all.slice(0, MAX_FINDINGS).map(async (finding, index) => {
        const key = fingerprint(finding);
        return {
            id: `F${index + 1}`, ...finding, message: shortText(finding.message, 300),
            fingerprint: key, repeat: previous.has(key), snippet: await snippetFor(repoDir, cache, finding),
        };
    }));
    const omitted = all.slice(MAX_FINDINGS);
    return {
        findings, total: all.length, overflow: omitted.length > 0, failedConditions: failedConditions(gate),
        ...(omitted.some(({ source }) => source === "hotspot") ? { hasHiddenHotspots: true } : {}),
    };
}
