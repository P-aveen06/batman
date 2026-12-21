import { useId, useState } from "react";
import { AutopilotSwitch } from "./AutopilotSwitch.jsx";

const checkText = (value) => typeof value === "string" ? value : JSON.stringify(value);

function CheckItem({ check }) {
    if (typeof check === "string") return <li><span className="check-mark" aria-hidden="true">✓</span><span>{check}</span></li>;
    if (!check || typeof check !== "object") return null;
    const { id, title, type, expected, description, text } = check;
    const label = [id, title].filter((value) => typeof value === "string" && value).join(": ") || "Acceptance check";
    const detail = description || text;
    return (
        <li>
            <span className="check-mark" aria-hidden="true">✓</span>
            <div className="check-body">
                <strong>{label}</strong>{typeof type === "string" && type && <span className="check-type"> ({type})</span>}
                {detail && <p>{checkText(detail)}</p>}
                {expected != null && <p className="check-expected">Expected: {checkText(expected)}</p>}
            </div>
        </li>
    );
}

function AcceptanceChecks({ checks = [], headingId }) {
    return (
        <section className="acceptance-checks" aria-labelledby={headingId}>
            <h2 id={headingId} className="section-label">Acceptance checks</h2>
            {checks.length
                ? <ul>{checks.map((check, index) => <CheckItem key={index} check={check} />)}</ul>
                : <p className="muted-copy">No acceptance checks yet.</p>}
        </section>
    );
}

export function CardForm({ card, onSave, isSaving, onSaved, onCancel }) {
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
                onSaved?.();
            } else {
                setTitle("");
                setDescription("");
                setAutopilot(false);
                onSaved?.();
            }
        } catch (failure) {
            setError(failure.message);
        }
    }

    return (
        <form className="card-form" onSubmit={submit}>
            <fieldset className="card-fields" disabled={isSaving}>
                {reason && (
                    <div className="needs-you-callout" role="note">
                        <p className="callout-title">Action needed</p>
                        <p className="needs-you-detail">{reason}</p>
                    </div>
                )}
                <div className="field">
                    <label htmlFor={`${id}-title`}>Title</label>
                    <input id={`${id}-title`} value={title} onChange={(event) => setTitle(event.target.value)}
                        placeholder="e.g. Reject empty todo titles" required />
                </div>
                <div className="field">
                    <label htmlFor={`${id}-description`}>Description</label>
                    <textarea id={`${id}-description`} rows={3} value={description}
                        placeholder="What should change? Include reproduction steps or acceptance criteria."
                        onChange={(event) => setDescription(event.target.value)} />
                </div>
                {card && <AcceptanceChecks checks={card.acceptance_checks} headingId={`${id}-checks`} />}
                <div className="form-actions">
                    <AutopilotSwitch checked={autopilot} onChange={setAutopilot} />
                    <div className="form-buttons">
                        {onCancel && <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>}
                        <button type="submit" className="btn-primary">{card ? "Save changes" : "Create card"}</button>
                    </div>
                </div>
            </fieldset>
            {error && <p role="alert" className="error-message">{error}</p>}
        </form>
    );
}
