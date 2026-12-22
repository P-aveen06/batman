import { BoardError } from "./board-client.js";
import { safeError } from "./config.js";

// Tells the board whether the harness is running or waiting. Best effort: a failure is logged once per outage and never stops work.
export function createStatusReporter({ board, log, secrets = [] }) {
    let failing = false;
    let unsupported = false;
    return {
        async report(body) {
            if (unsupported) return false;
            try {
                await board.status(body);
                failing = false;
                return true;
            } catch (error) {
                if (error instanceof BoardError && error.status === 404) {
                    // A board without the status route is asked no more, and this is logged once.
                    unsupported = true;
                    log.warn("recovery", { details: { reason: "status_unsupported" } });
                } else if (!failing) {
                    failing = true;
                    log.warn("recovery", { details: { reason: "status_report_failed", error: safeError(error, secrets) } });
                }
                return false;
            }
        },
    };
}
