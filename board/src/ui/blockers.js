import { plural } from "./format.js";

const headlines = {
    question: "Batman needs one more detail to plan this",
    token_limit: "It ran out of AI tokens for this subtask",
    merge_conflict: "The change conflicts with the integration branch",
    ci_setup: "The checks couldn't run on GitHub",
    sonar_timeout: "Sonar didn't answer in time",
    security_review: "A security finding needs your decision",
    too_many_findings: "Too many problems to fix in one go",
    unsure_check: "Batman isn't sure a check really passed",
    nothing_to_change: "There was nothing to change",
    credentials: "A login or key isn't working",
    builder_failed: "The code step failed",
    repo_setup: "The project couldn't be set up",
    timed_out: "It took too long",
};

const fallbackHeadline = "This subtask needs you";

function retryHeadline(task) {
    const limit = task.retry_limit;
    if (typeof limit !== "number") return "Still failing after several tries";
    return `Still failing after ${plural(limit, "try", "tries")}`;
}

function headlineFor(code, task) {
    if (code === "retry_limit") return retryHeadline(task);
    return headlines[code] ?? fallbackHeadline;
}

const noteText = {
    label: "Try again with a note",
    placeholder: "What should Batman do differently?",
    retry: "Try again with this note",
};

const answerText = {
    label: "Your answer",
    placeholder: "Type your answer",
    retry: "Send answer and try again",
};

function actionText(asksQuestion, takesNote) {
    if (asksQuestion) return "Answer, then try again.";
    return takesNote ? "Add a note, then try again." : "Try again when it's fixed.";
}

// The text for a subtask that needs you. Codes come from the API's blocker.code.
export function blockerView(task) {
    const code = task.blocker?.code ?? "other";
    const asksQuestion = code === "question";
    const takesNote = asksQuestion || code === "retry_limit" || (task.held_from ?? task.column) === "build";
    const keepsCode = code === "retry_limit" || (task.attempt ?? 0) > 1;
    const words = asksQuestion ? answerText : noteText;
    return {
        title: headlineFor(code, task),
        why: task.blocker?.detail ?? task.needs_you_reason ?? "No reason was recorded.",
        action: actionText(asksQuestion, takesNote),
        retryLabel: code === "retry_limit" ? "Give it one more try" : "Try again",
        retryText: takesNote ? words.retry : "Try again",
        noteLabel: words.label,
        notePlaceholder: words.placeholder,
        takesNote,
        readsWord: asksQuestion ? "answer" : "note",
        requiresNote: asksQuestion,
        keepsCode,
    };
}
