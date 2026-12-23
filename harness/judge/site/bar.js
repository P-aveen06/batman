// The bar under the board in the judge run. It shows whether the harness runs and holds the two plug buttons.
const POLL_MS = 1_000;

function element(tag, { text, ...properties } = {}, children = []) {
    const node = Object.assign(document.createElement(tag), properties);
    if (text !== undefined) node.textContent = text;
    node.append(...children);
    return node;
}

async function call(path, body) {
    const options = body && {
        method: "POST", headers: { "Content-Type": "application/json", "X-Batman-Judge": "1" }, body: JSON.stringify(body),
    };
    const response = await fetch(`/judge/${path}`, options);
    const answer = await response.json();
    if (!response.ok) throw new Error(answer.message);
    return answer;
}

const stepName = (step) => step.replace(/^\d+-/u, "").replaceAll("-", " ");

function stateText({ state, pid, signal }) {
    if (state === "running") return `Harness running, process ${pid}`;
    if (signal === "SIGKILL") return `Plug pulled: process ${pid} was killed (SIGKILL). The tickets stand still, and the board says so after 3 minutes.`;
    return "Harness stopped";
}

function storyText(story, { state }) {
    if (!story || state !== "running") return "";
    const from = story.replayed.length ? `From Omega's journal, not run again: ${story.replayed.map(stepName).join(", ")}. ` : "";
    const next = story.ranAgain ? "Cut off by the kill, so run again" : "Went on with";
    return `After the restart: ${from}${next}: ${stepName(story.step)}.`;
}

const note = element("p", { className: "judge-note" }, [
    element("strong", { text: "SIMULATED: " }), "AI answers, Tirion, SonarQube and GitHub. ",
    element("strong", { text: "Real: " }), "the board, the harness, the Omega agents and their journal, Git, the tests and the kill.",
]);
const state = element("p", { className: "judge-state", role: "status", text: "Connecting…" });
const story = element("p", { className: "judge-story", role: "status" });
const log = element("pre", { className: "judge-log", hidden: true, tabIndex: 0 });
const pull = element("button", { type: "button", className: "judge-main", text: "Pull the plug", disabled: true });
const plugIn = element("button", { type: "button", className: "judge-main", text: "Plug it back in", disabled: true });
const showLog = element("button", { type: "button", text: "Show log", ariaExpanded: "false" });
const name = element("input", { type: "text", placeholder: "Your own project", ariaLabel: "Name of your own project", maxLength: 60, required: true });
const form = element("form", { className: "judge-row" }, [name, element("button", { text: "Add project" })]);

function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
}

function show(status) {
    const running = status.plug.state === "running";
    setText(state, stateText(status.plug));
    setText(story, storyText(status.story, status.plug));
    setText(log, ["Times are in UTC", ...status.log].join("\n"));
    pull.disabled = !running;
    plugIn.disabled = running;
}

async function act(work) {
    try {
        await work();
    } catch (error) {
        setText(state, error.message || "The judge run does not answer. Is it still running in the terminal?");
    }
}

pull.addEventListener("click", () => act(async () => show(await call("plug", { in: false }))));
plugIn.addEventListener("click", () => act(async () => show(await call("plug", { in: true }))));
showLog.addEventListener("click", () => {
    log.hidden = !log.hidden;
    showLog.ariaExpanded = String(!log.hidden);
    showLog.textContent = log.hidden ? "Show log" : "Hide log";
});
form.addEventListener("submit", (event) => {
    event.preventDefault();
    void act(async () => {
        const { id } = await call("projects", { name: name.value });
        name.value = "";
        window.location.hash = `#/projects/${id}`;
        window.location.reload();
    });
});

document.body.append(element("section", { className: "judge-bar", ariaLabel: "Judge run" }, [
    note, element("div", { className: "judge-row" }, [state, pull, plugIn, showLog, form]), story, log,
]));

async function poll() {
    await act(async () => show(await call("status")));
    setTimeout(poll, POLL_MS);
}

await poll();
