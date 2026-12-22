import { useState } from "react";
import { setAutopilot } from "../api.js";
import { autopilotChecked, autopilotLine } from "../autopilot-model.js";
import { ErrorNote } from "./ErrorNote.jsx";
import { Switch } from "./Switch.jsx";

function openCounts(project) {
    return { open: project.counts?.open ?? 0, autopilot: project.counts?.autopilot ?? 0 };
}

// Turns Autopilot on or off for every open subtask of a project, in one switch.
export function ProjectAutopilot({ project, onChanged = () => {} }) {
    const [isSaving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const counts = openCounts(project);
    const checked = autopilotChecked(counts);

    const toggle = async (value) => {
        setSaving(true);
        setError(null);
        try {
            await setAutopilot(project.id, value);
            onChanged();
        } catch (failure) {
            setError(failure.message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="project-autopilot">
            <div className="project-autopilot-row">
                <Switch
                    checked={checked}
                    onChange={toggle}
                    label="Autopilot"
                    ariaLabel={`Autopilot for all subtasks in ${project.name}`}
                    disabled={isSaving || counts.open === 0}
                />
                <span className="project-autopilot-line muted small">{autopilotLine(counts)}</span>
            </div>
            <ErrorNote message={error} />
        </div>
    );
}
