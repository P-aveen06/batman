import { useId, useState } from "react";
import { retryTask, moveTask } from "../api.js";
import { blockerView } from "../blockers.js";
import { plural } from "../format.js";
import { Chip } from "./Chip.jsx";
import { ErrorNote } from "./ErrorNote.jsx";
import { useTaskAction } from "./TaskActions.jsx";

const NOTE_LIMIT = 4000;

// Only https links from the data are shown.
export function safeUrl(url) {
    return typeof url === "string" && /^https?:\/\//.test(url) ? url : null;
}

function waitingItems(blocks) {
    const items = [];
    if (blocks?.subtasks > 0) items.push(`${plural(blocks.subtasks, "later subtask", "later subtasks")} in this module`);
    for (const module of blocks?.modules ?? []) {
        items.push(`${module.title}, which needs this module`);
    }
    return items;
}

function WaitingList({ blocks }) {
    const items = waitingItems(blocks);
    if (!items.length) return <p>Nothing else is waiting for this.</p>;
    return (
        <ul className="plain-list">
            {items.map((item) => <li key={item}>{item}</li>)}
        </ul>
    );
}

function explanation(task, view) {
    if (task.blocker?.code === "retry_limit") return "Batman keeps the code so far and reads your note first. You get one more try.";
    if (!view.keepsCode) return `Batman plans this again from the latest code and reads your ${view.readsWord}.`;
    return null;
}

// The needs-you actions: a note box when the code takes one, then try again, start over or hold.
export function RetryActions({ task, project, onChanged }) {
    const id = useId();
    const view = blockerView(task);
    const [note, setNote] = useState("");
    const { busy, error, run } = useTaskAction(onChanged);
    const tooLong = note.length > NOTE_LIMIT;
    const missingAnswer = view.requiresNote && !note.trim();
    const hint = explanation(task, view);
    const canHold = task.column !== "on_hold";

    function retry() {
        const notes = view.takesNote && note.trim() ? note.trim() : undefined;
        return run(async () => {
            await retryTask(task.id, notes);
            setNote("");
        });
    }

    return (
        <div className="retry-box">
            {view.takesNote ? (
                <div className="field">
                    <label htmlFor={`${id}-note`} className="retry-title">{view.noteLabel}</label>
                    {hint && <p className="small muted">{hint}</p>}
                    <textarea
                        id={`${id}-note`}
                        rows={2}
                        value={note}
                        placeholder={view.notePlaceholder}
                        onChange={(event) => setNote(event.target.value)}
                    />
                    {tooLong && <p className="error-message" role="alert">A note can be up to {NOTE_LIMIT} characters.</p>}
                </div>
            ) : (
                <p className="small muted">It repeats the step that failed.</p>
            )}
            <div className="row retry-buttons">
                <button type="button" className="btn-primary" disabled={busy || tooLong || missingAnswer} onClick={retry}>
                    {view.retryText}
                </button>
                <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => run(() => moveTask(task.id, "todo"))}
                >
                    Start over from the latest code
                </button>
                {canHold && (
                    <button type="button" className="btn-secondary" disabled={busy} onClick={() => run(() => moveTask(task.id, "on_hold"))}>
                        Leave on hold
                    </button>
                )}
            </div>
            <p className="small muted">
                Start over puts it back in To Do with new tries.
                {project?.state === "paused" ? " This project is off, so nothing starts by itself." : ""}
            </p>
            <ErrorNote message={error} />
        </div>
    );
}

function linksFor(task) {
    const links = [];
    const pr = safeUrl(task.pr_url);
    if (pr) links.push({ label: "Pull request", url: pr });
    for (const link of task.blocker?.links ?? []) {
        const url = safeUrl(link.url);
        if (url) links.push({ label: link.label, url });
    }
    return links;
}

export function NeedsYouPanel({ task, blocks, project, onChanged }) {
    const id = useId();
    const view = blockerView(task);
    const links = linksFor(task);
    return (
        <section className="needs-you-panel" aria-labelledby={`${id}-title`}>
            <div className="needs-you-head">
                <Chip kind="you">Needs you</Chip>
                <h2 id={`${id}-title`} className="needs-you-title">{view.title}</h2>
            </div>
            <div className="needs-you-columns">
                <div>
                    <h3>Why it stopped</h3>
                    <p>{view.why}</p>
                </div>
                <div>
                    <h3>What is waiting</h3>
                    <WaitingList blocks={blocks} />
                </div>
            </div>
            {links.length > 0 && (
                <ul className="inline-links">
                    {links.map((link) => (
                        <li key={`${link.label}-${link.url}`}>
                            <a href={link.url} target="_blank" rel="noopener noreferrer">{link.label}</a>
                        </li>
                    ))}
                </ul>
            )}
            <RetryActions task={task} project={project} onChanged={onChanged} />
        </section>
    );
}
