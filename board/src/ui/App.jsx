import { useEffect, useMemo, useState } from "react";
import { ControlledKanbanBoard } from "react-custom-kanban-board";
import { COLUMN_TITLES } from "../columns.js";
import { badgeText, columns, matchesFilter } from "./board-model.js";
import { CardFace } from "./components/CardFace.jsx";
import { CardForm } from "./components/CardForm.jsx";
import { CardTimeline } from "./components/CardTimeline.jsx";
import { UsageBadge } from "./components/UsageBadge.jsx";
import { useBoard } from "./use-board.js";

// Only the move/reorder callbacks persist changes to this server-owned board.
const ignoreCardsChange = () => {};
const serviceNames = { sonar: "Sonar", github: "GitHub", opencode: "OpenCode" };

function AlertIcon() {
    return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v4M12 16h.01" />
        </svg>
    );
}

function errorHint(message) {
    if (message.startsWith("Cannot move from On Hold")) {
        return "Move it back to where it was held from to resume, or drop it in To Do to start over.";
    }
    if (message.includes("job is not done")) {
        return "Wait for the current job to finish, or move the card to On Hold to pause it.";
    }
    if (message === "Cannot move a running task to To Do") {
        return "Move it to On Hold first to pause the running job.";
    }
    if (message.startsWith("Cannot move from ")) {
        return "Cards advance one stage at a time: To Do → Build → Code Validation → In PR.";
    }
    if (message.includes("runs used today")) {
        return "Your daily run limit resets at midnight IST.";
    }
    return null;
}

function ErrorToast({ message, onDismiss }) {
    if (!message) return null;
    const hint = errorHint(message);
    return (
        <div className="ns-toast" role="alert">
            <span className="ns-toast-icon"><AlertIcon /></span>
            <div className="ns-toast-body">
                <p className="ns-toast-title">{message}</p>
                {hint && <p className="ns-toast-hint">{hint}</p>}
            </div>
            <button type="button" className="ns-toast-dismiss" onClick={onDismiss}>Dismiss</button>
        </div>
    );
}

function HealthBanner({ health }) {
    if (health?.healthy !== false) return null;
    const failures = health.failures.map(({ service, status }) => {
        const reason = typeof status === "number" ? `HTTP ${status}` : status.replaceAll("_", " ");
        return `${serviceNames[service]} (${reason})`;
    });
    return (
        <div className="board-alert" role="alert">
            <span className="board-alert-icon"><AlertIcon /></span>
            <span>Harness is not claiming new cards: {failures.join(", ")}.</span>
        </div>
    );
}

function MoonIcon() {
    return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
    );
}

function PlusIcon() {
    return (
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5"
            strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
        </svg>
    );
}

function SearchIcon() {
    return (
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" aria-hidden="true" className="search-icon">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
        </svg>
    );
}

function TagIcon({ id }) {
    if (id === "tirion") {
        return (
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7"
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 4.5 6.5 8 3 11.5M8 11.5h5" />
            </svg>
        );
    }
    if (id === "sonar") {
        return (
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6"
                strokeLinecap="round" aria-hidden="true">
                <path d="M2.5 11.5a8.5 8.5 0 0 1 8.5-8.5" />
                <path d="M5.5 11.5a5.5 5.5 0 0 1 5.5-5.5" />
                <circle cx="10.5" cy="10.5" r="1.3" fill="currentColor" stroke="none" />
            </svg>
        );
    }
    return <span className="omega-glyph" aria-hidden="true">Ω</span>;
}

function ColumnTags({ columnKey, tags }) {
    if (!tags?.length) return null;
    return (
        <>
            <span className={`queue-pipeline-bar queue-pipeline-${columnKey}`} aria-hidden="true" />
            <div className="queue-tags" aria-label="Powered by">
                {tags.map((tag) => (
                    <span key={tag.id} className={`pipe-tag pipe-tag-${tag.id}`} title={tag.description}>
                        <span className="pipe-tag-icon"><TagIcon id={tag.id} /></span>
                        <span>{tag.label}</span>
                    </span>
                ))}
            </div>
        </>
    );
}

