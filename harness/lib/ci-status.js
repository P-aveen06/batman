const SONAR_STEP = /sonar/iu;
const INFRA_STEP = /set up|setup|checkout/iu;
const ERROR_MARK = "##[error]";
const EXIT_LINE = /^Process completed with exit code/u;
const TELLING = /error|fail|threshold|expected|assert/iu;
const NPM_LINE = /^npm (?:error|ERR!|warn)(?: |$)/u;
const NPM_ERROR = /^npm (?:error|ERR!)(?: |$)/u;
const NPM_WARN = /^npm warn(?: |$)/u;
const NPM_GENERIC = /^(?:code|errno|syscall|path|location|workspace|command|signal|A complete log)(?: |$)/u;
const ANSI = /\u001b\[[\d;?]*[ -/]*[@-~]/gu;
const STAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z ?/u;
const EXCERPT_LINES = 60;
const SONAR_GRACE_MS = 150_000;
// The scanner's words once Sonar has the report. The analysis then still comes, or its red gate failed the step.
const REPORT_SENT = /ANALYSIS SUCCESSFUL|api\/ce\/task\?id=/u;
const SONAR_REFUSED = /check the property sonar\.token|not authorized|unauthorized|forbidden|\b(?:HTTP|status|code|error):? 40[13]\b/iu;

export function logExcerpt(text) {
    const lines = text.replace(ANSI, "").split(/\r?\n/u).map((line) => line.replace(STAMP, ""));
    const last = lines.findLastIndex((line) => line.includes(ERROR_MARK));
    return last === -1 ? "" : lines.slice(Math.max(0, last + 1 - EXCERPT_LINES), last + 1).join("\n");
}

// npm repeats the failure as trailer lines. Its generic ones (code, path, command...) never name the cause.
function specificNpm(line, prefix) {
    const detail = line.replace(prefix, "");
    return prefix.test(line) && detail !== "" && !NPM_GENERIC.test(detail);
}

export function tellingLine(excerpt) {
    const lines = excerpt.split("\n").map((line) => line.replace(ERROR_MARK, "").replace(/\s+/gu, " ").trim())
        .filter((line) => line && !EXIT_LINE.test(line));
    const own = lines.findLast((line) => !NPM_LINE.test(line) && TELLING.test(line));
    return own ?? lines.find((line) => specificNpm(line, NPM_ERROR)) ?? lines.find((line) => specificNpm(line, NPM_WARN));
}

// The failure is printed last, so the clip drops the oldest whole lines first.
export function keepTail(text, max) {
    const lines = text.split("\n");
    const kept = [];
    let size = 0;
    for (const line of lines.toReversed()) {
        const cost = Buffer.byteLength(line) + (kept.length ? 1 : 0);
        if (size + cost > max) break;
        kept.unshift(line);
        size += cost;
    }
    return kept.length ? kept.join("\n") : tailBytes(lines.at(-1), max);
}

// Only when the last line alone is over the limit. The cut moves onto a character boundary.
function tailBytes(text, max) {
    const bytes = Buffer.from(text);
    let start = Math.max(0, bytes.length - max);
    while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start += 1;
    return bytes.subarray(start).toString("utf8");
}

export function createCiWatch({ github, pr, sha, log, clock = () => performance.now(), sonarGraceMs = SONAR_GRACE_MS }) {
    let conflicts = 0;
    let sonar;

    function pollFailed(signal, error) {
        signal?.throwIfAborted();
        log?.warn("recovery", { details: { reason: "ci_poll_retry", status: error?.status } });
    }

    function latestRun(runs) {
        return runs.filter((run) => run?.head_sha === sha && run.event === "pull_request")
            .reduce((best, run) => (best && best.id > run.id ? best : run), undefined);
    }

    async function conflictConfirmed(signal) {
        try {
            const { mergeable, head } = (await github.getPull({ number: pr, signal })) ?? {};
            if (head?.sha === sha && mergeable === false) conflicts += 1;
            else if (mergeable === true || (typeof head?.sha === "string" && head.sha !== sha)) conflicts = 0;
        } catch (error) {
            pollFailed(signal, error);
        }
        return conflicts >= 2;
    }

    async function excerptOf(job, signal) {
        try {
            return logExcerpt(await github.jobLog({ jobId: job.id, signal }));
        } catch (error) {
            signal?.throwIfAborted();
            log?.warn("recovery", { details: { reason: "ci_log_unavailable", status: error?.status } });
            return "";
        }
    }

    // A red gate fails the Sonar step too, but it leaves an analysis, which ends the wait before this check runs. A step that
    // stays failed without one never sent a report. A log that can't be read gets more time, because it can't rule that out.
    async function sonarFailure({ id, run_attempt: attempt }, job, step, signal) {
        const key = `${id}/${attempt}`;
        if (sonar?.key !== key) sonar = { key, since: clock() };
        const waited = clock() - sonar.since;
        if (waited < sonarGraceMs) return undefined;
        const excerpt = await excerptOf(job, signal);
        if (REPORT_SENT.test(excerpt) || (excerpt === "" && waited < 3 * sonarGraceMs)) return undefined;
        return { status: "sonar_failed", step: step.name, refused: SONAR_REFUSED.test(excerpt), log: excerpt };
    }

    async function failedStep(signal) {
        const latest = latestRun(await github.listRunsForSha({ sha, signal }));
        if (latest?.status !== "completed" || latest.conclusion !== "failure") return undefined;
        const jobs = await github.listJobs({ runId: latest.id, signal });
        const job = jobs.find((entry) => entry?.conclusion === "failure");
        const step = job?.steps?.find((entry) => entry?.conclusion === "failure");
        if (SONAR_STEP.test(step?.name ?? "")) return sonarFailure(latest, job, step, signal);
        const name = step?.name ?? job?.name ?? null;
        if (!step || INFRA_STEP.test(step.name)) return { status: "ci_failed", step: name, infra: true };
        return { status: "ci_failed", step: name, infra: false, log: await excerptOf(job, signal) };
    }

    async function ciFailure(signal) {
        try {
            return await failedStep(signal);
        } catch (error) {
            pollFailed(signal, error);
            return undefined;
        }
    }

    return async function check(signal) {
        if (await conflictConfirmed(signal)) return { status: "conflict" };
        return ciFailure(signal);
    };
}
