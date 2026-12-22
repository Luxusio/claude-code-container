import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listFolder, readText, writeText } from "../files/adapters/checkout-files.js";

// Another program that shares the folder acts exactly between two steps of CCC.
const between = vi.hoisted(() => ({create:undefined as (() => void) | undefined,list:undefined as (() => void) | undefined,
    opened:undefined as (() => void) | undefined}));
vi.mock("node:fs",async original => {
    const fs = await original<typeof import("node:fs")>();
    const once = (name: keyof typeof between) => { const act = between[name]; between[name] = undefined; act?.(); };
    return {...fs,
        openSync:(...args: Parameters<typeof fs.openSync>) => { if (args[1] === "wx") once("create"); return fs.openSync(...args); },
        fstatSync:(...args: Parameters<typeof fs.fstatSync>) => {
            const found = fs.fstatSync(...args)!;
            if (found.isFile()) once("opened");
            return found;
        },
        readdirSync:(...args: Parameters<typeof fs.readdirSync>) => { once("list"); return fs.readdirSync(...args); }};
});

let home: string, root: string, outside: string;
beforeEach(() => {
    home = realpathSync.native(mkdtempSync(join(tmpdir(),"ccc-swap-")));
    root = join(home,"project"); outside = join(home,"outside");
    mkdirSync(join(root,"conf/deep"),{recursive:true}); mkdirSync(join(outside,"deep"),{recursive:true});
    for (const at of [root + "/conf",outside]) writeFileSync(join(at,"deep/rc"),"same");
});
afterEach(() => { between.create = between.list = between.opened = undefined; rmSync(home,{recursive:true,force:true}); });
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

it("calls a file or folder missing that another program deletes while it is read", () => {
    between.opened = () => rmSync(join(root,"conf/deep/rc"));
    expect(() => readText(root,"conf/deep/rc")).toThrow(expect.objectContaining({code:"file-missing"}));
    between.list = () => rmSync(join(root,"conf/deep"),{recursive:true});
    expect(() => listFolder(root,"conf/deep")).toThrow(expect.objectContaining({code:"file-missing"}));
});
