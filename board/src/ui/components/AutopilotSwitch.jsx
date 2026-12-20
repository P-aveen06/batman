export function AutopilotSwitch({ checked, onChange }) {
    return (
        <label className="autopilot-switch">
            <input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
            Autopilot
        </label>
    );
}
