export function Switch({ checked, onChange, label, ariaLabel, disabled = false }) {
    return (
        <label className={disabled ? "switch is-disabled" : "switch"}>
            <input
                type="checkbox"
                role="switch"
                aria-label={ariaLabel}
                className="switch-input"
                checked={checked}
                disabled={disabled}
                onChange={(event) => onChange(event.target.checked)}
            />
            <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
            <span className="switch-label">{label}</span>
        </label>
    );
}
