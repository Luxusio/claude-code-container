import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { captureNativeRuntimeInvocation } from "../container-runtime.js";
import { containerLookup, type Question } from "../server/adapters/containers.js";
import { ServerError } from "../server/adapters/errors.js";

const prepared = () => ({invocation:JSON.parse(JSON.stringify(captureNativeRuntimeInvocation("docker"))) as unknown,containerId:"a".repeat(64),cwd:"/project/x"});
/** A thread that answers when the test says so. */
function standin() {
    const threads: (EventEmitter & {asked: Question[]})[] = [];
    const open = vi.fn(() => {
        const thread = Object.assign(new EventEmitter(),{asked:[] as Question[],unref:vi.fn(),terminate:vi.fn(),postMessage(question: Question) { this.asked.push(question); }});
        threads.push(thread);
        return thread as unknown as Worker;
    });
    return {threads,open,lookup:containerLookup(open,async () => undefined)};
}

it("goes on with everything else while the thread waits", async () => {
    // It waits like `spawnSync` does.
    const open = () => new Worker(`const {parentPort} = require("node:worker_threads");
        parentPort.on("message",({id}) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,600); parentPort.postMessage({id,value:${JSON.stringify(prepared())}}); });`,{eval:true});
    const {running} = containerLookup(open,async () => undefined);
    let turns = 0;
    const timer = setInterval(() => { turns++; },20);
    expect(await running("/a","/a")).toMatchObject({containerId:"a".repeat(64),cwd:"/project/x"});
    clearInterval(timer);
    expect(turns).toBeGreaterThan(10);
});

it("does not keep a server alive that wants to end", async () => {
    // Only what keeps the process alive is named.
    const open = () => process.getActiveResourcesInfo().filter(name => name === "MessagePort").length, before = open();
    const {running} = containerLookup(() => new Worker(`const {parentPort} = require("node:worker_threads");
        parentPort.on("message",({id}) => parentPort.postMessage({id,value:${JSON.stringify(prepared())}}));`,{eval:true}),async () => undefined);
    await running("/a","/a");
    expect(open()).toBe(before);
});

it("asks once for several panels, and anew for each new session", async () => {
    const {threads,open,lookup} = standin();
    const all = [lookup.running("/a","/a"),lookup.running("/a","/a"),lookup.running("/a","/a","work"),lookup.prepared("/a","/a"),lookup.prepared("/a","/a")];
    await vi.waitFor(() => expect(threads[0]?.asked).toHaveLength(4));
    for (const {id} of threads[0].asked) threads[0].emit("message",{id,value:prepared()});
    await Promise.all(all);
    expect(open).toHaveBeenCalledOnce();
    void lookup.running("/a","/a");
    await vi.waitFor(() => expect(threads[0].asked).toHaveLength(5));
});

it("passes on why there is no container, and starts another thread after one that broke", async () => {
    const {threads,open,lookup} = standin(), first = lookup.prepared("/a","/a").catch((error: unknown) => error);
    await vi.waitFor(() => expect(threads[0]?.asked).toHaveLength(1));
    threads[0].emit("message",{id:threads[0].asked[0].id,refused:{code:"environment-not-ready",message:"x"}});
    expect(await first).toBeInstanceOf(ServerError);
    expect(await first).toMatchObject({code:"environment-not-ready",message:"x"});
    const second = lookup.running("/a","/a").catch((error: unknown) => error);
    await vi.waitFor(() => expect(threads[0].asked).toHaveLength(2));
    threads[0].emit("error",new Error("broken"));
    threads[0].emit("exit",1);
    expect(await second).toMatchObject({message:"broken"});
    const third = lookup.running("/a","/a");
    await vi.waitFor(() => expect(threads[1]?.asked).toHaveLength(1));
    threads[1].emit("message",{id:threads[1].asked[0].id,value:prepared()});
    await third;
    expect(open).toHaveBeenCalledTimes(2);
});

it("looks for the container engine again before it names it, once the last look is old", async () => {
    const {threads,open} = standin(), {invocation} = prepared();
    let time = 0;
    const lookup = containerLookup(open,async () => undefined,() => time), first = lookup.engine();
    await vi.waitFor(() => expect(threads[0]?.asked).toHaveLength(1));
    threads[0].emit("message",{id:threads[0].asked[0].id,value:invocation});
    await first;
    time = 60000;
    const second = lookup.engine();
    await vi.waitFor(() => expect(threads[1]?.asked).toHaveLength(1));
    threads[1].emit("message",{id:threads[1].asked[0].id,value:invocation});
    await second;
    expect(threads[0].asked).toHaveLength(1);
});

it("is the only way of the server to the code that waits for Docker", () => {
    const at = (path: string) => fileURLToPath(new URL("../" + path,import.meta.url)), seen = new Set<string>(), open = [at("system/composition/server-process.ts")];
    for (let file = open.pop(); file !== undefined; file = open.pop()) {
        if (seen.has(file)) continue;
        seen.add(file);
        for (const {fileName} of ts.preProcessFile(readFileSync(file,"utf8"),true,true).importedFiles) {
            const target = resolve(dirname(file),fileName.replace(/\.js$/,".ts"));
            if (fileName.startsWith(".") && existsSync(target)) open.push(target);
        }
    }
    expect([...seen]).toContain(at("server/adapters/containers.ts"));
    expect([...seen]).not.toContain(at("server/adapters/container-lookup.ts"));
});
