import { useLayoutEffect } from "react";
import { isAutopilotOff, isOpenCard } from "../autopilot-model.js";
import { href } from "../router.js";
import { Chip } from "./Chip.jsx";

function keepControlKeys(event) {
    // The sortable wrapper uses the same keys as native links, so stop them here.
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
}

// Presses on the checkbox belong to the checkbox, not to a drag of the card.
function keepOwnPresses(event) {
    event.stopPropagation();
}

function SelectBox({ title, checked, onToggle }) {
    // The input carries the handlers and covers the whole 40x40 wrapper, so a press here never starts a card drag.
    return (
        <div className="board-card-select">
            <input
                type="checkbox"
                aria-label={`Select ${title}`}
                checked={checked}
                onChange={onToggle}
                onPointerDown={keepOwnPresses}
                onMouseDown={keepOwnPresses}
                onTouchStart={keepOwnPresses}
                onKeyDown={keepOwnPresses}
            />
            <span className="board-card-select-box" aria-hidden="true" />
        </div>
    );
}

export function CardFace({ card, info = {}, actions, beginDrag, selection }) {
    const { isDragging } = actions;
    useLayoutEffect(() => {
        if (isDragging) return beginDrag();
        return undefined;
    }, [beginDrag, isDragging]);

    const needsYou = card.run_status === "needs_you";
    const tabIndex = isDragging ? -1 : 0;
    const selecting = Boolean(selection?.selecting && isOpenCard(card));
    const className = [
        "board-card",
        needsYou && "board-card-needs-you",
        selecting && "board-card-selecting",
    ].filter(Boolean).join(" ");
    return (
        <article className={className} onKeyDown={keepControlKeys}>
            {(selecting || info.path) && (
                <div className="board-card-top">
                    {info.path && <p className="board-card-path">{info.path}</p>}
                    {selecting && <SelectBox title={card.title} checked={selection.checked} onToggle={selection.onToggle} />}
                </div>
            )}
            <a className="board-card-title" href={href("task", { task: card.id })} tabIndex={tabIndex}>
                {card.title}
            </a>
            {isAutopilotOff(card) && <p className="board-card-autopilot">Autopilot off</p>}
            {info.tryText && <p className="board-card-try">{info.tryText}</p>}
            {info.reason && <p className="board-card-reason">{info.reason}</p>}
            {(info.chip || info.prUrl) && (
                <div className="board-card-foot">
                    {info.chip && <Chip kind={info.chip.kind}>{info.chip.text}</Chip>}
                    {info.prUrl && (
                        <a className="board-card-pr" href={info.prUrl} target="_blank" rel="noopener noreferrer" tabIndex={tabIndex}>
                            PR <span aria-hidden="true">↗</span>
                            <span className="sr-only"> for {card.title} (opens in a new tab)</span>
                        </a>
                    )}
                </div>
            )}
        </article>
    );
}
