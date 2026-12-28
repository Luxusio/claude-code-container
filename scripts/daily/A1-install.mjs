// A1: installed with npm, a new terminal knows `ccc`.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { task } from "./kit.mjs";

const {version} = JSON.parse(readFileSync(new URL("../../package.json",import.meta.url),"utf8"));
await task("A1","설치한 뒤 ccc 명령",async t => {
    const terminal = t.terminal();
    await t.step("ccc --version",async () => {
        const {text,code} = await terminal.run("ccc --version");
        assert.equal(code,0);
        assert.equal(text,version);
    });
    await t.step("ccc --help",async () => {
        const {text,code} = await terminal.run("ccc --help");
        assert.equal(code,0);
        assert.match(text,/USAGE:/);
    });
});
