import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContainerExecPorts, ContainerStartOptions } from "../container/ports/container-exec.js";
import { ContainerReplacementDeclinedError } from "../container/domain/container-replacement.js";
import { ContainerRestartRequiredError } from "../container-restart-guidance.js";
import { prepare } from "../environment/composition/container-jobs.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// The job with stand-ins for Docker and for the container start behind it. environment-container.mjs checks the real ones.
const native = vi.hoisted(() => ({start:vi.fn(),container:{state:"stopped",claims:[]} as object,options:undefined as object | undefined}));
vi.mock("../environment/adapters/container.js",async original => ({...await original<object>(),observeContainer:() => native.container}));
vi.mock("../container-runtime.js",async original => ({...await original<object>(),
    getRuntimeInvocation:() => ({}),runWithNativeRuntimeInvocation:(_:object,run: () => unknown) => run()}));
vi.mock("../container/composition/container-exec.js",async original => ({...await original<object>(),
    createNativeContainerExecPorts:() => ({prepareContainer:() => ({start:native.start,initialize() {}}),isRestartRequired:() => false})}));
vi.mock("../container/application/container-exec.js",async original => ({...await original<object>(),
    createContainerExec:(ports: ContainerExecPorts<string>) => ({async exec(path: string, _command: string[], options: object) {
        native.options = options;
        ports.prepareContainer().start(path,() => undefined,{} as ContainerStartOptions);
        return 0;
    }})}));

let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); rmSync(home,{recursive:true,force:true}); });
const job = {id:"1",action:"prepare" as const,root:"/app",profile:"work",container:"ccc-app",accepted:[]};

it("asks nobody, and says so when the container cannot be used without a new one", async () => {
    for (const [refusal,code] of [[new ContainerReplacementDeclinedError("To make it anew, answer y","it may do everything"),"replace-needed"],
        [new ContainerRestartRequiredError("it may do everything","/app","docker"),"replace-needed"],
        // Another session keeps it from being started again. Nothing has to be deleted for that.
        [new ContainerRestartRequiredError("it may do everything","/app","docker","work","restart"),"container-restart"]] as const) {
        native.start.mockImplementationOnce(() => { throw refusal; });
        await expect(prepare(job,() => {},() => {})).rejects.toMatchObject({code,message:"it may do everything"});
        expect(native.options).toEqual({interactive:false});
    }
    native.start.mockImplementationOnce(() => { throw new Error("no space"); });
    await expect(prepare(job,() => {},() => {})).rejects.toThrow("no space");
    await expect(prepare(job,() => {},() => {})).resolves.toBeUndefined();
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
