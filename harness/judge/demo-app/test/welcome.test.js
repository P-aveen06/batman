import assert from "node:assert/strict";
import test from "node:test";
import { answer, loadPages } from "../server.js";

test("every page has a title and a text, and is served", async () => {
    const pages = await loadPages();
    assert.ok(pages.length > 0);
    for (const { slug, title, text } of pages) {
        assert.ok(title && text, slug);
        assert.equal(answer(pages, `/pages/${slug}`).status, 200);
    }
});

test("an unknown page is not found", async () => {
    assert.equal(answer(await loadPages(), "/pages/nothing").status, 404);
});
