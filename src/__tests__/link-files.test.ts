import { mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claudeLink, codexLink, containerHooks, localHooks } from "../agent/adapters/claude-link.js";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(),"ccc-link-")); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const all = () => readdirSync(home,{recursive:true,withFileTypes:true}).filter(e => e.isFile()).map(e => join(e.parentPath,e.name)).sort();

it("writes the files of the link and of the hooks again if a power cut left them empty or cut off", () => {
    const place = () => { claudeLink(); claudeLink("default"); codexLink("default"); localHooks(); containerHooks("claude","default"); containerHooks("codex","default"); };
    place();
    const files = all(), before = files.map(f => readFileSync(f,"utf8"));
    expect(files.filter(f => f.endsWith("hook.mjs"))).toHaveLength(3);
    for (const keep of [0,20]) {
        for (const file of files) truncateSync(file,keep);
        place();
        expect(all()).toEqual(files);
        expect(files.map(f => readFileSync(f,"utf8"))).toEqual(before);
    }
    expect(dirname(files[0])).toContain(home);
});
