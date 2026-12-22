// {{repeat:a:501}} in a check stands for "a" written 501 times, so that nobody has to type or count long text.
const REPEAT = /\{\{repeat:([^\s:{}]{1,20}):([1-9]\d{0,5})\}\}/gu;
const REPEAT_START = /\{\{\s*repeat\s*:/u;
const TYPED_FILLER = /(\S)\1{59,}/u;
const MAX_LENGTH = 100_000;

export function expandRepeats(value) {
    return value.replaceAll(REPEAT, (_, unit, count) => unit.repeat(Number(count)));
}

export function withoutRepeats(value) {
    return value.replaceAll(REPEAT, "");
}

export const repeatsIn = (value) => Array.from(value.matchAll(REPEAT), ([repeat]) => repeat);

export function repeatError(value) {
    if (REPEAT_START.test(withoutRepeats(value))) {
        return "Write long text as {{repeat:a:501}}: the characters to repeat, without spaces, then how many times.";
    }
    const tooLong = Array.from(value.matchAll(REPEAT)).some(([, unit, count]) => unit.length * Number(count) > MAX_LENGTH);
    return tooLong ? `A {{repeat}} can make at most ${MAX_LENGTH} characters.` : null;
}

export function fillerError(value) {
    const run = TYPED_FILLER.exec(value)?.[0];
    if (run === undefined) {
        return null;
    }
    return `"${run[0]}" is typed ${run.length} times in a row; write {{repeat:${run[0]}:${run.length}}} instead, with the exact number the card needs.`;
}
