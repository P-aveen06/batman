import { useId, useState } from "react";
import { BoardAlert } from "./BoardAlert.jsx";

export function RetryActions({ card, retry, startOver, close, isSaving }) {
    const id = useId();
    const [notes, setNotes] = useState("");
    const [error, setError] = useState(null);

    async function save(action) {
        setError(null);
        try {
            await action();
            close();
        } catch (failure) {
            setError(failure.message);
        }
    }

    function submit(event) {
        event.preventDefault();
        return save(() => retry(card.id, notes.trim()));
    }

    function confirmStartOver() {
        if (window.confirm("Start over? This moves the card to To Do and resets its attempt.")) {
            void save(() => startOver(card.id));
        }
    }

    return (
        <form className="retry-actions" onSubmit={submit}>
            <BoardAlert message={error} dismiss={() => setError(null)} />
            <fieldset className="card-fields" disabled={isSaving}>
                <div className="field">
                    <label htmlFor={id}>Retry notes</label>
                    <textarea id={id} rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} required />
                </div>
                <div className="form-actions">
                    <button type="submit" disabled={!notes.trim()}>Retry with my notes</button>
                    <button type="button" onClick={confirmStartOver}>Start over</button>
                </div>
            </fieldset>
        </form>
    );
}