function NewCardModal({ open, onClose, onSave, isSaving }) {
    useEffect(() => {
        if (!open) return undefined;
        const onKeyDown = (event) => {
            if (event.key === "Escape") onClose();
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [open, onClose]);

    if (!open) return null;
    return (
        <div className="ns-modal-backdrop" role="presentation" onClick={(event) => {
            if (event.target === event.currentTarget) onClose();
        }}>
            <div className="ns-modal" role="dialog" aria-modal="true" aria-labelledby="new-card-heading">
                <div className="ns-modal-header">
                    <h2 id="new-card-heading">New card</h2>
                    <button type="button" className="icon-close" onClick={onClose} aria-label="Close new card dialog">
                        ×
                    </button>
                </div>
                <div className="ns-modal-body">
                    <CardForm onSave={onSave} isSaving={isSaving} onSaved={onClose} onCancel={onClose} />
                </div>
            </div>
        </div>
    );
}

function DrawerMeta({ card }) {
    const badges = badgeText(card);
    const pr = /^https?:\/\//i.test(card.pr_url ?? "") ? card.pr_url : null;
    return (
        <div className="drawer-meta">
            <div className="drawer-meta-left">
                <span className="drawer-column">{COLUMN_TITLES[card.column] ?? card.status}</span>
                <span aria-hidden="true" className="drawer-sep">·</span>
                <span className={`status-chip run-${card.run_status}`}>
                    <span className="status-dot" aria-hidden="true" />
                    {badges.run}
                </span>
                {badges.attempt && <span className="drawer-attempt">{badges.attempt}</span>}
                {badges.stalled && <span className="badge stalled">{badges.stalled}</span>}
                {badges.gate && <span className={`badge gate-${card.last_gate}`}>{badges.gate}</span>}
            </div>
            {pr && (
                <a className="pr-chip" href={pr} target="_blank" rel="noopener noreferrer">
                    View PR <span aria-hidden="true">↗</span><span className="sr-only">for {card.title} (opens in a new tab)</span>
                </a>
            )}
        </div>
    );
}

export function App() {
    const board = useBoard();
    const [filter, setFilter] = useState("all");
    const [query, setQuery] = useState("");
    const [isNewCardOpen, setNewCardOpen] = useState(false);

    const needsYouCount = useMemo(
        () => board.cards.filter((card) => card.run_status === "needs_you").length,
        [board.cards],
    );
    const filteredCards = useMemo(
        () => board.cards.filter((card) => matchesFilter(card, filter, query)),
        [board.cards, filter, query],
    );

    const filters = [
        { id: "all", label: "All" },
        { id: "needs_you", label: `Needs you (${needsYouCount})` },
        { id: "autopilot", label: "Autopilot" },
        { id: "done", label: "Done" },
    ];

    const renderTimeline = (card) => (
        <CardTimeline key={card.id} cardId={card.id} postComment={board.comment} isSaving={board.isSaving} />
    );

    return (
        <div className="nightshift">
            <header className="ns-header">
                <div className="ns-header-top">
                    <div className="ns-brand">
                        <div className="ns-logo"><MoonIcon /></div>
                        <div className="ns-brand-text">
                            <h1>Nightshift</h1>
                            <p className="ns-subtitle">Task board</p>
                        </div>
                    </div>
                    <div className="ns-header-actions">
                        <UsageBadge usage={board.usage} />
                        <button type="button" className="btn-primary btn-new-card" onClick={() => setNewCardOpen(true)}>
                            <PlusIcon />
                            <span>New card</span>
                        </button>
                    </div>
                </div>
                <div className="ns-toolbar">
                    <div className="ns-search">
                        <SearchIcon />
                        <input
                            type="search"
                            aria-label="Search cards"
                            placeholder="Search cards or reasons…"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                    </div>
                    <div className="filter-group" role="group" aria-label="Quick filters">
                        {filters.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                className={filter === item.id ? "filter-pill active" : "filter-pill"}
                                aria-pressed={filter === item.id}
                                onClick={() => setFilter(item.id)}
                            >
                                {item.label}
                            </button>
                        ))}
                    </div>
                </div>
            </header>

            <main className="ns-main">
                <HealthBanner health={board.health} />
                <ControlledKanbanBoard
                    columns={columns}
                    cards={filteredCards}
                    onCardsChange={ignoreCardsChange}
                    onCardMove={board.move}
                    onCardReorder={board.move}
                    isLoading={board.isLoading}
                    injectStyles={false}
                    enableCardDetails
                    renderColumnHeader={(column, { count }) => (
                        <div className="queue-header">
                            <div className="queue-header-row">
                                <h2 className="queue-title">
                                    <span className="queue-dot" style={{ background: column.color }} aria-hidden="true" />
                                    <span>{column.title}</span>
                                    <span className="queue-count" aria-label={`${count} cards`}>{count}</span>
                                </h2>
                                {column.key === "todo" && (
                                    <button
                                        type="button"
                                        className="queue-add-btn"
                                        aria-label="Add card to To Do"
                                        onClick={() => setNewCardOpen(true)}
                                    >
                                        <PlusIcon />
                                    </button>
                                )}
                            </div>
                            <ColumnTags columnKey={column.key} tags={column.tags} />
                        </div>
                    )}
                    renderCard={(card, _drag, _expanded, _toggle, actions) => (
                        <CardFace card={card} actions={actions} beginDrag={board.beginDrag} />
                    )}
                    renderCardDetailsExtra={renderTimeline}
                    // The package only mounts the extra slot for its built-in form.
                    // Reuse it beside our custom form so comments have their own form.
                    renderCardDetails={(card, { close }) => (
                        <div className="drawer-content">
                            <DrawerMeta card={card} />
                            <CardForm key={card.id} card={card} onSave={(patch) => board.update(card.id, patch)}
                                onSaved={close} isSaving={board.isSaving} />
                            {renderTimeline(card)}
                        </div>
                    )}
                />
            </main>

            <NewCardModal
                open={isNewCardOpen}
                onClose={() => setNewCardOpen(false)}
                onSave={board.create}
                isSaving={board.isSaving}
            />

            <ErrorToast message={board.error} onDismiss={board.dismissError} />
        </div>
    );
}
