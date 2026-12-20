import { posix } from "node:path";

export function escapeMentions(text) {
    return text.replace(/(?<![\p{L}\p{N}_.+])@(?=[\p{L}\p{N}-])/gu, "@\u200b");
}

export function stripHtmlComments(text) {
    let previous;
    do {
        previous = text;
        text = text.replace(/<!--[\s\S]*?(?:-->|$)/gu, "");
    } while (text !== previous);
    return text;
}

const passClaims = [
    /\b(?:tests?|checks?) (?:pass(?:ed|es|ing)?|green|succeed(?:ed|s)?)\b/iu,
    /\bpass(?:ed|es|ing)? (?:\d+ )?(?:tests?|checks?)\b/iu,
    /\b(?:no|zero|0) (?:tests?|checks?) fail(?:ed|s|ing)?\b/iu,
    /\bno failed (?:tests?|checks?)\b/iu,
];

export function claimsTestsPass(text) {
    const words = text.replace(/[*_`]/gu, "").replaceAll(/[-\s]+/gu, " ")
        .replace(/\b(?:all|are|were|have|has|been) /giu, "");
    return passClaims.some((claim) => claim.test(words));
}

function pathToken(token, basenames) {
    let end = token.length;
    while (end && token[end - 1] === ".") {
        end--;
    }
    const path = token.slice(0, end);
    const dot = path.lastIndexOf(".");
    const basenameStart = path.lastIndexOf("/") + 1;
    if (basenames.has(path) || (basenameStart > 0 && !path.includes("@") &&
        dot > basenameStart && /^[a-z][a-z\d]*$/iu.test(path.slice(dot + 1)))) {
        return path;
    }
    return null;
}

export function pathsIn(text, knownFiles = []) {
    const basenames = new Set(Array.from(knownFiles, (file) => posix.basename(file)));
    const withoutLinks = text.replace(/\b(?:[a-z][\w+.-]*:\/\/|www\.)[^\s<>`"')\]]+/giu, " ");
    const tokens = withoutLinks.match(/[\w./@+-]+/gu) ?? [];
    return [...new Set(tokens.map((token) => pathToken(token, basenames)).filter(Boolean))];
}

export function sanitizeText(text) {
    return escapeMentions(stripHtmlComments(text));
}

export function truncateBytes(text, max) {
    // Streaming decode drops an incomplete last character instead of adding a replacement character.
    return new TextDecoder().decode(Buffer.from(text).subarray(0, max), { stream: true });
}

export function unknownPaths(text, files) {
    // Bare filenames are recognized only if they already match a diff file's basename.
    return pathsIn(text, files).filter((path) => path.includes("/") && !files.has(path));
}
