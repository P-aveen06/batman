export function isOutOfTries(task) {
    return task.column === "on_hold" && task.run_status === "needs_you" && task.attempt >= task.retry_limit;
}
