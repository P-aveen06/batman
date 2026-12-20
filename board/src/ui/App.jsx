import { ControlledKanbanBoard } from "react-custom-kanban-board";
import { isOutOfTries } from "../task-state.js";
import { columns } from "./board-model.js";
import { BoardAlert } from "./components/BoardAlert.jsx";
import { CardFace } from "./components/CardFace.jsx";
import { CardForm } from "./components/CardForm.jsx";
import { CardTimeline } from "./components/CardTimeline.jsx";
import { RetryActions } from "./components/RetryActions.jsx";
import { UsageBadge } from "./components/UsageBadge.jsx";
import { useBoard } from "./use-board.js";

// Only the move/reorder callbacks persist changes to this server-owned board.
const ignoreCardsChange = () => {};

export function App() {
    const board = useBoard();
    const renderTimeline = (card) => (
        <CardTimeline key={`timeline:${card.id}`} cardId={card.id} postComment={board.comment} isSaving={board.isSaving} />
    );

    return (
        <main className="nightshift">
            <header className="page-header">
                <h1>Nightshift board</h1>
                <UsageBadge usage={board.usage} />
            </header>
            <section className="new-card" aria-labelledby="new-card-heading">
                <h2 id="new-card-heading">New card</h2>
                <CardForm onSave={board.create} isSaving={board.isSaving} />
            </section>
            <BoardAlert message={board.error} dismiss={board.dismissError} />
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
                        {isOutOfTries(card) && <RetryActions key={`retry:${card.id}`} card={card} retry={board.retry}
                            startOver={board.startOver} close={close} isSaving={board.isSaving} />}
                        {renderTimeline(card)}
                    </>
                )}
            />
        </main>
    );
}
