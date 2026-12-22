// Tracks whether the board answers. A request that gets no answer is a missed one. The first answer after a gap of three
// minutes or more that holds a missed request is a lost contact, which starts at the last answer.
const LOST_AFTER_MS = 3 * 60_000;

export function createContact({ clock = Date } = {}) {
    let answeredAt = clock.now();
    let missed = false;
    let lost = null;
    return {
        answered() {
            const now = clock.now();
            if (missed && now - answeredAt >= LOST_AFTER_MS) lost ??= { since: new Date(answeredAt).toISOString() };
            answeredAt = now;
            missed = false;
        },
        missed() {
            missed = true;
        },
        // Reported once: the caller sends it to the board, and the next lost contact starts again.
        take() {
            const value = lost;
            lost = null;
            return value;
        },
    };
}
