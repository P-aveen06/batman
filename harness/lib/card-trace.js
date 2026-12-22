import { join } from "node:path";
import { FileTraceSink } from "@future-agi/omega-core";
import { currentRunContext } from "./run-context.js";
import { fileId } from "./state.js";

// One Omega trace file per card and thread, shared by every agent of that thread. It is kept on the run
// context, so it is released with the card's run. A resumed thread finds its file and appends to it.
export function cardTraceSink() {
    const dir = process.env.OMEGA_TRACE_DIR;
    const ctx = currentRunContext();
    if (!dir || !ctx) return null;
    ctx.traceSinks ??= new Map();
    if (!ctx.traceSinks.has(ctx.threadId)) {
        const file = join(dir, `card-${fileId(ctx.card)}-${fileId(ctx.threadId)}.json`);
        ctx.traceSinks.set(ctx.threadId, new FileTraceSink(file));
    }
    return ctx.traceSinks.get(ctx.threadId);
}
