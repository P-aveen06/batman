import { ControlledKanbanBoard } from "react-custom-kanban-board";
import { columns } from "./board-model.js";
import { CardFace } from "./components/CardFace.jsx";
import { CardForm } from "./components/CardForm.jsx";
import { CardTimeline } from "./components/CardTimeline.jsx";
import { UsageBadge } from "./components/UsageBadge.jsx";
import { useBoard } from "./use-board.js";

// Only the move/reorder callbacks persist changes to this server-owned board.
const ignoreCardsChange = () => {};
const serviceNames = { sonar: "Sonar", github: "GitHub", opencode: "OpenCode" };

function HealthBanner({ health }) {
    if (health?.healthy !== false) return null;
    const failures = health.failures.map(({ service, status }) => {
        const reason = typeof status === "number" ? `HTTP ${status}` : status.replaceAll("_", " ");
        return `${serviceNames[service]} (${reason})`;
    });
    return <div className="board-alert" role="alert">Harness is not claiming new cards: {failures.join(", ")}.</div>;
}

export function App() {
    const board = useBoard();
    const renderTimeline = (card) => (
        <CardTimeline key={card.id} cardId={card.id} postComment={board.comment} isSaving={board.isSaving} />
    );

    return (
        <main className="nightshift">
            <header className="page-header">
                <h1>Nightshift board</h1>
                <UsageBadge usage={board.usage} />
            </header>
            <HealthBanner health={board.health} />
            <section className="new-card" aria-labelledby="new-card-heading">
                <h2 id="new-card-heading">New card</h2>
                <CardForm onSave={board.create} isSaving={board.isSaving} />
            </section>
            {board.error && <div className="board-alert">
                <span role="alert">{board.error}</span>
                <button type="button" onClick={board.dismissError}>Dismiss</button>
            </div>}
            <ControlledKanbanBoard
                columns={columns}
                cards={board.cards}
                onCardsChange={ignoreCardsChange}
                onCardMove={board.move}
                onCardReorder={board.move}
                isLoading={board.isLoading}
                injectStyles={false}
                enableCardDetails
                renderColumnHeader={(column, { count }) => (
                    <h2 className="queue-title">{column.title} <span aria-label={`${count} cards`}>{count}</span></h2>
                )}
                renderCard={(card, _drag, _expanded, _toggle, actions) => (
                    <CardFace card={card} actions={actions} beginDrag={board.beginDrag} />
                )}
                renderCardDetailsExtra={renderTimeline}
                // The package only mounts the extra slot for its built-in form.
                // Reuse it beside our custom form so comments have their own form.
                renderCardDetails={(card, { close }) => (
                    <>
                        <CardForm key={card.id} card={card} onSave={(patch) => board.update(card.id, patch)}
                            onSaved={close} isSaving={board.isSaving} />
                        {renderTimeline(card)}
                    </>
                )}
            />
        </main>
    );
}
