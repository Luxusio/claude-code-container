import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContainerExecPorts, ContainerStartOptions } from "../container/ports/container-exec.js";
import { prepare } from "../environment/composition/container-jobs.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// The job with stand-ins for Docker and for the container start behind it. environment-container.mjs checks the real ones.
const native = vi.hoisted(() => ({start:vi.fn(),container:{state:"stopped",claims:[]} as object}));
vi.mock("../environment/adapters/container.js",async original => ({...await original<object>(),observeContainer:() => native.container}));
vi.mock("../container-runtime.js",async original => ({...await original<object>(),
    getRuntimeInvocation:() => ({}),runWithNativeRuntimeInvocation:(_:object,run: () => unknown) => run()}));
vi.mock("../container/composition/container-exec.js",async original => ({...await original<object>(),
    createNativeContainerExecPorts:() => ({prepareContainer:() => ({start:native.start,initialize() {}}),isRestartRequired:() => false})}));
vi.mock("../container/application/container-exec.js",async original => ({...await original<object>(),
    createContainerExec:(ports: ContainerExecPorts<string>) => ({async exec(path: string) {
        ports.prepareContainer().start(path,() => undefined,{profile:"work",
            assertReplacementApproved() {},replacementGuard(recreate) { recreate(); return true; },onReady() {},onStarted() {}});
        return 0;
    }})}));

let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); rmSync(home,{recursive:true,force:true}); });
const job = {id:"1",action:"prepare" as const,root:"/app",profile:"work",container:"ccc-app",accepted:[]};

it("never lets a preparation replace a container, whatever guard the start has", async () => {
    const recreate = vi.fn();
    native.start.mockImplementation((_path: string, _ensure: () => void, options: ContainerStartOptions) => {
        expect(options.profile).toBe("work");
        if (!options.replacementGuard(recreate)) throw new Error("The container was preserved.");
        return "ccc-app";
    });
    await expect(prepare(job,() => {},() => {})).rejects.toMatchObject({code:"replace-needed"});
    expect(native.start).toHaveBeenCalledOnce();
    expect(recreate).not.toHaveBeenCalled();
    // A guard that was asked, although the container could be used after all, is no refusal.
    native.start.mockImplementation((_path: string, _ensure: () => void, options: ContainerStartOptions) => {
        options.replacementGuard(recreate);
        return "ccc-app";
    });
    await expect(prepare(job,() => {},() => {})).resolves.toBeUndefined();
    expect(recreate).not.toHaveBeenCalled();
});

it("prepares no container that controls Docker, also none that the page kept, unless the user allows it", async () => {
    native.container = {state:"running",kept:true,socket:true,claims:[]};
    const ready = vi.fn();
    vi.stubEnv("CCC_DOCKER_SOCKET","");
    await expect(prepare(job,() => {},ready)).rejects.toMatchObject({code:"replace-needed"});
    expect(ready).not.toHaveBeenCalled();
    vi.stubEnv("CCC_DOCKER_SOCKET","1");
    await prepare(job,() => {},ready);
    expect(ready).toHaveBeenCalledOnce();
    expect(native.start).not.toHaveBeenCalled();
});

it("prepares a container that the page kept if the project folder of today is not in it", async () => {
    native.container = {state:"running",kept:true,empty:true,claims:[]};
    native.start.mockReturnValue("ccc-app");
    await prepare(job,() => {},() => {});
    expect(native.start).toHaveBeenCalledOnce();
});

it("runs without the entry point of the command line", () => {
    const entry = fileURLToPath(new URL("../index.ts",import.meta.url));
    const seen = new Set<string>(), open = [fileURLToPath(new URL("../environment/composition/environment-process.ts",import.meta.url))];
    for (let file = open.pop(); file !== undefined; file = open.pop()) {
        if (seen.has(file)) continue;
        seen.add(file);
        for (const {fileName} of ts.preProcessFile(readFileSync(file,"utf8"),true,true).importedFiles) {
            const target = resolve(dirname(file),fileName.replace(/\.js$/,".ts"));
            if (fileName.startsWith(".") && existsSync(target)) open.push(target);
        }
    }
    expect([...seen]).toContain(fileURLToPath(new URL("../environment/composition/container-jobs.ts",import.meta.url)));
    expect([...seen]).not.toContain(entry);
});
