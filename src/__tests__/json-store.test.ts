// What `jsonStore` does with files of other versions of CCC.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { settingsStore } from "../environment/adapters/state.js";
import { backupsKeptMs, jsonStore, removeOldBackups } from "../server/adapters/json-store.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("USERPROFILE",home);
});
afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const at = (name: string) => join(home,".ccc/server",name);
function put(name: string, value: unknown) {
    mkdirSync(dirname(at(name)),{recursive:true,mode:0o700});
    writeFileSync(at(name),JSON.stringify(value),{mode:0o600});
}
const saved = (name: string) => JSON.parse(readFileSync(at(name),"utf8")) as unknown;
const throwing = (error: unknown) => { throw error; };
const file = "example/list.json", copy = file + ".v1", original = {version:1,content:["a"]};
/** What two versions of CCC make of the same file. */
const first = () => jsonStore<string[]>({file,version:1,schema:z.array(z.string()),initial:() => []});
const second = () => jsonStore<{name: string}[]>({file,version:2,schema:z.array(z.object({name:z.string()})),initial:() => [],
    migrate:content => (content as string[]).map(name => ({name}))});

it("keeps the original beside a file that it converts, and an earlier CCC can go on with it",() => {
    put(file,original);
    expect(second().read()).toEqual([{name:"a"}]);
    second().update(() => undefined);
    expect(readdirSync(dirname(at(file)))).toEqual(["list.json"]);
    expect(saved(file)).toEqual(original);
    second().update(list => { list.push({name:"b"}); });
    second().update(list => { list.push({name:"c"}); });
    expect(saved(file)).toEqual({version:2,content:[{name:"a"},{name:"b"},{name:"c"}]});
    expect(saved(copy)).toEqual(original);
    if (process.platform !== "win32") expect(statSync(at(copy)).mode & 0o777).toBe(0o600);
    expect(() => first().read()).toThrow(expect.objectContaining({code:"state-newer"}));
    writeFileSync(at(file),readFileSync(at(copy)));
    expect(first().read()).toEqual(["a"]);
});

it("does not convert a file whose original it cannot keep",() => {
    put(file,original);
    mkdirSync(at(copy));
    expect(() => second().update(list => { list.push({name:"b"}); })).toThrow();
    expect(saved(file)).toEqual(original);
});

it("keeps no secret in a backup that the user removed or replaced",() => {
    const secrets = "example/secrets.json", kept = secrets + ".v1", one = {version:1,content:{a:"one",b:"two"}};
    const store = jsonStore<Record<string,string>>({file:secrets,version:2,schema:z.record(z.string(),z.string()),initial:() => ({}),migrate:content => content,secrets:Object.values});
    put(secrets,one);
    store.update(all => { all.c = "three"; });
    expect(saved(kept)).toEqual(one);
    store.update(all => { all.a = "new"; });
    expect(existsSync(at(kept))).toBe(false);
    put(secrets,one);
    store.update(all => { delete all.b; });
    expect(existsSync(at(kept))).toBe(false);
    expect(saved(secrets)).toEqual({version:2,content:{a:"one"}});
});

it("removes the backups with their file, and each one after its time",() => {
    put(file,original);
    second().update(list => { list.push({name:"b"}); });
    second().remove();
    expect(readdirSync(dirname(at(file)))).toEqual([]);
    const now = Date.now(), old = new Date(now - backupsKeptMs - 60000);
    for (const name of ["projects.json.v1",copy,file,"example/new.json.v1","plugins/copies/a.json.v1"]) put(name,original);
    for (const name of ["projects.json.v1",copy,file,"plugins/copies/a.json.v1"]) utimesSync(at(name),old,old);
    removeOldBackups(now,throwing);
    expect(["projects.json.v1",copy].filter(name => existsSync(at(name)))).toEqual([]);
    expect([file,"example/new.json.v1","plugins/copies/a.json.v1"].filter(name => !existsSync(at(name)))).toEqual([]);
});

it("keeps the settings of the execution environments of an earlier CCC",() => {
    const settings = "environment/settings.json", before = {version:1,content:{standard:{environment:"local",profile:"default"},projects:{}}};
    put(settings,before);
    settingsStore().update(all => { all.standard = {environment:"docker",profile:"default"}; });
    expect(saved(settings)).toEqual({version:2,content:{standard:{environment:"docker",profile:"default"},projects:{}}});
    expect(saved(settings + ".v1")).toEqual(before);
});
