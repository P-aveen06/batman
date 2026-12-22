// Sticky bar at the bottom of the board while cards are being picked.
export function SelectionBar({ count, saving, status, onSelectVisible, onTurnOn, onTurnOff, onDone }) {
    const none = count === 0;
    return (
        <section className="board-selection-bar" aria-label="Selected cards">
            <div className="board-selection-info">
                <p className="board-selection-count">{count} selected</p>
                <p className="board-selection-status" role="status">{status}</p>
            </div>
            <div className="board-selection-actions">
                <button type="button" className="btn-secondary" disabled={saving} onClick={onSelectVisible}>
                    Select all shown
                </button>
                <div className="board-selection-autopilot">
                    <button type="button" className="btn-primary" disabled={none || saving} onClick={onTurnOn}>
                        Turn Autopilot on
                    </button>
                    <button type="button" className="btn-secondary" disabled={none || saving} onClick={onTurnOff}>
                        Turn Autopilot off
                    </button>
                </div>
                <button type="button" className="btn-secondary" onClick={onDone}>Done</button>
            </div>
        </section>
    );
}
