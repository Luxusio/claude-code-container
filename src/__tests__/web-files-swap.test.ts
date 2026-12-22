import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listFolder, readText, writeText } from "../files/adapters/checkout-files.js";

// Another program that shares the folder acts exactly between two steps of CCC.
const steps = ["create","list","opened","access","rename"] as const;
const between = vi.hoisted(() => ({} as Partial<Record<"create" | "list" | "opened" | "access" | "rename",() => void>>));
vi.mock("node:fs",async original => {
    const fs = await original<typeof import("node:fs")>();
    const once = (name: (typeof steps)[number]) => { const act = between[name]; between[name] = undefined; act?.(); };
    return {...fs,
        openSync:(...args: Parameters<typeof fs.openSync>) => { if (args[1] === "wx") once("create"); return fs.openSync(...args); },
        fstatSync:(...args: Parameters<typeof fs.fstatSync>) => {
            const found = fs.fstatSync(...args)!;
            if (found.isFile()) once("opened");
            return found;
        },
        accessSync:(...args: Parameters<typeof fs.accessSync>) => { once("access"); fs.accessSync(...args); },
        renameSync:(...args: Parameters<typeof fs.renameSync>) => { once("rename"); fs.renameSync(...args); },
        readdirSync:(...args: Parameters<typeof fs.readdirSync>) => { once("list"); return fs.readdirSync(...args); }};
});

let home: string, root: string, outside: string;
beforeEach(() => {
    home = realpathSync.native(mkdtempSync(join(tmpdir(),"ccc-swap-")));
    root = join(home,"project"); outside = join(home,"outside");
    mkdirSync(join(root,"conf/deep"),{recursive:true}); mkdirSync(join(outside,"deep"),{recursive:true});
    for (const at of [root + "/conf",outside]) writeFileSync(join(at,"deep/rc"),"same");
});
afterEach(() => { for (const step of steps) between[step] = undefined; rmSync(home,{recursive:true,force:true}); });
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

it.each(["create","access","rename"] as const)("calls the file missing if its folder is deleted while it is saved: %s", step => {
    const {revision} = readText(root,"conf/deep/rc");
    between[step] = () => rmSync(join(root,"conf/deep"),{recursive:true});
    expect(() => writeText(root,"conf/deep/rc","mine",revision)).toThrow(expect.objectContaining({code:"file-missing"}));
});
it("calls the file missing if the folder of a new one is deleted before it is created", () => {
    between.create = () => rmSync(join(root,"conf/deep"),{recursive:true});
    expect(() => writeText(root,"conf/deep/new","mine",null)).toThrow(expect.objectContaining({code:"file-missing"}));
});
// macOS answers so if the deletion happens during the call itself. Seen with a second process that deletes the folder.
const overtaken = () => {
    rmSync(join(root,"conf/deep"),{recursive:true});
    throw Object.assign(new Error("EINVAL"),{code:"EINVAL"});
};
it.runIf(process.platform === "darwin").each([
    ["create",null],["create","read"],["rename","read"],
] as const)("calls the file missing if the deletion of its folder overtakes a step: %s, %s", (step,known) => {
    const expected = known && readText(root,"conf/deep/rc").revision;
    between[step] = overtaken;
    expect(() => writeText(root,expected ? "conf/deep/rc" : "conf/deep/new","mine",expected)).toThrow(expect.objectContaining({code:"file-missing"}));
});
it.runIf(process.platform === "darwin")("calls the file missing if another folder took the place of the deleted one", () => {
    between.create = () => {
        rmSync(join(root,"conf/deep"),{recursive:true});
        mkdirSync(join(root,"conf/deep"));
        throw Object.assign(new Error("EINVAL"),{code:"EINVAL"});
    };
    expect(() => writeText(root,"conf/deep/new","mine",null)).toThrow(expect.objectContaining({code:"file-missing"}));
});
it("hides no unexpected error while the folder is there", () => {
    between.create = () => { throw Object.assign(new Error("EINVAL"),{code:"EINVAL"}); };
    expect(() => writeText(root,"conf/deep/new","mine",null)).toThrow("EINVAL");
});
it("calls a volume that can only be read write-protected, also for a new file", () => {
    between.create = () => { throw Object.assign(new Error("EROFS"),{code:"EROFS"}); };
    expect(() => writeText(root,"conf/new","mine",null)).toThrow(expect.objectContaining({code:"file-readonly"}));
});
