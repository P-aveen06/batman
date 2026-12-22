// Pure JSON shaping for stored rows. Nothing here reads the database.
export function card(row) {
    if (!row) return null;
    const { revision, ...task } = row;
    return {
        ...task,
        autopilot: Boolean(task.autopilot),
        hold_requested: Boolean(task.hold_requested),
        acceptance_checks: JSON.parse(task.acceptance_checks),
        acceptance_criteria: JSON.parse(task.acceptance_criteria ?? "[]"),
        blocker: task.blocker == null ? null : JSON.parse(task.blocker),
    };
}

export function event(row) {
    if (!row) return null;
    const details = JSON.parse(row.details);
    // The receipt is stored with the event, but is not part of the public timeline.
    if (row.kind === "acceptance_checks" && details?.saved_card) {
        return { ...row, details: { count: details.count } };
    }
    return { ...row, details };
}

export const blockerCode = (row) => (row?.blocker ? JSON.parse(row.blocker).code : null);
