const serviceNames = { sonar: "Sonar", github: "GitHub", opencode: "OpenCode", openai: "OpenAI", disk: "Disk" };
const diskText = "the machine is almost out of disk space";

function failureText(failure) {
    const service = serviceNames[failure.service] ?? failure.service;
    const reason = typeof failure.status === "number"
        ? `HTTP ${failure.status}`
        : String(failure.status ?? "unknown").replaceAll("_", " ");
    return `${service} (${reason})`;
}

// Groups failures by project. A failure without a project stops every project.
function messages(failures, projects) {
    const byProject = new Map();
    const harness = [];
    let disk = false;
    for (const failure of failures) {
        if (failure.service === "disk") {
            disk = true;
            continue;
        }
        if (!failure.project) {
            harness.push(failureText(failure));
            continue;
        }
        const list = byProject.get(failure.project) ?? [];
        list.push(failureText(failure));
        byProject.set(failure.project, list);
    }
    const lines = [];
    for (const [projectId, list] of byProject) {
        const name = projects?.find((project) => project.id === projectId)?.name ?? projectId;
        lines.push(`${name} isn't getting new cards: ${list.join(", ")}.`);
    }
    // Service failures keep their comma list; the disk note follows after a semicolon so the two read apart.
    const parts = [];
    if (harness.length > 0) parts.push(harness.join(", "));
    if (disk) parts.push(diskText);
    if (parts.length > 0) lines.push(`The harness is not claiming new cards: ${parts.join("; ")}.`);
    return lines;
}

export function HealthBanner({ health, projects }) {
    if (health?.healthy !== false) return null;
    const lines = messages(health.failures ?? [], projects);
    if (lines.length === 0) return null;
    return (
        <div className="health-banner" role="alert">
            {lines.map((line) => <p key={line}>{line}</p>)}
        </div>
    );
}
