import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { folderWatches } from "../plugin/adapters/folder-watch.js";

let folder: string, watches: ReturnType<typeof folderWatches>;
const changed = vi.fn(), silent = () => ({close:vi.fn()});
beforeEach(() => { changed.mockReset(); folder = mkdtempSync(join(tmpdir(),"ccc-follow-")); writeFileSync(join(folder,"plugin.json"),"{}"); });
afterEach(() => { watches.end(); rmSync(folder,{recursive:true,force:true}); });
const times = (count: number) => vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(count); },{timeout:20000,interval:10});
const write = (path: string, text: string) => { mkdirSync(join(folder,path,".."),{recursive:true}); writeFileSync(join(folder,path),text); };

it("finds every change of a folder whose events never arrive, and says nothing without one", async () => {
    watches = folderWatches(changed,{quiet:10,pause:20,watcher:silent});
    watches.follow("one",folder);
    await times(1);
    write("main.mjs","1");
    await times(2);
    // The same size.
    write("main.mjs","2");
    await times(3);
    rmSync(join(folder,"main.mjs"));
    await times(4);
    write(".git/index","x"); write("node_modules/.cache/x","x");
    await delay(200);
    expect(changed).toHaveBeenCalledTimes(4);
});
it("goes on with a folder that is gone for a while, also from the start", async () => {
    const away = folder + "-away";
    renameSync(folder,away);
    watches = folderWatches(changed,{quiet:10,pause:20,watcher() { throw new Error("ENOENT"); }});
    watches.follow("one",folder);
    await times(1);
    renameSync(away,folder);
    await times(2);
});
it("does not wait for the next look when an event arrives, and stops when nobody follows any more", async () => {
    let heard: () => void = () => undefined;
    const close = vi.fn();
    watches = folderWatches(changed,{quiet:10,pause:3600000,watcher:(_path,tell) => { heard = tell; return {close}; }});
    watches.follow("one",folder);
    await times(1);
    write("main.mjs","1");
    await delay(100);
    expect(changed).toHaveBeenCalledTimes(1);
    heard();
    await times(2);
    watches.follow("one",undefined);
    write("main.mjs","22");
    heard();
    await delay(100);
    expect([changed.mock.calls.length,close.mock.calls.length]).toEqual([2,1]);
});
