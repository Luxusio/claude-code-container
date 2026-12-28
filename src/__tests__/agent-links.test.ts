import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SavedCoordinator } from "../agent/adapters/server.js";
import { linksVersion, readCoordinator, saveCoordinator } from "../server/adapters/state.js";
import { agentLinks } from "../server/composition/agent-links.js";
import type { NewNotice } from "../server/presentation/services.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string, project: string, file: string, notices: Map<string,NewNotice>;
const folder = () => join(home,".ccc/server/state"), report = vi.fn();
const links: SavedCoordinator = {port:43210,keys:[{hash:"a".repeat(64),id:randomUUID()}],sessions:[],messages:[],external:{},commitRule:{}};
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.spyOn(console,"error").mockImplementation(() => undefined);
    mkdirSync(folder(),{recursive:true,mode:0o700});
    project = randomUUID();
    file = join(folder(),"coordinator-" + project + ".json");
    notices = new Map();
    saveCoordinator(project,links);
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const reader = () => agentLinks({name:() => "앱",report,
    inbox:() => ({raise(n) { notices.set(n.key,n); return n.key; },close(key) { notices.delete(key); },onAnswer() { /* no answers */ }})});
const aside = () => readdirSync(folder()).filter(name => name.endsWith(".unreadable"));

it("reads its own links and those without a version", () => {
    expect(reader()(project)).toEqual({saved:links,known:43210});
    writeFileSync(file,JSON.stringify(links),{mode:0o600});
    expect(reader()(project)).toEqual({saved:links,known:43210});
    expect(reader()(randomUUID())).toEqual({saved:undefined,known:undefined});
    expect([notices.size,aside()]).toEqual([0,[]]);
});

it("leaves the links of a newer version where they are, says so once and forgets it when they fit again", () => {
    const text = JSON.stringify({...links,version:linksVersion + 1,messages:{later:"format"}}), read = reader();
    writeFileSync(file,text,{mode:0o600});
    for (let i = 0; i < 2; i++) expect(() => read(project)).toThrow(expect.objectContaining({code:"state-newer"}));
    expect([readFileSync(file,"utf8"),aside()]).toEqual([text,[]]);
    expect([...notices.values()]).toMatchObject([{project,title:expect.stringContaining("앱")}]);
    saveCoordinator(project,links);
    read(project);
    expect(notices.size).toBe(0);
});

const damaged: [string, () => void, number | undefined][] = [
    ["cut off",() => { const text = readFileSync(file,"utf8"); writeFileSync(file,text.slice(0,text.length / 2)); },43210],
    ["with a value that nobody knows",() => writeFileSync(file,JSON.stringify({...links,sessions:[{phase:"scheduled"}]})),43210],
    ["open to others",() => chmodSync(file,0o644),43210],
    ["empty",() => writeFileSync(file,""),undefined],
];
it.skipIf(process.platform === "win32").each(damaged)("keeps a copy of links that are %s, and the port if it can be read", (_name,damage,port) => {
    damage();
    const before = readFileSync(file,"utf8");
    expect(reader()(project)).toEqual({known:port});
    expect(aside().map(name => readFileSync(join(folder(),name),"utf8"))).toEqual([before]);
    expect(readCoordinator(project)).toBeUndefined();
    expect([...notices.values()]).toMatchObject([{project,title:expect.stringContaining("앱")}]);
    expect(report).not.toHaveBeenCalled();
});
