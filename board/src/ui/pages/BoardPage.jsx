import { useMemo, useState } from "react";
import { ControlledKanbanBoard } from "react-custom-kanban-board";
import { CardFace } from "../components/CardFace.jsx";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { ProjectHeader, ProjectMissing } from "../components/ProjectHeader.jsx";
import { SelectionBar } from "../components/SelectionBar.jsx";
import {
    capMerged, columns, countByColumn, countNeedsYou, describeCards, errorHint, matchesFilter, nextTaskId,
} from "../board-model.js";
import { useBoard } from "../use-board.js";
import { useBulkAutopilot, useSelection } from "../use-selection.js";
import "../styles/board.css";
import "../styles/modules.css";

const ignoreCardsChange = () => {};
// Reordering inside a column is not saved, so the drop is ignored.
const ignoreReorder = () => {};
const NO_MODULES = [];

function BoardToast({ message, onDismiss }) {
    if (!message) return null;
    const hint = errorHint(message);
    return (
        <div className="board-toast" role="alert">
            <div className="board-toast-body">
                <p className="board-toast-title">{message}</p>
                {hint && <p className="board-toast-hint">{hint}</p>}
            </div>
            <button type="button" className="btn-secondary" onClick={onDismiss}>Dismiss</button>
        </div>
    );
}

function ColumnHeader({ column, count, note }) {
    return (
        <div className="board-column-head">
            <div className="board-column-title-row">
                <h2 className="board-column-title">{column.title}</h2>
                <span className="board-column-count">{count}</span>
            </div>
            <p className="board-column-caption">{column.caption}</p>
            {note && <p className="board-column-note">{note}</p>}
            {column.tools && (
                <ul className="board-column-tools">
                    {column.tools.map((tool) => (
                        <li key={tool} className="board-column-tool">{tool}</li>
                    ))}
                </ul>
            )}
        </div>
    );
}

function BoardFilters({ filters, onChange, modules, needsYouCount, selecting, onToggleSelecting }) {
    return (
        <div className="board-filters">
            <div className="field board-search">
                <label htmlFor="board-search">Search</label>
                <input
                    id="board-search"
                    className="input"
                    type="search"
                    placeholder="Title or reason"
                    value={filters.query}
                    onChange={(event) => onChange({ query: event.target.value })}
                />
            </div>
            <div className="field board-module">
                <label htmlFor="board-module">Module</label>
                <select
                    id="board-module"
                    value={filters.moduleId}
                    onChange={(event) => onChange({ moduleId: event.target.value })}
                >
                    <option value="all">All modules</option>
                    {modules.map((module) => (
                        <option key={module.id} value={module.id}>{module.title}</option>
                    ))}
                </select>
            </div>
            <button
                type="button"
                className="btn-secondary board-needs-toggle"
                aria-pressed={filters.needsYouOnly}
                onClick={() => onChange({ needsYouOnly: !filters.needsYouOnly })}
            >
                Needs you ({needsYouCount})
            </button>
            <button
                type="button"
                className="btn-secondary board-select-toggle"
                aria-pressed={selecting}
                onClick={onToggleSelecting}
            >
                Select cards
            </button>
        </div>
    );
}

function columnNote(key, hidden) {
    return key === "in_pr" && hidden > 0 ? `${hidden} more merged` : null;
}

export default function BoardPage({ params }) {
    const projectId = params.project;
    const [filters, setFilters] = useState({ query: "", moduleId: "all", needsYouOnly: false });
    const board = useBoard(projectId);
    const { feed } = board;
    const modules = feed.modules.data ?? NO_MODULES;
    const nextId = nextTaskId(feed.status.data, projectId);
    const infoById = useMemo(
        () => describeCards(board.cards, modules, nextId),
        [board.cards, modules, nextId],
    );
    const filtered = useMemo(
        () => board.cards.filter((card) => matchesFilter(card, filters)),
        [board.cards, filters],
    );
    const { visible, hidden } = useMemo(() => capMerged(filtered), [filtered]);
    const counts = useMemo(() => countByColumn(filtered), [filtered]);
    const needsYouCount = countNeedsYou(board.cards);
    const selection = useSelection(board.cards);
    const bulk = useBulkAutopilot(projectId, [...selection.selected], () => {
        selection.clear();
        board.feed.reloadAll();
    });
    const cardSelection = (card) => ({
        selecting: selection.selecting,
        checked: selection.selected.has(card.id),
        onToggle: () => selection.toggle(card.id),
    });

    if (!feed.project) {
        return <div className="page"><ProjectMissing projects={feed.projects} /></div>;
    }

    const project = feed.project;
    const renderHeader = (column) => (
        <ColumnHeader column={column} count={counts[column.key] ?? 0} note={columnNote(column.key, hidden)} />
    );
    const renderCard = (card, _drag, _expanded, _toggle, actions) => (
        <CardFace
            card={card}
            info={infoById.get(card.id)}
            actions={actions}
            beginDrag={board.beginDrag}
            selection={cardSelection(card)}
        />
    );

    return (
        <div className={selection.selecting ? "page board-page board-page-selecting" : "page board-page"}>
            <ProjectHeader project={project} view="board" onChanged={feed.reloadAll} />
            {project.state !== "running" && (
                <p className="board-off-note">This project is off, so nothing starts by itself.</p>
            )}
            <BoardFilters
                filters={filters}
                onChange={(patch) => setFilters((current) => ({ ...current, ...patch }))}
                modules={modules}
                needsYouCount={needsYouCount}
                selecting={selection.selecting}
                onToggleSelecting={selection.toggleSelecting}
            />
            <ErrorNote message={feed.tasks.error} />
            {feed.tasks.isLoading && !feed.tasks.data ? (
                <p>Loading…</p>
            ) : (
                <div className="board-scroll">
                    <ControlledKanbanBoard
                        columns={columns}
                        cards={visible}
                        onCardsChange={ignoreCardsChange}
                        onCardMove={(id, to) => board.move(id, to)}
                        onCardReorder={ignoreReorder}
                        injectStyles={false}
                        emptyColumnMessage="No cards."
                        renderColumnHeader={renderHeader}
                        renderCard={renderCard}
                    />
                </div>
            )}
            {selection.selecting && (
                <>
                    <SelectionBar
                        count={selection.selected.size}
                        saving={bulk.saving}
                        status={bulk.status}
                        onSelectVisible={() => selection.selectVisible(visible)}
                        onTurnOn={bulk.turnOn}
                        onTurnOff={bulk.turnOff}
                        onDone={selection.toggleSelecting}
                    />
                    <ErrorNote message={bulk.error} />
                </>
            )}
            <BoardToast message={board.error} onDismiss={board.dismissError} />
        </div>
    );
}
