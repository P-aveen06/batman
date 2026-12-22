import { useId } from "react";
import { SUBTASK_TYPES } from "../module-draft.js";
import { CriteriaList } from "./CriteriaList.jsx";

// The fields of one subtask: type, done-when criteria, details and what to leave alone.
export function SubtaskEditor({ subtask, heading, onChange }) {
    const id = useId();
    return (
        <div className="subtask-editor">
            <div className="subtask-editor-head">
                <h2 className="subtask-editor-title">{heading}</h2>
                <div className="type-choices" role="group" aria-label="Type">
                    {SUBTASK_TYPES.map((type) => (
                        <button
                            key={type.value}
                            type="button"
                            className="type-choice"
                            aria-pressed={subtask.type === type.value}
                            onClick={() => onChange({ type: type.value })}
                        >
                            {type.label}
                        </button>
                    ))}
                </div>
            </div>
            <CriteriaList
                label="Done when"
                items={subtask.criteria}
                onChange={(criteria) => onChange({ criteria })}
            />
            <div className="field">
                <label htmlFor={`${id}-details`}>Details (optional)</label>
                <textarea
                    id={`${id}-details`}
                    rows={3}
                    value={subtask.description}
                    placeholder="What changes, and where. For a bug, how to see it."
                    onChange={(event) => onChange({ description: event.target.value })}
                />
            </div>
            <div className="field">
                <label htmlFor={`${id}-leave`}>Leave alone (optional)</label>
                <input
                    id={`${id}-leave`}
                    className="input"
                    value={subtask.out_of_scope}
                    placeholder="What Batman should not change"
                    onChange={(event) => onChange({ out_of_scope: event.target.value })}
                />
            </div>
        </div>
    );
}
