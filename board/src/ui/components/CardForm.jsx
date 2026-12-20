import { useId, useState } from "react";
import { AutopilotSwitch } from "./AutopilotSwitch.jsx";

export function CardForm({ card, onSave, isSaving, onSaved }) {
    const id = useId();
    const [title, setTitle] = useState(card?.title ?? "");
    const [description, setDescription] = useState(card?.description ?? "");
    const [checks, setChecks] = useState(card?.acceptance_checks.join("\n") ?? "");
    const [autopilot, setAutopilot] = useState(card?.autopilot ?? false);
    const [error, setError] = useState(null);

    async function submit(event) {
        event.preventDefault();
        const trimmedTitle = title.trim();
        if (!trimmedTitle) {
            setError("Enter a title.");
            return;
        }
        const task = { title: trimmedTitle, description, autopilot };
        if (card) task.acceptance_checks = checks.split("\n").map((check) => check.trim()).filter(Boolean);
        setError(null);
        try {
            await onSave(task);
            if (card) {
                onSaved();
            } else {
                setTitle("");
                setDescription("");
                setAutopilot(false);
            }
        } catch (failure) {
            setError(failure.message);
        }
    }

    return (
        <form onSubmit={submit}>
            <fieldset className="card-fields" disabled={isSaving}>
                <div className="field">
                    <label htmlFor={`${id}-title`}>Title</label>
                    <input id={`${id}-title`} value={title} onChange={(event) => setTitle(event.target.value)} required />
                </div>
                <div className="field">
                    <label htmlFor={`${id}-description`}>Description</label>
                    <textarea id={`${id}-description`} rows={2} value={description} onChange={(event) => setDescription(event.target.value)} />
                </div>
                {card && <div className="field">
                    <label htmlFor={`${id}-checks`}>Acceptance checks (one per line)</label>
                    <textarea id={`${id}-checks`} rows={3} value={checks} onChange={(event) => setChecks(event.target.value)} />
                </div>}
                <div className="form-actions">
                    <AutopilotSwitch checked={autopilot} onChange={setAutopilot} />
                    <button type="submit">{card ? "Save changes" : "Create card"}</button>
                </div>
            </fieldset>
            {error && <p role="alert" className="error-message">{error}</p>}
        </form>
    );
}
