import { useLayoutEffect } from "react";
import { badgeText } from "../board-model.js";

function keepControlKeys(event) {
    // The sortable wrapper uses the same keys as native buttons and links.
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
}

function AttemptDots({ attempt, limit, label }) {
    const dots = [];
    for (let index = 1; index <= limit; index++) {
        dots.push(<span key={index} className={index <= attempt ? "attempt-dot filled" : "attempt-dot"} />);
    }
    return (
        <span className="attempt-indicator" title={label} aria-label={label}>
            <span className="attempt-dots" aria-hidden="true">{dots}</span>
            <span>{attempt}/{limit}</span>
        </span>
    );
}

export function CardFace({ card, actions, beginDrag }) {
    const { isDragging, openDetails } = actions;
    useLayoutEffect(() => {
        if (isDragging) return beginDrag();
    }, [beginDrag, isDragging]);

    const badges = badgeText(card);
    const isRunning = card.run_status === "running";
    const reason = card.run_status === "needs_you" && card.needs_you_reason;
    const pr = /^https?:\/\//i.test(card.pr_url ?? "") ? card.pr_url : null;
    const limit = card.retry_limit ?? 3;
    return (
        <article className={`task-card card-status-${card.run_status}`} onKeyDown={keepControlKeys}>
            {isRunning && (
                <span className="running-bar" aria-hidden="true">
                    <span className="running-bar-fill" />
                </span>
            )}
            <button type="button" className="task-title" onClick={openDetails} tabIndex={isDragging ? -1 : 0}>
                {card.title}
            </button>
            {reason && <p className="card-reason" title={reason}>{reason}</p>}
            <div className="card-meta">
                <div className="card-meta-left">
                    <span className={`status-chip run-${card.run_status}`}>
                        <span className="status-dot" aria-hidden="true" />
                        {badges.run}
                    </span>
                    {badges.attempt && <AttemptDots attempt={card.attempt} limit={limit} label={badges.attempt} />}
                    {badges.stalled && <span className="badge stalled">{badges.stalled}</span>}
                    {badges.gate && <span className={`badge gate-${card.last_gate}`}>{badges.gate}</span>}
                </div>
                <div className="card-meta-right">
                    {card.autopilot && (
                        <span className="icon-chip autopilot" title="Autopilot enabled" aria-label="Autopilot">⚡</span>
                    )}
                    {pr && (
                        <a className="pr-chip" href={pr} target="_blank" rel="noopener noreferrer" tabIndex={isDragging ? -1 : 0}>
                            PR <span aria-hidden="true">↗</span><span className="sr-only">for {card.title} (opens in a new tab)</span>
                        </a>
                    )}
                </div>
            </div>
        </article>
    );
}
