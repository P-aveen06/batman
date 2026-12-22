import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBootId } from "../lib/boot-id.js";

test("reads the boot id trimmed, and gives null when the file is missing or blank", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-boot-id-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "boot_id");
    writeFileSync(file, "  6f1c2a9e-0d4b-4c3e-9a8f-1b2c3d4e5f60\n");
    assert.equal(readBootId(file), "6f1c2a9e-0d4b-4c3e-9a8f-1b2c3d4e5f60");
    writeFileSync(file, " \n");
    assert.equal(readBootId(file), null);
    assert.equal(readBootId(join(dir, "missing")), null);
});

test("the kernel boot id is a UUID on Linux", (t) => {
    if (process.platform !== "linux") return t.skip("only Linux exposes a boot id");
    assert.match(readBootId(), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
});
