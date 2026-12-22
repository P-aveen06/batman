const kinds = new Set(["run", "wait", "ok", "you", "pr"]);

export function Chip({ kind = "wait", children }) {
    const variant = kinds.has(kind) ? kind : "wait";
    return <span className={`chip chip-${variant}`}>{children}</span>;
}
