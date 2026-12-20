import { useId, useState } from "react";
import { AutopilotSwitch } from "./AutopilotSwitch.jsx";

const isStructuredCheck = (check) => check !== null && typeof check === "object" && !Array.isArray(check);
const checkLine = (check) => isStructuredCheck(check) ? JSON.stringify(check) : check;

function editedChecks(checks, original) {
    const structured = new Map(original.filter(isStructuredCheck).map((check) => [checkLine(check), check]));
    return checks.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => structured.get(line) ?? line);
}

export function CardForm({ card, onSave, isSaving, onSaved }) {
    const id = useId();
    const [title, setTitle] = useState(card?.title ?? "");
    const [description, setDescription] = useState(card?.description ?? "");
    const [originalChecks] = useState(card?.acceptance_checks ?? []);
    const initialChecks = originalChecks.map(checkLine).join("\n");
    const [checks, setChecks] = useState(initialChecks);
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
        if (card && checks !== initialChecks) task.acceptance_checks = editedChecks(checks, originalChecks);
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
