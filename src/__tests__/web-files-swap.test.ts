import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { failed } from "../failure/adapters/incidents.js";
import { listFolder, readText, writeText } from "../files/adapters/checkout-files.js";

// Another program that shares the folder acts exactly between two steps of CCC.
const between = vi.hoisted(() => ({create:undefined as (() => void) | undefined,list:undefined as (() => void) | undefined,write:undefined as (() => void) | undefined}));
vi.mock("node:fs",async original => {
    const fs = await original<typeof import("node:fs")>();
    const once = (name: keyof typeof between) => { const act = between[name]; between[name] = undefined; act?.(); };
    return {...fs,
        openSync:(...args: Parameters<typeof fs.openSync>) => { if (args[1] === "wx") once("create"); return fs.openSync(...args); },
        writeFileSync:(...args: Parameters<typeof fs.writeFileSync>) => { if (typeof args[0] === "number") once("write"); return fs.writeFileSync(...args); },
        readdirSync:(...args: Parameters<typeof fs.readdirSync>) => { once("list"); return fs.readdirSync(...args); }};
});

let home: string, root: string, outside: string;
beforeEach(() => {
    home = realpathSync.native(mkdtempSync(join(tmpdir(),"ccc-swap-")));
    root = join(home,"project"); outside = join(home,"outside");
    mkdirSync(join(root,"conf/deep"),{recursive:true}); mkdirSync(join(outside,"deep"),{recursive:true});
    for (const at of [root + "/conf",outside]) writeFileSync(join(at,"deep/rc"),"same");
});
afterEach(() => { between.create = between.list = between.write = undefined; rmSync(home,{recursive:true,force:true}); });
const swap = () => { renameSync(join(root,"conf"),join(root,"moved")); symlinkSync(outside,join(root,"conf")); };

it.skipIf(process.platform === "win32")("never writes through a folder that became a link after it was checked", () => {
    const {revision} = readText(root,"conf/deep/rc");
    between.create = swap;
    expect(() => writeText(root,"conf/deep/rc","chosen by the agent",revision)).toThrow();
    expect(readdirSync(join(outside,"deep"))).toEqual(["rc"]);
    expect(readFileSync(join(outside,"deep/rc"),"utf8")).toBe("same");
    // The folder that was checked got the text, wherever it is now.
    expect(readFileSync(join(root,"moved/deep/rc"),"utf8")).toBe("chosen by the agent");
    expect(readdirSync(join(root,"moved/deep"))).toEqual(["rc"]);
});

it.skipIf(process.platform === "win32")("never lists a folder that became a link after it was checked", () => {
    writeFileSync(join(outside,"deep/private"),"");
    between.list = swap;
    expect(listFolder(root,"conf/deep").entries).toEqual([{name:"rc",kind:"file"}]);
});

it("blames the disk when it is full, and leaves nothing behind", () => {
    const {revision} = readText(root,"conf/deep/rc");
    for (const [path,expected] of [["conf/deep/rc",revision],["conf/deep/new",null]] as const) {
        between.write = () => { throw Object.assign(new Error("full"),{code:"ENOSPC"}); };
        let error: unknown;
        try { writeText(root,path,"mine",expected); } catch (thrown) { error = thrown; }
        const {body} = failed(error,{action:"fileWrite",changes:true},{now:() => new Date(0),number:() => "0",log:() => { /* not read */ }});
        expect(body).toMatchObject({code:"disk",kind:"outside"});
        expect(readdirSync(join(root,"conf/deep"))).toEqual(["rc"]);
    }
    expect(readFileSync(join(root,"conf/deep/rc"),"utf8")).toBe("same");
});
