import { useId, useState } from "react";
import { AutopilotSwitch } from "./AutopilotSwitch.jsx";

const checkText = (value) => typeof value === "string" ? value : JSON.stringify(value);

function CheckItem({ check }) {
    if (typeof check === "string") return <li>{check}</li>;
    if (!check || typeof check !== "object") return null;
    const { id, title, type, expected, description, text } = check;
    const label = [id, title].filter((value) => typeof value === "string" && value).join(": ") || "Acceptance check";
    const detail = description || text;
    return <li>
        <strong>{label}</strong>{typeof type === "string" && type && ` (${type})`}
        {detail && <p>{checkText(detail)}</p>}
        {expected != null && <p>Expected: {checkText(expected)}</p>}
    </li>;
}

function AcceptanceChecks({ checks = [], headingId }) {
    return <section className="acceptance-checks" aria-labelledby={headingId}>
        <h2 id={headingId}>Acceptance checks</h2>
        {checks.length ? <ul>{checks.map((check, index) => <CheckItem key={index} check={check} />)}</ul> : <p>No acceptance checks yet.</p>}
    </section>;
}

export function CardForm({ card, onSave, isSaving, onSaved }) {
    const id = useId();
    const [title, setTitle] = useState(card?.title ?? "");
    const [description, setDescription] = useState(card?.description ?? "");
    const [autopilot, setAutopilot] = useState(card?.autopilot ?? false);
    const [error, setError] = useState(null);
    const reason = card?.run_status === "needs_you" && card.needs_you_reason;

    async function submit(event) {
        event.preventDefault();
        const trimmedTitle = title.trim();
        if (!trimmedTitle) {
            setError("Enter a title.");
            return;
        }
        const task = { title: trimmedTitle, description, autopilot };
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
                {reason && <p className="needs-you-detail"><strong>Needs you:</strong> {reason}</p>}
                {card && <AcceptanceChecks checks={card.acceptance_checks} headingId={`${id}-checks`} />}
                <div className="form-actions">
                    <AutopilotSwitch checked={autopilot} onChange={setAutopilot} />
                    <button type="submit">{card ? "Save changes" : "Create card"}</button>
                </div>
            </fieldset>
            {error && <p role="alert" className="error-message">{error}</p>}
        </form>
    );
}
