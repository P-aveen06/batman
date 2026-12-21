import { useLayoutEffect } from "react";
import { badgeText } from "../board-model.js";

function keepControlKeys(event) {
    // The sortable wrapper uses the same keys as native buttons and links.
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
}

export function CardFace({ card, actions, beginDrag }) {
    const { isDragging, openDetails } = actions;
    useLayoutEffect(() => {
        if (isDragging) return beginDrag();
    }, [beginDrag, isDragging]);

    const badges = badgeText(card);
    const reason = card.run_status === "needs_you" && card.needs_you_reason;
    const pr = /^https?:\/\//i.test(card.pr_url ?? "") ? card.pr_url : null;
    return (
        <article className="task-card" onKeyDown={keepControlKeys}>
            <button type="button" className="task-title" onClick={openDetails} tabIndex={isDragging ? -1 : 0}>
                {card.title}
            </button>
            <div className="badges">
                <span className={`badge run-${card.run_status}`}>{badges.run}</span>
                {badges.attempt && <span className="badge">{badges.attempt}</span>}
                {badges.stalled && <span className="badge stalled">{badges.stalled}</span>}
                {badges.gate && <span className={`badge gate-${card.last_gate}`}>{badges.gate}</span>}
                {card.autopilot && <span className="badge autopilot">Autopilot</span>}
                {pr && <a href={pr} target="_blank" rel="noopener noreferrer" tabIndex={isDragging ? -1 : 0}>
                    PR <span className="sr-only">for {card.title} (opens in a new tab)</span>
                </a>}
            </div>
            {reason && <p className="card-reason" title={reason}>Needs you: {reason}</p>}
        </article>
    );
}
