export function UsageBadge({ usage }) {
    return <p className="usage" role="status">{usage ? `${usage.used} of ${usage.limit} runs used today` : "Loading run usage…"}</p>;
}
