import { insertOpenPause, openPause } from "../../board/src/worker/db-spans.js";

const isStop = (request, { HARNESS_TOKEN: token }) => request.method === "POST" &&
    new URL(request.url).pathname === "/api/harness/stopped" && request.headers.get("Authorization") === `Bearer ${token}`;

// The board only notices a dead harness after 3 minutes of silence. The judge run kills the harness itself, so it can tell
// its own board at once. This wraps the board for the judge run only: the board's code and the live board stay as they are.
// The harness ends the stop itself, with the same call it always makes when it starts.
export function withStops(board) {
    return {
        async fetch(request, env) {
            if (isStop(request, env)) {
                await insertOpenPause(env.DB, "offline", new Date().toISOString()).run();
                return new Response(null, { status: 204 });
            }
            const response = await board.fetch(request, env);
            if (new URL(request.url).pathname !== "/api/status" || !response.ok) return response;
            const pause = await openPause(env.DB);
            if (pause?.code !== "offline") return response;
            const status = await response.json();
            return Response.json({ ...status, harness: { ...status.harness, state: "offline", code: "offline", since: pause.started_at } });
        },
    };
}
