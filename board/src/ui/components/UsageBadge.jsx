export function UsageBadge({ usage }) {
    if (!usage) {
        return <p className="usage-meter usage-loading" role="status">Loading run usage…</p>;
    }
    const percent = usage.limit > 0 ? Math.min(100, Math.round((usage.used / usage.limit) * 100)) : 0;
    return (
        <div className="usage-meter" role="status" aria-label={`${usage.used} of ${usage.limit} runs used today`}>
            <div className="usage-row">
                <span className="usage-label">Daily runs</span>
                <span className="usage-count">{usage.used} / {usage.limit}</span>
            </div>
            <div className="usage-track" aria-hidden="true">
                <div className="usage-fill" style={{ width: `${percent}%` }} />
            </div>
        </div>
    );
}
