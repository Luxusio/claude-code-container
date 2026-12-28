// What the server does before its page can be opened, with folders on drives that do not answer.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { drives } from "../project/adapters/drives.js";
import { nativeProjectStore } from "../project/adapters/store.js";
import { nativeProjects } from "../project/composition/native.js";
import { serverDirectory } from "../server/adapters/state.js";
import { serveUser } from "../server/composition/user-server.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** `gone`: the folder below which no question is answered. `touched`: what the server itself looked at there, and so would have waited for. */
const system = vi.hoisted(() => ({gone:"",touched:[] as string[]}));
const isGone = vi.hoisted(() => (path: unknown) => system.gone !== "" && String(path).startsWith(system.gone));
vi.mock("node:fs",async original => {
    const real = await original<typeof import("node:fs")>(), watched: Record<string,unknown> = {};
    for (const [name,value] of Object.entries(real)) {
        if (!name.endsWith("Sync") || typeof value !== "function") continue;
        const watch = (run: (...args: unknown[]) => unknown) => (...args: unknown[]) => {
            if (isGone(args[0])) system.touched.push(name + " " + String(args[0]) + (new Error().stack ?? "").split("\n").slice(2,8).join("\n"));
            return run(...args);
        };
        watched[name] = Object.assign(watch(value as never),"native" in value ? {native:watch(value.native as never)} : {});
    }
    const all = {...real,...watched};
    return {...all,default:all};
});
vi.mock("node:fs/promises",async original => {
    const real = await original<typeof import("node:fs/promises")>();
    return {...real,stat:(path: string,options: object) => isGone(path) ? new Promise(() => { /* never answers */ }) : real.stat(path,options)};
});

it("opens its page without touching a folder whose drive was not asked yet or does not answer", async () => {
    const home = temporaryHome(), paths = ["gone/1","gone/2","gone/3","gone/4","here"].map(name => join(home,name)), before = new Map((["SIGINT","SIGTERM","SIGHUP","uncaughtException","unhandledRejection"] as const).map(name => [name,process.listeners(name as "SIGINT")]));
    vi.stubEnv("HOME",home);
    vi.stubEnv("USERPROFILE",home);
    vi.stubEnv("CCC_AUTOMATION","1"); // all features
    const exit = vi.spyOn(process,"exit").mockImplementation((() => undefined) as never), said = vi.spyOn(console,"log").mockImplementation(() => undefined);
    try {
        for (const path of paths) { mkdirSync(path,{recursive:true}); nativeProjects().open(path); }
        nativeProjectStore().update(({projects}) => { for (const {checkouts:[folder]} of projects) if (folder.path.startsWith(join(home,"gone"))) folder.identity.device = "7" + folder.identity.device; });
        await drives.look([]);
        system.gone = join(home,"gone") + sep;
        await serveUser(fileURLToPath(new URL("../index.ts",import.meta.url)));
        expect(system.touched).toEqual([]);
        expect(JSON.parse(readFileSync(join(serverDirectory(),"server.json"),"utf8"))).toMatchObject({port:expect.any(Number)});
        // Also whoever reads the list right afterwards.
        expect(nativeProjects().list().map(p => p.checkouts[0].state)).toEqual(["away","away","away","away","ready"]);
        expect(system.touched).toEqual([]);
    } finally {
        system.gone = "";
        const started = process.listenerCount("SIGTERM") > before.get("SIGTERM")!.length;
        if (started) process.emit("SIGTERM");
        if (started) await vi.waitFor(() => expect(exit).toHaveBeenCalled());
        for (const [name,known] of before) for (const listener of process.listeners(name as "SIGINT")) if (!known.includes(listener)) process.off(name,listener);
        exit.mockRestore();
        said.mockRestore();
        vi.unstubAllEnvs();
        rmSync(home,{recursive:true,force:true});
    }
});
