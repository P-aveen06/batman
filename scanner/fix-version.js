// v1 dependency scanner, slice 3: choose an upgrade from npm advisories.
import semver from "semver";

const severityLevels = ["LOW", "MODERATE", "HIGH", "CRITICAL"];
const eventOrder = ["fixed", "last_affected", "introduced"];
const maxFixRounds = 10;

function compareVersions(left, right) {
    if (left === right) {
        return 0;
    }
    if (left === null) {
        return -1;
    }
    if (right === null) {
        return 1;
    }
    return semver.compare(left, right);
}

function isStartEvent(kind, version) {
    return kind === "introduced" && version === "0";
}

function hasInvalidEvent(events) {
    return events.some(([kind, version]) => !isStartEvent(kind, version) && semver.valid(version) === null);
}

function sortEvents(events) {
    // Close a previous interval before opening a new one at the same version.
    return events.filter(([kind]) => eventOrder.includes(kind))
        .map(([kind, version]) => ({ kind, version: isStartEvent(kind, version) ? null : version }))
        .sort((left, right) => compareVersions(left.version, right.version)
            || eventOrder.indexOf(left.kind) - eventOrder.indexOf(right.kind));
}

function appliesAtVersion(event, version) {
    const order = compareVersions(event.version, version);
    return order < 0 || (order === 0 && event.kind !== "last_affected");
}

function assessRange(events, version) {
    const opening = events.findLastIndex((event) => appliesAtVersion(event, version));
    if (events[opening]?.kind !== "introduced") {
        return { affected: false, fixed: null };
    }
    const closing = events.slice(opening + 1).find(({ kind }) => kind !== "introduced");
    return { affected: true, fixed: closing?.kind === "fixed" ? closing.version : null };
}

function prepareEntry(entry) {
    const ranges = (entry.ranges ?? [])
        .filter(({ type }) => type === "SEMVER" || type === "ECOSYSTEM")
        .map(({ events }) => (events ?? []).flatMap(Object.entries));
    if (ranges.some(hasInvalidEvent)) {
        return { invalid: true, ranges: [], versions: [] };
    }
    // OSV may list the same versions that are already covered by the ranges.
    const versions = ranges.length === 0 ? entry.versions ?? [] : [];
    return { invalid: false, ranges: ranges.map(sortEvents), versions };
}

function lowestFix(left, right) {
    return left === null || semver.lt(right, left) ? right : left;
}

function assessAdvisory(entries, version) {
    let fixed = null;
    for (const { ranges, versions } of entries) {
        if (versions.includes(version)) {
            return { affected: true, fixed: null };
        }
        for (const events of ranges) {
            const result = assessRange(events, version);
            if (!result.affected) {
                continue;
            }
            if (result.fixed === null) {
                return result;
            }
            fixed = lowestFix(fixed, result.fixed);
        }
    }
    return { affected: fixed !== null, fixed };
}

function advisorySummary({ id, aliases, summary, database_specific }, fixed) {
    const rawSeverity = database_specific?.severity;
    const severity = typeof rawSeverity === "string" ? rawSeverity.toUpperCase() : null;
    return {
        id,
        aliases: Array.isArray(aliases) ? aliases : [],
        summary: typeof summary === "string" ? summary : null,
        severity: severityLevels.includes(severity) ? severity : null,
        fixed,
        url: `https://osv.dev/vulnerability/${id}`,
    };
}

function analyzeAdvisory(pkg, advisory, validVersion) {
    const entries = validVersion ? (advisory.affected ?? [])
        .filter(({ package: target }) => target?.ecosystem === "npm" && target.name === pkg.name)
        .map(prepareEntry) : [];
    const invalid = entries.some((entry) => entry.invalid);
    const { affected, fixed } = invalid ? { affected: false, fixed: null } : assessAdvisory(entries, pkg.version);
    return { entries, affected, invalid, summary: advisorySummary(advisory, fixed) };
}

function highestSeverity(advisories) {
    const rank = advisories.reduce((highest, { severity }) => Math.max(highest, severityLevels.indexOf(severity)), -1);
    return severityLevels[rank] ?? null;
}

function highestFix(left, right) {
    return semver.gt(right, left) ? right : left;
}

function nextCandidate(candidate, withFix) {
    let next = candidate;
    for (const { entries } of withFix) {
        const { affected, fixed } = assessAdvisory(entries, candidate);
        if (!affected) {
            continue;
        }
        if (fixed === null) {
            return null;
        }
        next = highestFix(next, fixed);
    }
    return next;
}

function findCandidate(withFix) {
    let candidate = withFix.map(({ summary }) => summary.fixed).reduce(highestFix);
    for (let round = 0; round < maxFixRounds; round++) {
        const next = nextCandidate(candidate, withFix);
        if (next === null || next === candidate) {
            return next;
        }
        candidate = next;
    }
    return null;
}

function recommend(version, validVersion, assessments, withFix) {
    if (!validVersion || assessments.some(({ invalid }) => invalid)) {
        return { status: "needs-review", upgradeTo: null };
    }
    if (assessments.some(({ summary }) => summary.id.startsWith("MAL-"))) {
        return { status: "malicious", upgradeTo: null };
    }
    if (assessments.some(({ affected }) => !affected)) {
        return { status: "needs-review", upgradeTo: null };
    }
    if (withFix.length === 0) {
        return { status: "no-fix", upgradeTo: null };
    }
    const candidate = findCandidate(withFix);
    if (candidate === null) {
        return { status: "needs-review", upgradeTo: null };
    }
    if (withFix.length !== assessments.length) {
        return { status: "partial-fix", upgradeTo: candidate };
    }
    const status = semver.major(candidate) > semver.major(version) ? "upgrade-major" : "upgrade";
    return { status, upgradeTo: candidate };
}

function compareIds(left, right) {
    if (left.id === right.id) {
        return 0;
    }
    return left.id < right.id ? -1 : 1;
}

export function pickFix(pkg, advisories) {
    const validVersion = semver.valid(pkg.version) !== null;
    const assessments = advisories.map((advisory) => analyzeAdvisory(pkg, advisory, validVersion));
    const withFix = assessments.filter(({ summary }) => summary.fixed !== null);
    const summaries = assessments.map(({ summary }) => summary).sort(compareIds);
    const unfixed = validVersion ? summaries.filter(({ fixed }) => fixed === null).map(({ id }) => id) : [];
    return {
        ...recommend(pkg.version, validVersion, assessments, withFix),
        severity: highestSeverity(summaries),
        advisories: summaries,
        unfixed,
    };
}
