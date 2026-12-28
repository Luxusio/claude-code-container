import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { called, compare, imported, look, parse, repository, sources } from "./guard.js";

const symbols = (text: string) => [...imported(parse("x.ts",text),"fs","child_process")].map(found => found.symbol);

it.each([
    ['import { readFileSync, rmSync as remove } from "node:fs";',["readFileSync","rmSync"]],
    ['import type { Stats } from "fs"; import { type Dirent } from "fs";',[]],
    ['import fs from "fs"; fs.rmSync("a"); fs["mkdirSync"]("b"); use(fs);',["rmSync","mkdirSync","*"]],
    ['import * as fs from "node:fs"; const x: fs.Stats = {fs:1}; other.fs();',[]],
    ['import { default as fs } from "fs"; fs.rmSync("a");',["rmSync"]],
    ['const { spawn, ...rest } = await import("node:child_process");',["spawn","*"]],
    ['const cp = require("child_process"); cp.exec("a");',["exec"]],
    ['(await import("fs")).rmSync("a"); process.getBuiltinModule("node:fs").rmSync("b"); use(import("fs"));',["rmSync","rmSync","*"]],
    ['export { rmSync } from "fs"; export * from "child_process";',["rmSync","*"]],
    ['import fs = require("fs"); fs.rmSync("a");',["rmSync"]],
    ['import { readFile } from "node:fs/promises"; import { join } from "path";',[]],
])("finds what is taken from a module: %s",(text,expected) => { expect(symbols(text)).toEqual(expected); });

it("finds calls, and only files of the product",() => {
    expect([...called(parse("x.ts","kill(1); process.kill(2); kill; skill()"),"kill")].map(({node}) => node.getText())).toEqual(["kill(1)","process.kill(2)"]);
    const files = sources("src","packages/device-lab");
    expect(files).toContain("src/index.ts");
    expect(files).toContain("packages/device-lab/providers/state/process-identity.mjs");
    expect(files.filter(file => /__tests__|dist\/|\.d\.m?ts$/.test(file))).toEqual([]);
});
it("refuses a new place and a list that is longer than needed",() => {
    const guard = look({rule:"Do not.",files:["src/index.ts"],find:(tree: ReturnType<typeof parse>) => [{symbol:"x",node:tree.statements[0]}]});
    expect(compare(guard,{})).toMatchObject({more:[expect.stringMatching(/^x: 1 instead of 0, at src\/index\.ts:\d+$/)],fewer:[]});
    expect(compare(guard,{"src/index.ts":{x:1}})).toMatchObject({more:[],fewer:[]});
    expect(compare(guard,{"src/index.ts":{x:2},"src/gone.ts":{y:1}}).fewer).toHaveLength(2);
});

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root,{recursive:true,force:true}); });
it("lets lists only shrink against the base branch",() => {
    const root = mkdtempSync(join(tmpdir(),"ccc-guards-"));
    roots.push(root);
    const git = (...args: string[]) => expect(spawnSync("git",["-c","user.name=a","-c","user.email=a@example.org","-c","commit.gpgsign=false",...args],{cwd:root,encoding:"utf8"})).toMatchObject({status:0});
    const list = (name: string, value: object) => {
        const path = join(root,"src/__tests__/architecture/guards",name + ".json");
        mkdirSync(dirname(path),{recursive:true});
        writeFileSync(path,JSON.stringify(value));
    };
    const check = () => {
        const {status,stderr} = spawnSync(process.execPath,[join(repository,"scripts/check-guards.mjs"),"HEAD"],{cwd:root,encoding:"utf8"});
        return {status,stderr};
    };
    git("init","-q");
    list("a",{"x.ts":{rm:2,cp:1}});
    git("add",".");
    git("commit","-qm","base");
    expect(check().status).toBe(0);
    // Code moves to another file, and a new rule begins.
    list("a",{"y.ts":{rm:1},"x.ts":{rm:1}});
    list("b",{"x.ts":{z:9}});
    expect(check()).toMatchObject({status:0,stderr:""});
    list("a",{"x.ts":{rm:2},"y.ts":{rm:1}});
    expect(check()).toMatchObject({status:1,stderr:expect.stringContaining("a: rm 3 instead of 2")});
    rmSync(join(root,"src/__tests__/architecture/guards/a.json"));
    expect(check()).toMatchObject({status:1,stderr:expect.stringContaining("a: the list is gone")});
});
