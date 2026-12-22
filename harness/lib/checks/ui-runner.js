import { chromium, errors } from "playwright";
import { expandRepeats } from "./repeat.js";

const NAVIGATION = { timeout: 20_000 };
const ACTION = { timeout: 5_000 };

class CheckActionError extends Error {}

export async function openUiBrowser(launchBrowser = (options) => chromium.launch(options)) {
    try {
        return await launchBrowser({ headless: true, ...NAVIGATION });
    } catch (error) {
        if (error.message.includes("Executable doesn't exist at")) {
            throw new Error("Chromium not installed", { cause: error });
        }
        throw error;
    }
}

export function describeUiStep(step) {
    const { action, path, label, value, role, name, text } = step;
    switch (action) {
        case "goto": return `Go to ${path}`;
        case "fill": return `Fill ${JSON.stringify(label)} with ${JSON.stringify(value)}`;
        case "click": return `Click ${role} ${JSON.stringify(name)}`;
        case "expectText": return `Expect visible text ${JSON.stringify(text)}`;
        case "expectNoText": return `Expect no visible text ${JSON.stringify(text)}`;
        default: return "Reload the page";
    }
}

async function expectText(page, step) {
    const state = step.action === "expectText" ? "visible" : "hidden";
    // Match any visible occurrence, including when another occurrence is hidden.
    const locator = page.getByText(expandRepeats(step.text)).filter({ visible: true }).first();
    try {
        await locator.waitFor({ state, ...ACTION });
        return null;
    } catch (error) {
        if (!(error instanceof errors.TimeoutError)) {
            throw error;
        }
        return `${describeUiStep(step)}: expectation timed out after ${ACTION.timeout} ms.`;
    }
}

function checkNavigation(response) {
    if (response && !response.ok()) {
        throw new CheckActionError(`Navigation returned HTTP ${response.status()}.`);
    }
}

// Playwright finds a control by part of its name, and refuses to choose when "Hours" also finds "Target hours".
// Only then the whole name decides.
async function onControl(act) {
    try {
        await act({});
    } catch (error) {
        if (!error.message.includes("strict mode violation")) throw error;
        await act({ exact: true });
    }
}

async function performStep(page, step, baseUrl) {
    switch (step.action) {
        case "goto": {
            const path = expandRepeats(step.path);
            const url = new URL(path, baseUrl);
            if (!path.startsWith("/") || url.origin !== new URL(baseUrl).origin) {
                throw new CheckActionError("Acceptance checks may only navigate to the local app.");
            }
            checkNavigation(await page.goto(url.href, NAVIGATION));
            break;
        }
        case "fill":
            await onControl((match) => page.getByLabel(expandRepeats(step.label), match).fill(expandRepeats(step.value), ACTION));
            break;
        case "click":
            await onControl((match) => page.getByRole(step.role, { name: expandRepeats(step.name), ...match }).click(ACTION));
            break;
        case "expectText":
        case "expectNoText":
            return expectText(page, step);
        case "reload":
            checkNavigation(await page.reload(NAVIGATION));
            break;
        default:
            throw new CheckActionError(`Unsupported UI action: ${step.action}.`);
    }
    return null;
}

async function runStep(page, step, baseUrl) {
    try {
        const failure = await performStep(page, step, baseUrl);
        return failure === null
            ? { action: step, passed: true, detail: "Completed." }
            : { action: step, passed: false, assertionFailed: true, detail: failure };
    } catch (error) {
        const controlTimeout = error instanceof errors.TimeoutError && (step.action === "fill" || step.action === "click");
        const runnerError = !(error instanceof CheckActionError || controlTimeout);
        return { action: step, passed: false, detail: error.message, ...(runnerError && { runnerError }) };
    }
}

export async function runUiCheck(check, baseUrl, browser) {
    const context = await browser.newContext();
    try {
        const page = await context.newPage();
        const steps = [];
        for (const step of check.steps) {
            const result = await runStep(page, step, baseUrl);
            steps.push(result);
            if (!result.passed) {
                break;
            }
        }
        const last = steps.at(-1);
        return { id: check.id, type: check.type, passed: last?.passed ?? true, steps, ...(last?.runnerError && { error: last.detail }) };
    } finally {
        await context.close();
    }
}
