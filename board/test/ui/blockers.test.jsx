import { describe, expect, it } from "vitest";
import { blockerView } from "../../src/ui/blockers.js";

describe("blockerView", () => {
    it("gives the headline for each known code and a plain fallback", () => {
        expect(blockerView({ blocker: { code: "question" } }).title).toBe("Batman needs one more detail to plan this");
        expect(blockerView({ blocker: { code: "merge_conflict" } }).title).toBe("The change conflicts with the integration branch");
        expect(blockerView({ blocker: { code: "unknown_thing" } }).title).toBe("This subtask needs you");
        expect(blockerView({ blocker: null }).title).toBe("This subtask needs you");
    });

    it("says whether Batman reads an answer or a note", () => {
        expect(blockerView({ blocker: { code: "question" } }).readsWord).toBe("answer");
        expect(blockerView({ blocker: { code: "merge_conflict" } }).readsWord).toBe("note");
    });

    it("counts the tries for a retry limit", () => {
        expect(blockerView({ blocker: { code: "retry_limit" }, retry_limit: 3 }).title).toBe("Still failing after 3 tries");
        expect(blockerView({ blocker: { code: "retry_limit" }, retry_limit: 1 }).title).toBe("Still failing after 1 try");
        expect(blockerView({ blocker: { code: "retry_limit" }, retry_limit: null }).title).toBe("Still failing after several tries");
    });

    it("uses the blocker detail, then the recorded reason, then a plain line", () => {
        expect(blockerView({ blocker: { code: "x", detail: "Detail" }, needs_you_reason: "Reason" }).why).toBe("Detail");
        expect(blockerView({ blocker: null, needs_you_reason: "Reason" }).why).toBe("Reason");
        expect(blockerView({ blocker: null, needs_you_reason: null }).why).toBe("No reason was recorded.");
    });

    it("takes a note and keeps code when it goes back to Build", () => {
        const retry = blockerView({ blocker: { code: "retry_limit" }, column: "build", attempt: 1 });
        expect(retry).toMatchObject({ takesNote: true, keepsCode: true, retryLabel: "Give it one more try" });
        const build = blockerView({ blocker: { code: "builder_failed" }, column: "build", attempt: 2 });
        expect(build).toMatchObject({ takesNote: true, keepsCode: true, retryLabel: "Try again" });
        const held = blockerView({ blocker: { code: "credentials" }, column: "on_hold", held_from: "build", attempt: 1 });
        expect(held).toMatchObject({ takesNote: true, keepsCode: false });
        const pr = blockerView({ blocker: { code: "ci_setup" }, column: "in_pr", attempt: 1 });
        expect(pr).toMatchObject({ takesNote: false, keepsCode: false, retryLabel: "Try again" });
    });

    it("asks for an answer when the code is a question", () => {
        expect(blockerView({ blocker: { code: "question" }, column: "build", attempt: 1 })).toMatchObject({
            takesNote: true,
            requiresNote: true,
            noteLabel: "Your answer",
            notePlaceholder: "Type your answer",
            retryText: "Send answer and try again",
            action: "Answer, then try again.",
        });
    });

    it("keeps the note wording for other codes", () => {
        expect(blockerView({ blocker: { code: "retry_limit" }, retry_limit: 3 })).toMatchObject({
            requiresNote: false,
            noteLabel: "Try again with a note",
            notePlaceholder: "What should Batman do differently?",
            retryText: "Try again with this note",
        });
        expect(blockerView({ blocker: { code: "ci_setup" }, column: "validation", attempt: 1 })).toMatchObject({
            takesNote: false,
            retryText: "Try again",
        });
    });
});
